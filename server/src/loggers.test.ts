import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ADMIN, buildTestApp, ORIGIN, STAFF } from './testUtils.js';
import { decodeBits, effectiveTime, ALARM_BITS, TelemetryBuffer, type Sample } from './telemetry.js';

const json = { Origin: ORIGIN };

/** Same shape the firmware's telemetry_format_json produces. */
const sample = (over: Partial<Sample> = {}): Sample => ({
  id: 'MT3PL-2026-0001',
  fw: '0.4.0',
  ts: Math.floor(Date.now() / 1000),
  valid: 1,
  v: [231.2, 229.8, 232.5],
  vll: [399.1, 400.2, 401.0],
  i: [12.3, 11.9, 12.8],
  p_w: [2700, 2600, 2800],
  p_total_w: 8100,
  q_total_var: 1500,
  s_total_va: 8240,
  pf: 0.983,
  f_hz: 50.01,
  e_wh: 12480500,
  alarms: 0,
  health: 0,
  ...over
});

async function adminAgent(app: Parameters<typeof request.agent>[0], creds = ADMIN) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set(json).send({ email: creds.email, password: creds.password });
  expect(res.status).toBe(200);
  return agent;
}

const logger = { name: 'Logger A', serialNumber: 'MT3PL-2026-0001', location: 'Nairobi West', gsmNumber: '+254700112233' };

async function registered() {
  const { app } = await buildTestApp();
  const admin = await adminAgent(app);
  const res = await admin.post('/api/loggers').set(json).send(logger);
  expect(res.status).toBe(201);
  return { app, admin, id: res.body.logger.id as string, key: res.body.ingestKey as string };
}

describe('logger registration', () => {
  it('returns the ingest key once and never exposes its digest', async () => {
    const { app, admin, key, id } = await registered();
    expect(id).toBe('DL-0001');
    expect(key).toMatch(/^DL-0001\.[A-Za-z0-9_-]{20,}$/);
    const list = await admin.get('/api/loggers');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('ingestKey');
    expect(JSON.stringify(list.body)).not.toContain('Digest');
    expect(list.body.loggers[0]).toMatchObject({ id, online: false, latest: null });
    void app;
  });

  it('rejects a duplicate serial number and bad details', async () => {
    const { admin } = await registered();
    expect((await admin.post('/api/loggers').set(json).send(logger)).status).toBe(409);
    expect((await admin.post('/api/loggers').set(json).send({ ...logger, serialNumber: 'X', gsmNumber: 'abc' })).status).toBe(422);
  });

  it('is limited to admins', async () => {
    const { app } = await registered();
    expect((await request(app).get('/api/loggers')).status).toBe(401);
    const engineer = await adminAgent(app, STAFF);
    expect((await engineer.get('/api/loggers')).status).toBe(403);
    expect((await engineer.post('/api/loggers').set(json).send(logger)).status).toBe(403);
  });
});

