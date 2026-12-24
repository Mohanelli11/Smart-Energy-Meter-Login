import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { errorBody, requireAuth } from '../middleware.js';
import type { SessionService } from '../session.js';
import type { Store } from '../store.js';
import { ALARM_BITS, decodeBits, HEALTH_BITS, sampleSchema, type StoredSample, type TelemetryBuffer } from '../telemetry.js';
import { ADMIN_ROLES, toPublicLogger, type LoggerRecord } from '../types.js';

/** A logger counts as online if the API has received data from it within this many seconds. */
export const DEFAULT_OFFLINE_AFTER_SECONDS = 120;
/** Most samples accepted in one POST (a gateway back-filling after an outage sends batches). */
export const MAX_BATCH = 20;
/** Windows up to this many minutes come from the live buffer; longer ones are averaged from stored history. */
export const LIVE_WINDOW_MINUTES = 60;
export const MAX_WINDOW_MINUTES = 1440;

const digest = (secret: string) => createHash('sha256').update(secret).digest();

const registerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  serialNumber: z.string().trim().min(1).max(40),
  location: z.string().trim().min(1).max(120),
  gsmNumber: z.string().trim().regex(/^\+?[0-9 ]{7,20}$/, 'Enter a valid phone number.'),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional()
});

function nextId(existing: LoggerRecord[]): string {
  const max = existing.reduce((m, l) => Math.max(m, Number(l.id.replace(/^DL-/, '')) || 0), 0);
  return `DL-${String(max + 1).padStart(4, '0')}`;
}

/** Splits "DL-0001.secret" from an `Authorization: Bearer` header. */
function parseIngestKey(header: string | undefined): { id: string; secret: string } | null {
  const m = header?.match(/^Bearer (DL-\d{4,})\.([A-Za-z0-9_-]{20,128})$/);
  return m ? { id: m[1], secret: m[2] } : null;
}

function peak(window: StoredSample[]): number | null {
  const powers = window.filter((s) => s.valid === 1).map((s) => s.p_total_w);
  return powers.length ? Math.max(...powers) : null;
}

function summarise(s: StoredSample) {
  return {
    t: s.t,
    clockOk: s.clockOk,
    valid: s.valid === 1,
    fw: s.fw ?? null,
    voltage: s.v,
    lineVoltage: s.vll ?? null,
    current: s.i,
    powerW: s.p_w,
    activePowerW: s.p_total_w,
    reactivePowerVar: s.q_total_var,
    apparentPowerVa: s.s_total_va,
    powerFactor: s.pf,
    frequencyHz: s.f_hz,
    energyWh: s.e_wh,
    alarms: decodeBits(s.alarms, ALARM_BITS),
    health: decodeBits(s.health, HEALTH_BITS)
  };
}

