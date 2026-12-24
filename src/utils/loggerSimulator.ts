import type { LoggerReading, LoggerSummary, LoggerTelemetry } from './loggerApi';

/**
 * Simulated 3-phase data logger, for demonstrations and for working on the dashboard when no real logger or API is
 * available. Everything here is generated; the Data Logger screen labels it SIMULATED wherever it is shown.
 *
 * The model is a pure function of time (and a per-logger seed), so any chart window can be drawn on demand and the
 * readings change every second: a daily load curve, slow drift, per-second jitter, phase imbalance, and an
 * occasional voltage sag on one phase that raises an under-voltage alarm. Power, reactive power and power factor
 * are computed from voltage x current x phase power factor, so the numbers agree with each other.
 */

export interface SimLogger {
  id: string;
  name: string;
  serialNumber: string;
  location: string;
  gsmNumber: string;
  createdAt: string;
}

export const SIM_STORAGE_KEY = 'motech_sim_loggers';

export const DEFAULT_SIM_LOGGERS: SimLogger[] = [
{ id: 'SIM-0001', name: 'MoTech 3-Phase Logger A', serialNumber: 'MT3PL-2026-0001', location: 'Nairobi West', gsmNumber: '+254700112233', createdAt: '2026-01-01T00:00:00Z' },
{ id: 'SIM-0002', name: 'MoTech 3-Phase Logger B', serialNumber: 'MT3PL-2026-0002', location: 'Kasarani Feeder', gsmNumber: '+254711445566', createdAt: '2026-01-01T00:00:00Z' }];


