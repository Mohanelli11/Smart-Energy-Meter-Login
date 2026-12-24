import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_LOGGERS, nextSimId, simSeed, simulateReading, simulateTelemetry } from './loggerSimulator';

const T0 = new Date(2026, 11, 24, 14, 0, 0).getTime();
const seed = simSeed('SIM-0001');

describe('logger simulator', () => {
  it('changes every second but is repeatable for the same second', () => {
    const a = simulateReading(seed, T0);
    const b = simulateReading(seed, T0 + 1000);
    expect(simulateReading(seed, T0)).toEqual(a);
    expect(b.voltage).not.toEqual(a.voltage);
    expect(b.current).not.toEqual(a.current);
  });

  it('produces plausible, mutually consistent Kenyan-grid values', () => {
    for (let k = 0; k < 600; k += 7) {
      const r = simulateReading(seed, T0 + k * 1000);
      r.voltage.forEach((v) => {
        expect(v).toBeGreaterThan(195);
        expect(v).toBeLessThan(260);
      });
      expect(r.frequencyHz).toBeGreaterThan(49.8);
      expect(r.frequencyHz).toBeLessThan(50.2);
      expect(r.powerFactor).toBeGreaterThan(0.7);
      expect(r.powerFactor).toBeLessThanOrEqual(1);
      expect(r.powerW.reduce((a, b) => a + b, 0)).toBeCloseTo(r.activePowerW, 6);
      expect(r.apparentPowerVa ** 2).toBeCloseTo(r.activePowerW ** 2 + r.reactivePowerVar ** 2, 0);
      expect(r.lineVoltage?.[0]).toBeGreaterThan(r.voltage[0]);
    }
  });

  it('energy counter only rises, including across midnight', () => {
    let prev = -1;
    for (let k = 0; k < 400; k++) {
      const t = new Date(2026, 11, 24, 23, 55, 0).getTime() + k * 1500;
      const e = simulateReading(seed, t).energyWh;
      expect(e).toBeGreaterThanOrEqual(prev);
      prev = e;
    }
  });

  it('builds a full telemetry response for any chart window', () => {
    const logger = DEFAULT_SIM_LOGGERS[0];
    const live = simulateTelemetry(logger, 5, T0);
    expect(live.series).toHaveLength(300);
    expect(live.series.at(-1)?.t).toBe(T0);
    expect(live.hourly).toHaveLength(24);
    expect(live.hourly.every((h) => h.kWh !== null && h.kWh >= 0)).toBe(true);
    expect(live.last24hKWh).toBeGreaterThan(5);
    const day = simulateTelemetry(logger, 1440, T0);
    expect(day.series.length).toBeLessThanOrEqual(300);
    expect(day.series[0].t).toBeLessThan(T0 - 23 * 3600_000);
  });

  it('raises an under-voltage alarm during the scheduled sag', () => {
    // Find a sag by scanning one hour; a sag lasts 20 s about every 17 minutes.
    const sag = Array.from({ length: 3600 }, (_, k) => simulateReading(seed, T0 + k * 1000)).find((r) => r.alarms.includes('Under-voltage'));
    expect(sag).toBeDefined();
  });

  it('gives different loggers different readings and new ids', () => {
    expect(simulateReading(simSeed('SIM-0002'), T0).current).not.toEqual(simulateReading(seed, T0).current);
    expect(nextSimId(DEFAULT_SIM_LOGGERS)).toBe('SIM-0003');
    expect(nextSimId([])).toBe('SIM-0001');
  });
});
