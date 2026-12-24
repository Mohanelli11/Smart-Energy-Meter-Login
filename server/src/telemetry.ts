import { z } from 'zod';
import type { TelemetryDb } from './telemetryDb.js';

/**
 * Telemetry from the MoTech 3-phase data logger (STM32 firmware, `telemetry_format_json`).
 * Field names and units match the firmware exactly:
 *   {"id":"..","fw":"..","ts":<unix s>,"valid":1,"v":[..],"vll":[..],"i":[..],"p_w":[..],
 *    "p_total_w":..,"q_total_var":..,"s_total_va":..,"pf":..,"f_hz":..,"e_wh":..,"alarms":..,"health":..}
 * The logger does not measure THD, dips or swells, so none of those are accepted or invented here.
 */
const num = (min: number, max: number) => z.number().finite().min(min).max(max);
const triple = (min: number, max: number) => z.tuple([num(min, max), num(min, max), num(min, max)]);

export const sampleSchema = z.object({
  id: z.string().max(64).optional(),
  fw: z.string().max(32).optional(),
  /** Device RTC, unix seconds. 0 or a wrong clock is tolerated; see `effectiveTime`. */
  ts: z.number().int().min(0).max(4_294_967_295),
  valid: z.union([z.literal(0), z.literal(1)]),
  v: triple(0, 1000),
  vll: triple(0, 2000).optional(),
  i: triple(0, 20_000),
  p_w: triple(-50_000_000, 50_000_000),
  p_total_w: num(-150_000_000, 150_000_000),
  q_total_var: num(-150_000_000, 150_000_000),
  s_total_va: num(0, 150_000_000),
  pf: num(-1.0001, 1.0001),
  f_hz: num(0, 100),
  e_wh: num(-1e12, 1e12),
  alarms: z.number().int().min(0).max(0xffff),
  health: z.number().int().min(0).max(0xffff)
});

export type Sample = z.infer<typeof sampleSchema>;

/** A stored sample with the time the server decided to file it under. */
export interface StoredSample extends Sample {
  /** Milliseconds since the epoch used for charts and hourly energy. */
  t: number;
  /** False when the device clock was unset or implausible and the server's receive time was used. */
  clockOk: boolean;
}

export const ALARM_BITS: Record<number, string> = {
  0: 'Over-voltage',
  1: 'Under-voltage',
  2: 'Over-current',
  3: 'Frequency out of range',
  4: 'Low power factor',
  5: 'Phase loss'
};

export const HEALTH_BITS: Record<number, string> = {
  0: 'ADC stuck',
  1: 'Voltage input clipping',
  2: 'Current input clipping',
  3: 'Settings/energy save failed',
  4: 'Data-log write failed',
  5: 'Clock (crystal) failure',
  6: 'Real-time clock stalled',
  7: 'Power failing',
  8: 'Booted after watchdog reset',
  9: 'Booted after brown-out',
  10: 'Energy recovered from log'
};

export function decodeBits(value: number, names: Record<number, string>): string[] {
  return Object.entries(names)
    .filter(([bit]) => (value & (1 << Number(bit))) !== 0)
    .map(([, name]) => name);
}

const MAX_PAST_MS = 7 * 24 * 3600 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;

/** Use the device clock only when it is plausible relative to the server's clock. */
export function effectiveTime(sample: Sample, receivedAt: number): { t: number; clockOk: boolean } {
  const deviceMs = sample.ts * 1000;
  const ok = sample.ts > 0 && deviceMs >= receivedAt - MAX_PAST_MS && deviceMs <= receivedAt + MAX_FUTURE_MS;
  return ok ? { t: deviceMs, clockOk: true } : { t: receivedAt, clockOk: false };
}

interface HourBucket {
  firstT: number;
  firstWh: number;
  lastT: number;
  lastWh: number;
}

interface LoggerState {
  samples: StoredSample[];
  hours: Map<number, HourBucket>;
  lastReceivedAt: number;
  /** Logger firmware version from the latest sample. */
  fw?: string;
}

export interface HourlyEnergy {
  hourStart: number;
  /** kWh consumed in that clock hour, or null when it cannot be derived (a gap, or the counter went backwards). */
  kWh: number | null;
}

const HOUR = 3600_000;

/**
 * In-memory telemetry buffer: a short raw window plus per-hour energy readings for 48 hours.
 * Restarting the API clears it; the logger keeps its own flash log, and a gateway can re-send.
 */
export class TelemetryBuffer {
  private state = new Map<string, LoggerState>();

  constructor(
    private readonly maxSamples = 720,
    private readonly maxHours = 48,
    private readonly now: () => number = Date.now,
    private readonly db?: TelemetryDb
  ) {
    if (db) this.hydrate(db);
  }

  /** Refill the live window and hourly energy from durable storage after a restart. */
  private hydrate(db: TelemetryDb): void {
    const sinceHour = Math.floor(this.now() / HOUR) * HOUR - this.maxHours * HOUR;
    for (const id of db.loggerIds()) {
      const samples = db.recentSamples(id, this.maxSamples);
      const hours = new Map<number, HourBucket>();
      for (const h of db.hours(id, sinceHour)) hours.set(h.hourStart, { firstT: h.firstT, firstWh: h.firstWh, lastT: h.lastT, lastWh: h.lastWh });
      this.state.set(id, { samples, hours, lastReceivedAt: db.lastReceivedAt(id) ?? 0, fw: samples.at(-1)?.fw });
    }
  }