export function loadSimLoggers(): SimLogger[] {
  try {
    const raw = localStorage.getItem(SIM_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SimLogger[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    /* storage unavailable or corrupt: fall back to the defaults */
  }
  return DEFAULT_SIM_LOGGERS;
}

export function saveSimLoggers(loggers: SimLogger[]): void {
  try {
    localStorage.setItem(SIM_STORAGE_KEY, JSON.stringify(loggers));
  } catch {
    /* the list then lasts until the page is reloaded */
  }
}

export function nextSimId(existing: SimLogger[]): string {
  const max = existing.reduce((m, l) => Math.max(m, Number(l.id.replace(/^SIM-/, '')) || 0), 0);
  return `SIM-${String(max + 1).padStart(4, '0')}`;
}

// ---- deterministic randomness ----------------------------------------------------------------------------

const hash01 = (n: number): number => {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};
/** Repeatable jitter in [-1, 1) for a given second and channel. */
const jitter = (seed: number, sec: number, ch: number): number => hash01(seed * 7919 + sec * 31 + ch * 104729) * 2 - 1;

export function simSeed(id: string): number {
  let h = 17;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return Math.abs(h) % 9973;
}

// ---- the model -------------------------------------------------------------------------------------------

const HOUR = 3600_000;

/** Fraction of full load through the day (local time): morning and evening peaks, quiet at night. */
function loadFactor(t: number): number {
  const d = new Date(t);
  const h = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  const bump = (centre: number, width: number) => Math.exp(-(((h - centre) / width) ** 2));
  return 0.32 + 0.22 * bump(7.5, 1.8) + 0.3 * bump(13, 3.5) + 0.42 * bump(19.5, 2.2);
}

interface Point {
  v: [number, number, number];
  i: [number, number, number];
  pf: [number, number, number];
}

function phases(seed: number, t: number, noisy: boolean): Point {
  const sec = Math.floor(t / 1000);
  const lf = loadFactor(t) * (1 + 0.06 * Math.sin(t / 37000 + seed) + 0.04 * Math.sin(t / 9000 + seed * 2));
  const baseAmps = 14 + (seed % 7) * 3; // 14 to 32 A at full load
  const imbalance = [0.08 * Math.sin(seed), -0.05 + 0.04 * Math.sin(seed * 3), 0.05 * Math.cos(seed * 2)];
  const sagMinute = Math.floor(t / 60000) % 17 === seed % 17; // one phase sags for ~20 s about every 17 minutes
  const sagging = sagMinute && t % 60000 < 20000;
  const out: Point = { v: [0, 0, 0], i: [0, 0, 0], pf: [0, 0, 0] };
  for (let k = 0; k < 3; k++) {
    const n = (ch: number) => noisy ? jitter(seed, sec, k * 5 + ch) : 0;
    const amps = Math.max(0.2, baseAmps * lf * (1 + imbalance[k]) * (1 + 0.025 * n(0)));
    out.i[k] = amps;
    out.v[k] = 238 + 2.6 * Math.sin(t / 53000 + k * 2.1 + seed) - 0.06 * amps + 0.5 * n(1) - (sagging && k === 1 ? 34 : 0);
    out.pf[k] = Math.min(0.995, Math.max(0.7, 0.955 + 0.025 * Math.sin(t / 71000 + k + seed) - 0.03 * (1 - lf) + 0.004 * n(2)));
  }
  return out;
}

function totals(p: Point) {
  let pW = 0;
  let sVA = 0;
  const phaseW: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const s = p.v[k] * p.i[k];
    phaseW[k] = s * p.pf[k];
    pW += phaseW[k];
    sVA += s;
  }
  return { pW, sVA, qVar: Math.sqrt(Math.max(sVA * sVA - pW * pW, 0)), phaseW };
}

/** Smooth (no jitter) total power in watts, integrated to give a steadily rising energy counter. */
const smoothPower = (seed: number, t: number): number => totals(phases(seed, t, false)).pW;

const minuteCache = new Map<string, Float64Array>();
const perDayCache = new Map<number, number>();

/** Energy used in one typical day, so the counter can be stitched across midnight without a jump. */
function energyPerDay(seed: number): number {
  let v = perDayCache.get(seed);
  if (v === undefined) {
    v = 0;
    const ref = Date.UTC(2026, 0, 1);
    for (let m = 0; m < 1440; m++) v += smoothPower(seed, ref + (m + 0.5) * 60000) / 60;
    perDayCache.set(seed, v);
  }
  return v;
}

/**
 * Cumulative Wh counter at time t. Always rising: each day's curve is scaled to add exactly one typical day's
 * energy, so the counter is continuous across midnight.
 */
function energyWh(seed: number, t: number): number {
  const day = new Date(t).setHours(0, 0, 0, 0);
  const key = `${seed}:${day}`;
  let cum = minuteCache.get(key);
  if (!cum) {
    cum = new Float64Array(1441);
    for (let m = 1; m <= 1440; m++) cum[m] = cum[m - 1] + smoothPower(seed, day + (m - 0.5) * 60000) / 60;
    minuteCache.set(key, cum);
    if (minuteCache.size > 40) minuteCache.delete(minuteCache.keys().next().value as string);
  }
  const perDay = energyPerDay(seed);
  const scale = perDay / cum[1440];
  const pos = Math.min(1440, Math.max(0, (t - day) / 60000));
  const m = Math.min(1439, Math.floor(pos));
  const within = (cum[m] + (cum[m + 1] - cum[m]) * (pos - m)) * scale;
  const dayIndex = Math.round((day - Date.UTC(2026, 0, 1)) / 86400000);
  return 1_200_000 + seed * 1000 + dayIndex * perDay + within;
}

export function simulateReading(seed: number, t: number): LoggerReading {
  const p = phases(seed, t, true);
  const tot = totals(p);
  const sec = Math.floor(t / 1000);
  const vll = [0, 1, 2].map((k) => {
    const a = p.v[k];
    const b = p.v[(k + 1) % 3];
    return Math.sqrt(a * a + b * b + a * b);
  }) as [number, number, number];
  const alarms: string[] = [];
  if (p.v.some((v) => v > 253)) alarms.push('Over-voltage');
  if (p.v.some((v) => v < 207)) alarms.push('Under-voltage');
  const pfTotal = tot.sVA > 0 ? tot.pW / tot.sVA : 1;
  if (pfTotal < 0.85) alarms.push('Low power factor');
  return {
    t,
    clockOk: true,
    valid: true,
    fw: 'sim',
    voltage: p.v,
    lineVoltage: vll,
    current: p.i,
    powerW: tot.phaseW,
    activePowerW: tot.pW,
    reactivePowerVar: tot.qVar,
    apparentPowerVa: tot.sVA,
    powerFactor: pfTotal,
    frequencyHz: 50 + 0.04 * Math.sin(t / 19000 + seed) + 0.012 * jitter(seed, sec, 99),
    energyWh: energyWh(seed, t),
    alarms,
    health: []
  };
}

const MAX_POINTS = 300;

export function simulateTelemetry(logger: SimLogger, minutes: number, now: number): LoggerTelemetry {
  const seed = simSeed(logger.id);
  const latest = simulateReading(seed, now);
  const count = Math.min(MAX_POINTS, Math.max(2, Math.round(minutes * 60)));
  const step = minutes * 60000 / count;
  const series: LoggerTelemetry['series'] = [];
  for (let n = 0; n < count; n++) {
    const t = Math.floor(now - (count - 1 - n) * step);
    const r = simulateReading(seed, t);
    series.push({
      t,
      v: r.voltage,
      i: r.current,
      activePowerW: r.activePowerW,
      reactivePowerVar: r.reactivePowerVar,
      powerFactor: r.powerFactor,
      frequencyHz: r.frequencyHz,
      valid: true
    });
  }
  const currentHour = Math.floor(now / HOUR) * HOUR;
  const hourly: LoggerTelemetry['hourly'] = [];
  let total = 0;
  for (let h = currentHour - 23 * HOUR; h <= currentHour; h += HOUR) {
    const end = Math.min(h + HOUR, now);
    const kWh = Math.round(energyWh(seed, end) - energyWh(seed, h)) / 1000;
    hourly.push({ hourStart: h, kWh });
    total += kWh;
  }
  return {
    logger: { id: logger.id, name: logger.name, serialNumber: logger.serialNumber, location: logger.location, gsmNumber: logger.gsmNumber, createdAt: logger.createdAt },
    online: true,
    lastSeen: now,
    latest,
    series,
    hourly,
    peakActivePowerW: Math.max(...series.map((s) => s.activePowerW)),
    last24hKWh: Math.round(total * 1000) / 1000
  };
}

export function simulatedSummary(logger: SimLogger, now: number): LoggerSummary {
  return {
    id: logger.id,
    name: logger.name,
    serialNumber: logger.serialNumber,
    location: logger.location,
    gsmNumber: logger.gsmNumber,
    createdAt: logger.createdAt,
    online: true,
    lastSeen: now,
    latest: simulateReading(simSeed(logger.id), now)
  };
}
