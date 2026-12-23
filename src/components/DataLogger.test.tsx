import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoggerReading, LoggerSummary, LoggerTelemetry } from '../utils/loggerApi';

const api = vi.hoisted(() => ({
  listLoggers: vi.fn(),
  getTelemetry: vi.fn(),
  registerLogger: vi.fn()
}));

vi.mock('../utils/loggerApi', async (orig) => ({
  ...(await orig<typeof import('../utils/loggerApi')>()),
  listLoggers: api.listLoggers,
  getTelemetry: api.getTelemetry,
  registerLogger: api.registerLogger
}));
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: unknown }) => <div>{children as never}</div>,
  LineChart: () => null,
  Line: () => null,
  BarChart: () => null,
  Bar: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  Legend: () => null
}));

import { DataLogger } from './DataLogger';

const reading: LoggerReading = {
  t: Date.now(),
  clockOk: true,
  valid: true,
  fw: '0.4.0',
  voltage: [231.2, 229.8, 232.5],
  lineVoltage: [399.1, 400.2, 401.0],
  current: [12.3, 11.9, 12.8],
  powerW: [2700, 2600, 2800],
  activePowerW: 8100,
  reactivePowerVar: 1500,
  apparentPowerVa: 8240,
  powerFactor: 0.983,
  frequencyHz: 50.01,
  energyWh: 12480500,
  alarms: ['Phase loss'],
  health: []
};

const summary = (over: Partial<LoggerSummary> = {}): LoggerSummary => ({
  id: 'DL-0001',
  name: 'Logger A',
  serialNumber: 'MT3PL-2026-0001',
  location: 'Nairobi West',
  gsmNumber: '+254700112233',
  createdAt: new Date().toISOString(),
  online: true,
  lastSeen: Date.now(),
  latest: reading,
  ...over
});

const telemetry = (over: Partial<LoggerTelemetry> = {}): LoggerTelemetry => ({
  logger: summary(),
  online: true,
  lastSeen: Date.now(),
  latest: reading,
  series: [],
  hourly: [],
  peakActivePowerW: 8100,
  last24hKWh: 41.5,
  ...over
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('DataLogger', () => {
  it('shows the readings the logger reported, not generated values', async () => {
    api.listLoggers.mockResolvedValue([summary()]);
    api.getTelemetry.mockResolvedValue(telemetry());
    render(<DataLogger isAdmin />);
    expect(await screen.findByText('231 / 230 / 233 V')).toBeInTheDocument();
    expect(screen.getByText('12.3 / 11.9 / 12.8 A')).toBeInTheDocument();
    expect(screen.getByText('0.983', { selector: 'p.text-lg' })).toBeInTheDocument();
    expect(screen.getByText('12480.5 kWh')).toBeInTheDocument();
    expect(screen.getByText('Phase loss')).toBeInTheDocument();
    expect(screen.getByText('41.5 kWh')).toBeInTheDocument();
  });

  it('shares the real logger list with the map and assistant screens', async () => {
    api.listLoggers.mockResolvedValue([summary({ latitude: -1.3, longitude: 36.8 })]);
    api.getTelemetry.mockResolvedValue(telemetry());
    render(<DataLogger isAdmin />);
    await screen.findByText('231 / 230 / 233 V');
    const cached = JSON.parse(localStorage.getItem('motech_data_loggers') ?? '[]');
    expect(cached).toHaveLength(1);
    expect(cached[0]).toMatchObject({ serialNumber: 'MT3PL-2026-0001', online: true, latitude: -1.3 });
  });

  it('says so when the logger is offline and the values are its last reading', async () => {
    api.listLoggers.mockResolvedValue([summary({ online: false })]);
    api.getTelemetry.mockResolvedValue(telemetry({ online: false, lastSeen: Date.now() - 600_000 }));
    render(<DataLogger isAdmin />);
    expect(await screen.findByText(/This logger is offline/)).toBeInTheDocument();
    expect(screen.getByText(/last reading, not current/)).toBeInTheDocument();
  });

  it('shows dashes and a waiting message before the first reading', async () => {
    api.listLoggers.mockResolvedValue([summary({ latest: null, lastSeen: null, online: false })]);
    api.getTelemetry.mockResolvedValue(telemetry({ latest: null, lastSeen: null, online: false, last24hKWh: null, peakActivePowerW: null }));
    render(<DataLogger isAdmin />);
    expect(await screen.findByText(/Waiting for the first reading/)).toBeInTheDocument();
    expect(screen.queryByText(/kWh$/)).not.toBeInTheDocument();
  });

  it('warns when the logger marks its measurement invalid', async () => {
    const bad = { ...reading, valid: false, health: ['Voltage input clipping'] };
    api.listLoggers.mockResolvedValue([summary({ latest: bad })]);
    api.getTelemetry.mockResolvedValue(telemetry({ latest: bad }));
    render(<DataLogger isAdmin />);
    expect(await screen.findByText(/not valid/)).toBeInTheDocument();
  });

  it('shows an empty state with no registered loggers and never asks for telemetry', async () => {
    api.listLoggers.mockResolvedValue([]);
    render(<DataLogger isAdmin />);
    expect(await screen.findByText(/No data loggers registered yet/)).toBeInTheDocument();
    expect(api.getTelemetry).not.toHaveBeenCalled();
  });

  it('reports an API failure instead of showing stale or made-up data', async () => {
    api.listLoggers.mockRejectedValue(new Error('Cannot reach the server.'));
    render(<DataLogger isAdmin />);
    await waitFor(() => expect(screen.getByText('Cannot reach the server.')).toBeInTheDocument());
  });

  it('blocks non-admins without calling the API', () => {
    render(<DataLogger isAdmin={false} />);
    expect(screen.getByText('Admin Access Only')).toBeInTheDocument();
    expect(api.listLoggers).not.toHaveBeenCalled();
  });
});
