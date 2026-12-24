import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN, buildTestApp, ORIGIN } from './testUtils.js';
import { TelemetryBuffer, type Sample } from './telemetry.js';
import { TelemetryDb } from './telemetryDb.js';

const json = { Origin: ORIGIN };
const NOW = Date.UTC(2026, 11, 24, 12, 30, 0);

const sample = (over: Partial<Sample> = {}): Sample => ({
  id: 'MT3PL-2026-0001', fw: '0.4.0', ts: NOW / 1000, valid: 1,
  v: [231.2, 229.8, 232.5], vll: [399.1, 400.2, 401.0], i: [12.3, 11.9, 12.8], p_w: [2700, 2600, 2800],
  p_total_w: 8100, q_total_var: 1500, s_total_va: 8240, pf: 0.983, f_hz: 50.01, e_wh: 1_000_000, alarms: 0, health: 0, ...over
});
const at = (iso: string, over: Partial<Sample> = {}) => sample({ ts: Date.parse(iso) / 1000, ...over });

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('telemetry persistence', () => {
  it('survives a restart: the live window, hourly energy and last-seen time come back', () => {
    const db = new TelemetryDb(':memory:');
    let now = NOW;
    const first = new TelemetryBuffer(720, 48, () => now, db);
    first.ingest('DL-0001', [at('2026-12-24T11:05:00Z', { e_wh: 1_000_000 }), at('2026-12-24T11:50:00Z', { e_wh: 1_003_000 }), at('2026-12-24T12:10:00Z', { e_wh: 1_004_000, alarms: 1 })]);

    now += 60_000; // the process restarts a minute later
    const second = new TelemetryBuffer(720, 48, () => now, db);
    expect(second.latest('DL-0001')).toMatchObject({ e_wh: 1_004_000, alarms: 1, clockOk: true });
    expect(second.window('DL-0001', 120)).toHaveLength(3);
    expect(second.lastReceivedAt('DL-0001')).toBe(NOW);
    const hours = Object.fromEntries(second.hourly('DL-0001').map((h) => [new Date(h.hourStart).getUTCHours(), h.kWh]));
    expect(hours[11]).toBe(4); // 11:05 reading up to the 12:10 reading
    // A gateway re-sending the same samples after the restart adds nothing.
    expect(second.ingest('DL-0001', [at('2026-12-24T12:10:00Z', { e_wh: 1_004_000, alarms: 1 })])).toEqual({ accepted: 0, duplicates: 1 });
  });

  it('is durable on disk across closing and reopening the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'motech-tel-'));
    dirs.push(dir);
    const file = join(dir, 'telemetry.db');
    const a = new TelemetryDb(file);
    new TelemetryBuffer(720, 48, () => NOW, a).ingest('DL-0001', [sample()]);
    a.close();
    const b = new TelemetryDb(file);
    expect(new TelemetryBuffer(720, 48, () => NOW, b).latest('DL-0001')?.p_total_w).toBe(8100);
    b.close();
  });

  it('deleting a logger removes its stored history', () => {
    const db = new TelemetryDb(':memory:');
    const buf = new TelemetryBuffer(720, 48, () => NOW, db);
    buf.ingest('DL-0001', [sample()]);
    buf.ingest('DL-0002', [sample()]);
    buf.remove('DL-0001');
    expect(db.loggerIds()).toEqual(['DL-0002']);
    expect(new TelemetryBuffer(720, 48, () => NOW, db).latest('DL-0001')).toBeUndefined();
  });

  it('prunes raw samples past the retention period but keeps hourly energy', () => {
    const db = new TelemetryDb(':memory:');
    const buf = new TelemetryBuffer(720, 48, () => NOW, db);
    const old = Date.parse('2026-11-01T10:00:00Z');
    db.insertSamples('DL-0001', [{ ...sample(), t: old, clockOk: true }], old);
    db.upsertHour('DL-0001', { hourStart: Math.floor(old / 3600_000) * 3600_000, firstT: old, firstWh: 1, lastT: old, lastWh: 2 });
    buf.ingest('DL-0001', [at('2026-12-24T12:00:00Z')]);
    expect(buf.prune(30)).toBe(1);
    expect(db.recentSamples('DL-0001', 10)).toHaveLength(1);
    expect(db.hours('DL-0001', 0).length).toBe(2);
  });

  it('a storage failure does not lose the live reading or fail ingest', () => {
    const db = new TelemetryDb(':memory:');
    vi.spyOn(db, 'insertSamples').mockImplementation(() => {
      throw new Error('disk full');
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const buf = new TelemetryBuffer(720, 48, () => NOW, db);
    expect(buf.ingest('DL-0001', [sample()])).toEqual({ accepted: 1, duplicates: 0 });
    expect(buf.latest('DL-0001')?.p_total_w).toBe(8100);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('serves 6 h and 24 h charts as averages of stored history, leaving out invalid readings', async () => {
    const db = new TelemetryDb(':memory:');
    const { app } = await buildTestApp({}, { telemetryDb: db });
    const admin = request.agent(app);
    await admin.post('/api/auth/login').set(json).send({ email: ADMIN.email, password: ADMIN.password });
    const reg = await admin.post('/api/loggers').set(json).send({ name: 'A', serialNumber: 'S1', location: 'Nairobi', gsmNumber: '+254700112233' });
    const id = reg.body.logger.id;
    const now = Math.floor(Date.now() / 1000);
    const batch = (k: number) => [0, 1, 2, 3].map((j) => sample({ ts: now - (k * 4 + j) * 600, p_total_w: 1000 * (j + 1), v: [230, 230, 230] }));
    for (let k = 0; k < 5; k++) {
      const r = await request(app).post('/api/loggers/ingest').set('Authorization', `Bearer ${reg.body.ingestKey}`).send(batch(k));
      expect(r.status).toBe(202);
    }
    await request(app).post('/api/loggers/ingest').set('Authorization', `Bearer ${reg.body.ingestKey}`).send(sample({ ts: now - 30, valid: 0, p_total_w: 999_999 }));

    const t = await admin.get(`/api/loggers/${id}/telemetry?minutes=360`);
    expect(t.status).toBe(200);
    expect(t.body.resolutionSeconds).toBeGreaterThanOrEqual(60);
    expect(t.body.series.length).toBeGreaterThan(5);
    expect(t.body.series.every((p: { valid: boolean }) => p.valid)).toBe(true);
    expect(Math.max(...t.body.series.map((p: { activePowerW: number }) => p.activePowerW))).toBeLessThanOrEqual(4000);
    expect(t.body.peakActivePowerW).toBe(4000); // the invalid 999999 reading is not the peak
    // Short windows still come from the live buffer at full resolution.
    const live = await admin.get(`/api/loggers/${id}/telemetry?minutes=15`);
    expect(live.body.resolutionSeconds).toBeNull();
  });
});