  ingest(loggerId: string, samples: Sample[]): { accepted: number; duplicates: number } {
    const receivedAt = this.now();
    let st = this.state.get(loggerId);
    if (!st) {
      st = { samples: [], hours: new Map(), lastReceivedAt: 0 };
      this.state.set(loggerId, st);
    }
    let accepted = 0;
    let duplicates = 0;
    const fresh: StoredSample[] = [];
    const touchedHours = new Set<number>();
    for (const s of samples) {
      const { t, clockOk } = effectiveTime(s, receivedAt);
      if (st.samples.some((x) => x.t === t && x.clockOk === clockOk)) {
        duplicates++;
        continue;
      }
      const stored = { ...s, t, clockOk };
      st.samples.push(stored);
      fresh.push(stored);
      accepted++;
      if (s.valid === 1) {
        this.addEnergy(st, t, s.e_wh);
        touchedHours.add(Math.floor(t / HOUR) * HOUR);
      }
    }
    st.samples.sort((a, b) => a.t - b.t);
    if (st.samples.length > this.maxSamples) st.samples.splice(0, st.samples.length - this.maxSamples);
    const newest = st.samples.at(-1);
    if (newest?.fw) st.fw = newest.fw;
    st.lastReceivedAt = receivedAt;
    this.persist(loggerId, fresh, touchedHours, st, receivedAt);
    return { accepted, duplicates };
  }

  /** Write-through. A storage failure must not lose the live reading, so it is logged and ingest still succeeds. */
  private persist(loggerId: string, fresh: StoredSample[], hours: Set<number>, st: LoggerState, receivedAt: number): void {
    if (!this.db || fresh.length === 0) return;
    try {
      this.db.insertSamples(loggerId, fresh, receivedAt);
      for (const h of hours) {
        const b = st.hours.get(h);
        if (b) this.db.upsertHour(loggerId, { hourStart: h, ...b });
      }
    } catch (err) {
      console.error('[telemetry] could not save to the database:', err instanceof Error ? err.message : err);
    }
  }

  private addEnergy(st: LoggerState, t: number, wh: number) {
    const hourStart = Math.floor(t / HOUR) * HOUR;
    const b = st.hours.get(hourStart);
    if (!b) st.hours.set(hourStart, { firstT: t, firstWh: wh, lastT: t, lastWh: wh });
    else {
      if (t < b.firstT) {
        b.firstT = t;
        b.firstWh = wh;
      }
      if (t > b.lastT) {
        b.lastT = t;
        b.lastWh = wh;
      }
    }
    if (st.hours.size > this.maxHours) {
      for (const k of [...st.hours.keys()].sort((a, b) => a - b).slice(0, st.hours.size - this.maxHours)) st.hours.delete(k);
    }
  }

  /** Forget everything held for a logger (used when it is deleted). */
  remove(loggerId: string): void {
    this.state.delete(loggerId);
    this.db?.deleteLogger(loggerId);
  }

  lastReceivedAt(loggerId: string): number | undefined {
    return this.state.get(loggerId)?.lastReceivedAt;
  }

  latest(loggerId: string): StoredSample | undefined {
    return this.state.get(loggerId)?.samples.at(-1);
  }

  /** Chart data for windows longer than the live buffer: per-bucket averages from durable storage. */
  longSeries(loggerId: string, minutes: number, maxPoints = 240) {
    if (!this.db) return [];
    const bucket = Math.max(60_000, Math.ceil((minutes * 60_000) / maxPoints / 60_000) * 60_000);
    return this.db.series(loggerId, this.now() - minutes * 60_000, bucket);
  }

  /** Highest valid active power in the window, from durable storage. */
  longPeak(loggerId: string, minutes: number): number | null {
    return this.db ? this.db.peakActivePowerW(loggerId, this.now() - minutes * 60_000) : null;
  }

  /** Drop raw samples older than the retention period, from storage and the live window. */
  prune(retentionDays: number): number {
    const cutoff = this.now() - retentionDays * 86_400_000;
    for (const st of this.state.values()) st.samples = st.samples.filter((x) => x.t >= cutoff);
    return this.db?.prune(cutoff) ?? 0;
  }

  window(loggerId: string, minutes: number): StoredSample[] {
    const st = this.state.get(loggerId);
    if (!st) return [];
    const since = this.now() - minutes * 60_000;
    return st.samples.filter((s) => s.t >= since);
  }

  /**
   * Energy per clock hour for the last 24 hours. An hour's use is the energy counter at the start of the next
   * hour minus the counter at the start of this one, falling back to the readings inside the hour for the
   * current hour. Hours without readings, or where the counter went backwards, report null (never a guess).
   */
  hourly(loggerId: string): HourlyEnergy[] {
    const st = this.state.get(loggerId);
    const current = Math.floor(this.now() / HOUR) * HOUR;
    const out: HourlyEnergy[] = [];
    for (let h = current - 23 * HOUR; h <= current; h += HOUR) {
      const b = st?.hours.get(h);
      if (!b) {
        out.push({ hourStart: h, kWh: null });
        continue;
      }
      const next = st?.hours.get(h + HOUR);
      const endWh = next ? next.firstWh : b.lastWh;
      const delta = endWh - b.firstWh;
      out.push({ hourStart: h, kWh: delta >= 0 ? Math.round(delta) / 1000 : null });
    }
    return out;
  }
}
