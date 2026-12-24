import apiClient, { toApiError } from '../services/api/client';

/** What the API reports for a registered data logger. Values are what the logger actually measured. */
export interface LoggerReading {
  t: number;
  clockOk: boolean;
  valid: boolean;
  fw: string | null;
  voltage: [number, number, number];
  lineVoltage: [number, number, number] | null;
  current: [number, number, number];
  powerW: [number, number, number];
  activePowerW: number;
  reactivePowerVar: number;
  apparentPowerVa: number;
  powerFactor: number;
  frequencyHz: number;
  energyWh: number;
  alarms: string[];
  health: string[];
}

export interface LoggerSummary {
  id: string;
  name: string;
  serialNumber: string;
  location: string;
  gsmNumber: string;
  latitude?: number;
  longitude?: number;
  createdAt: string;
  online: boolean;
  /** Milliseconds since the epoch when the API last received data, or null if never. */
  lastSeen: number | null;
  latest: LoggerReading | null;
}

export interface LoggerTelemetry {
  logger: Omit<LoggerSummary, 'online' | 'lastSeen' | 'latest'>;
  online: boolean;
  lastSeen: number | null;
  latest: LoggerReading | null;
  series: Array<{
    t: number;
    v: [number, number, number];
    i: [number, number, number];
    activePowerW: number;
    reactivePowerVar: number;
    powerFactor: number;
    frequencyHz: number;
    valid: boolean;
  }>;
  hourly: Array<{ hourStart: number; kWh: number | null }>;
  peakActivePowerW: number | null;
  last24hKWh: number | null;
}

export interface NewLogger {
  name: string;
  serialNumber: string;
  location: string;
  gsmNumber: string;
  latitude?: number;
  longitude?: number;
}

export const LOGGER_CACHE_KEY = 'motech_data_loggers';

export async function listLoggers(): Promise<LoggerSummary[]> {
  try {
    const res = await apiClient.get<{ loggers: LoggerSummary[] }>('/loggers');
    return res.data.loggers;
  } catch (err) {
    throw toApiError(err);
  }
}

export async function getTelemetry(id: string, minutes = 15): Promise<LoggerTelemetry> {
  try {
    const res = await apiClient.get<LoggerTelemetry>(`/loggers/${encodeURIComponent(id)}/telemetry`, { params: { minutes } });
    return res.data;
  } catch (err) {
    throw toApiError(err);
  }
}

/** Registers a logger. `ingestKey` is shown once; the server keeps only a digest of it. */
export async function registerLogger(input: NewLogger): Promise<{ logger: LoggerSummary; ingestKey: string }> {
  try {
    const res = await apiClient.post<{ logger: LoggerSummary; ingestKey: string }>('/loggers', input);
    return res.data;
  } catch (err) {
    throw toApiError(err);
  }
}

/** Issues a new ingest key; the old one stops working at once. Shown once. */
export async function rotateLoggerKey(id: string): Promise<{ logger: LoggerSummary; ingestKey: string }> {
  try {
    const res = await apiClient.post<{ logger: LoggerSummary; ingestKey: string }>(`/loggers/${encodeURIComponent(id)}/rotate-key`, {});
    return res.data;
  } catch (err) {
    throw toApiError(err);
  }
}

/** Deletes a logger: its key stops working and its held readings are discarded. */
export async function deleteLogger(id: string): Promise<void> {
  try {
    // The API requires a JSON body on state-changing requests (CSRF guard), so send an empty object.
    await apiClient.delete(`/loggers/${encodeURIComponent(id)}`, { data: {} });
  } catch (err) {
    throw toApiError(err);
  }
}

/**
 * Other screens (Device Locations map, AI assistant) read a light copy of the logger list from localStorage.
 * Keep that copy in step with the API so they show the real registered loggers and their real status.
 */
export function cacheLoggersForOtherScreens(loggers: LoggerSummary[]): void {
  try {
    localStorage.setItem(
      LOGGER_CACHE_KEY,
      JSON.stringify(
        loggers.map((l) => ({
          id: l.id,
          name: l.name,
          serialNumber: l.serialNumber,
          location: l.location,
          gsmNumber: l.gsmNumber,
          online: l.online,
          lastSync: l.lastSeen ? new Date(l.lastSeen).toLocaleString() : 'Never',
          latitude: l.latitude,
          longitude: l.longitude
        }))
      )
    );
  } catch {
    /* storage unavailable (private mode): the other screens simply show no loggers */
  }
}

/** "12 s ago", "5 min ago", ... for a last-seen time. */
export function timeAgo(ms: number | null, now = Date.now()): string {
  if (ms === null) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
