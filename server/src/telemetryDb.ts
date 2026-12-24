import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { Sample, StoredSample } from './telemetry.js';

export interface HourRow {
  hourStart: number;
  firstT: number;
  firstWh: number;
  lastT: number;
  lastWh: number;
}

export interface BucketPoint {
  t: number;
  v: [number, number, number];
  i: [number, number, number];
  activePowerW: number;
  reactivePowerVar: number;
  powerFactor: number;
  frequencyHz: number;
  valid: true;
}

/**
 * Durable telemetry in SQLite (one file next to the store; on Render that is the persistent disk).
 * Raw samples are kept for a retention period; per-hour energy readings are kept far longer because they are tiny.
 * The in-memory TelemetryBuffer stays the fast path for live charts and is refilled from here at startup.
 */
export class TelemetryDb {
  private db: Database.Database;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS samples (
        logger_id   TEXT    NOT NULL,
        t           INTEGER NOT NULL,
        clock_ok    INTEGER NOT NULL,
        received_at INTEGER NOT NULL,
        data        TEXT    NOT NULL,
        PRIMARY KEY (logger_id, t, clock_ok)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS energy_hours (
        logger_id  TEXT    NOT NULL,
        hour_start INTEGER NOT NULL,
        first_t    INTEGER NOT NULL,
        first_wh   REAL    NOT NULL,
        last_t     INTEGER NOT NULL,
        last_wh    REAL    NOT NULL,
        PRIMARY KEY (logger_id, hour_start)
      ) WITHOUT ROWID;
    `);
  }

  /** Stores samples in one transaction; a sample already stored (same logger and time) is ignored. */
  insertSamples(loggerId: string, samples: StoredSample[], receivedAt: number): void {
    const stmt = this.db.prepare('INSERT OR IGNORE INTO samples (logger_id, t, clock_ok, received_at, data) VALUES (?, ?, ?, ?, ?)');
    this.db.transaction(() => {
      for (const s of samples) {
        const { t, clockOk, ...raw } = s;
        stmt.run(loggerId, t, clockOk ? 1 : 0, receivedAt, JSON.stringify(raw));
      }
    })();
  }

  upsertHour(loggerId: string, h: HourRow): void {
    this.db
      .prepare(
        `INSERT INTO energy_hours (logger_id, hour_start, first_t, first_wh, last_t, last_wh) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (logger_id, hour_start) DO UPDATE SET
           first_t = excluded.first_t, first_wh = excluded.first_wh, last_t = excluded.last_t, last_wh = excluded.last_wh`
      )
      .run(loggerId, h.hourStart, h.firstT, h.firstWh, h.lastT, h.lastWh);
  }

  loggerIds(): string[] {
    return (this.db.prepare('SELECT DISTINCT logger_id AS id FROM samples UNION SELECT DISTINCT logger_id FROM energy_hours').all() as {id: string;}[]).map((r) => r.id);
  }

  /** Newest `limit` samples, oldest first. */
  recentSamples(loggerId: string, limit: number): StoredSample[] {
    const rows = this.db
      .prepare('SELECT t, clock_ok, data FROM samples WHERE logger_id = ? ORDER BY t DESC LIMIT ?')
      .all(loggerId, limit) as {t: number;clock_ok: number;data: string;}[];
    return rows.reverse().map((r) => ({ ...(JSON.parse(r.data) as Sample), t: r.t, clockOk: r.clock_ok === 1 }));
  }

  lastReceivedAt(loggerId: string): number | undefined {
    const r = this.db.prepare('SELECT MAX(received_at) AS m FROM samples WHERE logger_id = ?').get(loggerId) as {m: number | null;};
    return r.m ?? undefined;
  }

  hours(loggerId: string, sinceHourStart: number): HourRow[] {
    return (
      this.db
        .prepare('SELECT hour_start, first_t, first_wh, last_t, last_wh FROM energy_hours WHERE logger_id = ? AND hour_start >= ? ORDER BY hour_start')
        .all(loggerId, sinceHourStart) as {hour_start: number;first_t: number;first_wh: number;last_t: number;last_wh: number;}[]).
      map((r) => ({ hourStart: r.hour_start, firstT: r.first_t, firstWh: r.first_wh, lastT: r.last_t, lastWh: r.last_wh }));
  }

  /**
   * Averages of valid readings per time bucket, for charts longer than the live window. Invalid readings
   * (the logger said the measurement cannot be trusted) are left out of the averages.
   */
  series(loggerId: string, sinceMs: number, bucketMs: number): BucketPoint[] {
    const rows = this.db
      .prepare(
        `SELECT (t / @b) * @b AS bt,
                AVG(json_extract(data, '$.v[0]')) v0, AVG(json_extract(data, '$.v[1]')) v1, AVG(json_extract(data, '$.v[2]')) v2,
                AVG(json_extract(data, '$.i[0]')) i0, AVG(json_extract(data, '$.i[1]')) i1, AVG(json_extract(data, '$.i[2]')) i2,
                AVG(json_extract(data, '$.p_total_w')) p, AVG(json_extract(data, '$.q_total_var')) q,
                AVG(json_extract(data, '$.pf')) pf, AVG(json_extract(data, '$.f_hz')) hz
           FROM samples
          WHERE logger_id = @id AND t >= @since AND json_extract(data, '$.valid') = 1
          GROUP BY bt ORDER BY bt`
      )
      .all({ id: loggerId, since: sinceMs, b: bucketMs }) as Record<string, number>[];
    return rows.map((r) => ({
      t: r.bt + Math.floor(bucketMs / 2),
      v: [r.v0, r.v1, r.v2],
      i: [r.i0, r.i1, r.i2],
      activePowerW: r.p,
      reactivePowerVar: r.q,
      powerFactor: r.pf,
      frequencyHz: r.hz,
      valid: true as const
    }));
  }

  peakActivePowerW(loggerId: string, sinceMs: number): number | null {
    const r = this.db
      .prepare("SELECT MAX(json_extract(data, '$.p_total_w')) AS m FROM samples WHERE logger_id = ? AND t >= ? AND json_extract(data, '$.valid') = 1")
      .get(loggerId, sinceMs) as {m: number | null;};
    return r.m;
  }

  /** Removes raw samples older than the cutoff (hourly energy rows are kept). Returns how many were removed. */
  prune(olderThanMs: number): number {
    return this.db.prepare('DELETE FROM samples WHERE t < ?').run(olderThanMs).changes;
  }

  deleteLogger(loggerId: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM samples WHERE logger_id = ?').run(loggerId);
      this.db.prepare('DELETE FROM energy_hours WHERE logger_id = ?').run(loggerId);
    })();
  }

  close(): void {
    this.db.close();
  }
}