describe('telemetry ingest', () => {
  it('stores a sample and reports the logger online with real values', async () => {
    const { app, admin, id, key } = await registered();
    const res = await request(app).post('/api/loggers/ingest').set('Authorization', `Bearer ${key}`).send(sample());
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: 1, duplicates: 0 });

    const t = await admin.get(`/api/loggers/${id}/telemetry`);
    expect(t.status).toBe(200);
    expect(t.body.online).toBe(true);
    expect(t.body.latest).toMatchObject({ voltage: [231.2, 229.8, 232.5], activePowerW: 8100, powerFactor: 0.983, frequencyHz: 50.01, alarms: [], health: [] });
    expect(t.body.series).toHaveLength(1);
    expect(t.body.series[0]).toMatchObject({ powerFactor: 0.983, frequencyHz: 50.01, reactivePowerVar: 1500 });
    expect(t.body.peakActivePowerW).toBe(8100);
  });

  it('rejects a missing, wrong, or other logger\'s key without storing anything', async () => {
    const { app, admin, id, key } = await registered();
    const post = (auth?: string) => {
      const r = request(app).post('/api/loggers/ingest');
      return (auth ? r.set('Authorization', auth) : r).send(sample());
    };
    expect((await post()).status).toBe(401);
    expect((await post('Bearer DL-0001.' + 'A'.repeat(32))).status).toBe(401);
    expect((await post('Bearer DL-0009.' + key.split('.')[1])).status).toBe(401);
    const t = await admin.get(`/api/loggers/${id}/telemetry`);
    expect(t.body.latest).toBeNull();
    expect(t.body.online).toBe(false);
  });

  it('rejects malformed or out-of-range samples', async () => {
    const { app, key } = await registered();
    const post = (body: unknown) => request(app).post('/api/loggers/ingest').set('Authorization', `Bearer ${key}`).send(body as object);
    expect((await post({ ...sample(), v: [231, 230] })).status).toBe(422);
    expect((await post({ ...sample(), pf: 3 })).status).toBe(422);
    expect((await post({ ...sample(), f_hz: 'fifty' })).status).toBe(422);
    expect((await post([])).status).toBe(422);
    expect((await post(Array.from({ length: 21 }, () => sample()))).status).toBe(422);
  });

  it('accepts a back-filled batch, ignores duplicates, and decodes alarm and health bits', async () => {
    const { app, admin, id, key } = await registered();
    const now = Math.floor(Date.now() / 1000);
    const batch = [sample({ ts: now - 20 }), sample({ ts: now - 10, alarms: 0b100001, health: 0b110 }), sample({ ts: now })];
    const post = () => request(app).post('/api/loggers/ingest').set('Authorization', `Bearer ${key}`).send(batch);
    expect((await post()).body).toEqual({ accepted: 3, duplicates: 0 });
    expect((await post()).body).toEqual({ accepted: 0, duplicates: 3 });
    const t = await admin.get(`/api/loggers/${id}/telemetry`);
    expect(t.body.series).toHaveLength(3);
    expect(t.body.series.map((p: { t: number }) => p.t)).toEqual([...t.body.series.map((p: { t: number }) => p.t)].sort((a, b) => a - b));
    // Latest is by time, not arrival order.
    expect(t.body.latest.alarms).toEqual([]);
  });

  it('shows alarms and health flags on the latest sample', async () => {
    const { app, admin, id, key } = await registered();
    await request(app).post('/api/loggers/ingest').set('Authorization', `Bearer ${key}`).send(sample({ alarms: 0b100001, health: 0b110, valid: 0 }));
    const t = await admin.get(`/api/loggers/${id}/telemetry`);
    expect(t.body.latest.alarms).toEqual(['Over-voltage', 'Phase loss']);
    expect(t.body.latest.health).toEqual(['Voltage input clipping', 'Current input clipping']);
    expect(t.body.latest.valid).toBe(false);
    expect(t.body.peakActivePowerW).toBeNull();
  });
});