export function loggerRouter(deps: {
  store: Store;
  session: SessionService;
  telemetry: TelemetryBuffer;
  offlineAfterSeconds?: number;
  now?: () => number;
}): Router {
  const { store, session, telemetry } = deps;
  const offlineAfter = (deps.offlineAfterSeconds ?? DEFAULT_OFFLINE_AFTER_SECONDS) * 1000;
  const now = deps.now ?? Date.now;
  const router = Router();
  const admin = requireAuth(session, 'user', ADMIN_ROLES);

  const status = (id: string) => {
    const last = telemetry.lastReceivedAt(id);
    return { online: last !== undefined && now() - last < offlineAfter, lastSeen: last ?? null };
  };

  /** Device endpoint: a gateway posts the logger's JSON snapshot (one object, or up to MAX_BATCH in an array). */
  router.post('/ingest', async (req, res, next) => {
    try {
      const key = parseIngestKey(req.headers.authorization);
      const logger = key ? await store.findLogger(key.id) : undefined;
      const ok = !!key && !!logger && timingSafeEqual(digest(key.secret), Buffer.from(logger.ingestKeyDigest, 'hex'));
      if (!ok || !logger) return void res.status(401).json(errorBody('unauthenticated', 'Invalid logger key.'));

      const body: unknown = req.body;
      const items = Array.isArray(body) ? body : [body];
      if (items.length === 0 || items.length > MAX_BATCH) {
        return void res.status(422).json(errorBody('bad_batch', `Send between 1 and ${MAX_BATCH} samples per request.`));
      }
      const parsed = z.array(sampleSchema).safeParse(items);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        return void res.status(422).json(errorBody('invalid_sample', `Invalid sample: ${first.path.join('.')} ${first.message}`));
      }
      const result = telemetry.ingest(logger.id, parsed.data);
      res.status(202).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', admin, async (_req, res, next) => {
    try {
      const loggers = await store.listLoggers();
      res.json({
        loggers: loggers.map((l) => {
          const latest = telemetry.latest(l.id);
          return { ...toPublicLogger(l), ...status(l.id), latest: latest ? summarise(latest) : null };
        })
      });
    } catch (err) {
      next(err);
    }
  });

  /** Register a logger. The ingest key is returned once and cannot be shown again. */
  router.post('/', admin, async (req, res, next) => {
    try {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        return void res.status(422).json(errorBody('invalid_logger', parsed.error.issues[0]?.message ?? 'Invalid logger details.'));
      }
      const existing = await store.listLoggers();
      if (existing.some((l) => l.serialNumber.toLowerCase() === parsed.data.serialNumber.toLowerCase())) {
        return void res.status(409).json(errorBody('duplicate_serial', 'A logger with that serial number is already registered.'));
      }
      const id = nextId(existing);
      const secret = randomBytes(24).toString('base64url');
      const record: LoggerRecord = {
        id,
        ...parsed.data,
        ingestKeyDigest: digest(secret).toString('hex'),
        createdAt: new Date(now()).toISOString()
      };
      await store.upsertLogger(record);
      res.status(201).json({ logger: toPublicLogger(record), ingestKey: `${id}.${secret}` });
    } catch (err) {
      next(err);
    }
  });

  /** Issue a new ingest key. The old key stops working immediately; the new one is shown once. */
  router.post('/:id/rotate-key', admin, async (req, res, next) => {
    try {
      const logger = await store.findLogger(String(req.params.id).toUpperCase());
      if (!logger) return void res.status(404).json(errorBody('not_found', 'Logger not found.'));
      const secret = randomBytes(24).toString('base64url');
      await store.upsertLogger({ ...logger, ingestKeyDigest: digest(secret).toString('hex') });
      res.json({ logger: toPublicLogger(logger), ingestKey: `${logger.id}.${secret}` });
    } catch (err) {
      next(err);
    }
  });

  /** Remove a logger: its key stops working and its held telemetry is discarded. */
  router.delete('/:id', admin, async (req, res, next) => {
    try {
      const id = String(req.params.id).toUpperCase();
      if (!(await store.deleteLogger(id))) return void res.status(404).json(errorBody('not_found', 'Logger not found.'));
      telemetry.remove(id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/telemetry', admin, async (req, res, next) => {
    try {
      const logger = await store.findLogger(String(req.params.id).toUpperCase());
      if (!logger) return void res.status(404).json(errorBody('not_found', 'Logger not found.'));
      const minutes = Math.min(MAX_WINDOW_MINUTES, Math.max(1, Number(req.query.minutes) || 15));
      const long = minutes > LIVE_WINDOW_MINUTES;
      const latest = telemetry.latest(logger.id);
      const window = telemetry.window(logger.id, minutes);
      const hourly = telemetry.hourly(logger.id);
      const known = hourly.filter((h) => h.kWh !== null);
      res.json({
        logger: toPublicLogger(logger),
        ...status(logger.id),
        latest: latest ? summarise(latest) : null,
        series: long ? telemetry.longSeries(logger.id, minutes) : window.map((s) => ({
          t: s.t,
          v: s.v,
          i: s.i,
          activePowerW: s.p_total_w,
          reactivePowerVar: s.q_total_var,
          powerFactor: s.pf,
          frequencyHz: s.f_hz,
          valid: s.valid === 1
        })),
        hourly: hourly.map((h) => ({ hourStart: h.hourStart, kWh: h.kWh })),
        peakActivePowerW: long ? telemetry.longPeak(logger.id, minutes) : peak(window),
        resolutionSeconds: long ? Math.max(60, Math.ceil((minutes * 60) / 240 / 60) * 60) : null,
        // Sum of the hours that could be derived; null when none could. Not a midnight-to-midnight total.
        last24hKWh: known.length ? Math.round(known.reduce((a, h) => a + (h.kWh as number), 0) * 1000) / 1000 : null
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