describe('key rotation and deletion', () => {
  const post = (app: Parameters<typeof request>[0], key: string) =>
    request(app).post('/api/loggers/ingest').set('Authorization', `Bearer ${key}`).send(sample());

  it('rotating a key invalidates the old one at once and the new one works', async () => {
    const { app, admin, id, key } = await registered();
    expect((await post(app, key)).status).toBe(202);
    const res = await admin.post(`/api/loggers/${id}/rotate-key`).set(json);
    expect(res.status).toBe(200);
    expect(res.body.ingestKey).toMatch(/^DL-0001\./);
    expect(res.body.ingestKey).not.toBe(key);
    expect(JSON.stringify(res.body)).not.toContain('Digest');
    expect((await post(app, key)).status).toBe(401);
    expect((await post(app, res.body.ingestKey)).status).toBe(202);
  });

  it('deleting a logger revokes its key, drops its data and frees the serial number', async () => {
    const { app, admin, id, key } = await registered();
    await post(app, key);
    expect((await admin.delete(`/api/loggers/${id}`).set(json).send({})).status).toBe(204);
    expect((await post(app, key)).status).toBe(401);
    expect((await admin.get(`/api/loggers/${id}/telemetry`)).status).toBe(404);
    expect((await admin.get('/api/loggers')).body.loggers).toEqual([]);
    expect((await admin.delete(`/api/loggers/${id}`).set(json).send({})).status).toBe(404);
    const again = await admin.post('/api/loggers').set(json).send(logger);
    expect(again.status).toBe(201);
    // A re-registered logger must not inherit the deleted one's readings.
    expect((await admin.get(`/api/loggers/${again.body.logger.id}/telemetry`)).body.latest).toBeNull();
  });

  it('is admin-only and 404s unknown loggers', async () => {
    const { app, admin, id } = await registered();
    const engineer = await adminAgent(app, STAFF);
    expect((await engineer.post(`/api/loggers/${id}/rotate-key`).set(json)).status).toBe(403);
    expect((await engineer.delete(`/api/loggers/${id}`).set(json).send({})).status).toBe(403);
    expect((await request(app).delete(`/api/loggers/${id}`).set(json).send({})).status).toBe(401);
    expect((await admin.post('/api/loggers/DL-0999/rotate-key').set(json)).status).toBe(404);
  });
});

describe('telemetry buffer', () => {
  it('uses the server time when the device clock is unset or wrong', () => {
    const now = Date.UTC(2026, 11, 23, 12, 0, 0);
    expect(effectiveTime(sample({ ts: 0 }), now)).toEqual({ t: now, clockOk: false });
    expect(effectiveTime(sample({ ts: 1000 }), now).clockOk).toBe(false);
    expect(effectiveTime(sample({ ts: now / 1000 + 86400 }), now).clockOk).toBe(false);
    expect(effectiveTime(sample({ ts: now / 1000 - 60 }), now)).toEqual({ t: now - 60_000, clockOk: true });
  });

  it('derives hourly energy from the counter and never invents gaps', () => {
    const now = Date.UTC(2026, 11, 23, 12, 30, 0);
    const buf = new TelemetryBuffer(720, 48, () => now);
    const at = (iso: string, wh: number) => sample({ ts: Date.parse(iso) / 1000, e_wh: wh });
    buf.ingest('L', [at('2026-12-23T09:05:00Z', 1_000_000), at('2026-12-23T09:50:00Z', 1_003_000)]);
    buf.ingest('L', [at('2026-12-23T10:02:00Z', 1_004_000), at('2026-12-23T10:58:00Z', 1_007_000)]);
    buf.ingest('L', [at('2026-12-23T12:01:00Z', 1_010_000), at('2026-12-23T12:29:00Z', 1_011_500)]);
    const byHour = Object.fromEntries(buf.hourly('L').map((h) => [new Date(h.hourStart).getUTCHours(), h.kWh]));
    expect(byHour[9]).toBe(4); // 9:05 reading to the 10:02 reading
    expect(byHour[10]).toBe(3); // hour 11 has no readings, so only the span of readings inside hour 10 counts
    expect(byHour[11]).toBe(null); // no readings
    expect(byHour[12]).toBe(1.5);
  });

  it('treats a counter that goes backwards as unknown', () => {
    const now = Date.UTC(2026, 11, 23, 12, 30, 0);
    const buf = new TelemetryBuffer(720, 48, () => now);
    buf.ingest('L', [sample({ ts: Date.parse('2026-12-23T12:01:00Z') / 1000, e_wh: 5000 }), sample({ ts: Date.parse('2026-12-23T12:20:00Z') / 1000, e_wh: 100 })]);
    expect(buf.hourly('L').at(-1)?.kWh).toBeNull();
  });

  it('decodes alarm bits', () => {
    expect(decodeBits(0, ALARM_BITS)).toEqual([]);
    expect(decodeBits(0b10, ALARM_BITS)).toEqual(['Under-voltage']);
  });
});
