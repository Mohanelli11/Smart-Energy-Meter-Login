import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoggerReading, LoggerSummary, LoggerTelemetry } from '../utils/loggerApi';

const api = vi.hoisted(() => ({
  listLoggers: vi.fn(),
  getTelemetry: vi.fn(),
  registerLogger: vi.fn(),
  rotateLoggerKey: vi.fn(),
  deleteLogger: vi.fn()
}));

vi.mock('../utils/loggerApi', async (orig) => ({
  ...(await orig<typeof import('../utils/loggerApi')>()),
  listLoggers: api.listLoggers,
  getTelemetry: api.getTelemetry,
  registerLogger: api.registerLogger,
  rotateLoggerKey: api.rotateLoggerKey,
  deleteLogger: api.deleteLogger
}));
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: unknown }) => <div>{children as never}</div>,
  LineChart: () => null,
  AreaChart: () => null,
  Area: () => null,
  ReferenceLine: () => null,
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
    await screen.findByText('Phase loss');
    const row = screen.getByText('L2').closest('tr') as HTMLElement;
    expect(within(row).getByText('229.8')).toBeInTheDocument();
    expect(within(row).getByText('11.90')).toBeInTheDocument();
    expect(within(row).getByText('2.60')).toBeInTheDocument();
    expect(screen.getByText('8.10')).toBeInTheDocument(); // active power kW
    expect(screen.getByText('0.983')).toBeInTheDocument();
    expect(screen.getByText('12480.5')).toBeInTheDocument(); // energy kWh
    expect(screen.getByText('Phase loss')).toBeInTheDocument();
    expect(screen.getByText('41.5 kWh in the last 24 h')).toBeInTheDocument();
  });

  it('shares the real logger list with the map and assistant screens', async () => {
    api.listLoggers.mockResolvedValue([summary({ latitude: -1.3, longitude: 36.8 })]);
    api.getTelemetry.mockResolvedValue(telemetry());
    render(<DataLogger isAdmin />);
    await screen.findByText('Phase loss');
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
    expect(screen.getAllByText('—').length).toBeGreaterThan(4);
    expect(screen.getAllByText('No reading yet')).toHaveLength(2); // alarms and self-test are unknown, not "clear"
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
    expect(await screen.findByText(/No data loggers are registered yet/)).toBeInTheDocument();
    expect(api.getTelemetry).not.toHaveBeenCalled();
  });

  const GRAPHS = ['3-Phase Voltage', '3-Phase Current', 'Active & Reactive Power', 'Power Factor & Frequency', 'Load by Phase', 'Consumption by Hour'];

  it('draws every graph even when the service is unreachable, and offers a retry', async () => {
    localStorage.setItem('motech_logger_source', 'live');
    api.listLoggers.mockRejectedValue(new Error('Cannot reach the server.'));
    render(<DataLogger isAdmin />);
    expect(await screen.findByText(/not reachable: Cannot reach the server\./)).toBeInTheDocument();
    for (const g of GRAPHS) expect(screen.getByText(g)).toBeInTheDocument();
    expect(screen.getAllByText('Data service unreachable').length).toBe(GRAPHS.length);
    api.listLoggers.mockResolvedValue([summary()]);
    api.getTelemetry.mockResolvedValue(telemetry());
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    await waitFor(() => expect(screen.queryByText(/not reachable/)).not.toBeInTheDocument());
    expect(await screen.findByText('Phase loss')).toBeInTheDocument();
  });

  it('draws every graph with the right overlay when no logger exists yet', async () => {
    api.listLoggers.mockResolvedValue([]);
    render(<DataLogger isAdmin />);
    await screen.findByText(/No data loggers are registered yet/);
    for (const g of GRAPHS) expect(screen.getByText(g)).toBeInTheDocument();
    expect(screen.getAllByText('No logger selected').length).toBe(GRAPHS.length);
  });

  it('changes the chart window', async () => {
    api.listLoggers.mockResolvedValue([summary()]);
    api.getTelemetry.mockResolvedValue(telemetry());
    render(<DataLogger isAdmin />);
    await screen.findByText('Phase loss');
    fireEvent.click(screen.getByRole('button', { name: '30 min' }));
    await waitFor(() => expect(api.getTelemetry).toHaveBeenCalledWith('DL-0001', 30));
    fireEvent.click(screen.getByRole('button', { name: '24 h' }));
    await waitFor(() => expect(api.getTelemetry).toHaveBeenCalledWith('DL-0001', 1440));
    expect(screen.getByText(/Volts to neutral, last 24 h/)).toBeInTheDocument();
  });

  it('rotates a key after confirmation and shows the new key once', async () => {
    api.listLoggers.mockResolvedValue([summary()]);
    api.getTelemetry.mockResolvedValue(telemetry());
    api.rotateLoggerKey.mockResolvedValue({ logger: summary(), ingestKey: 'DL-0001.newsecretnewsecretnewsecret' });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<DataLogger isAdmin />);
    await screen.findByText('Phase loss');
    fireEvent.click(screen.getByLabelText('Issue a new key for Logger A'));
    expect(await screen.findByText('DL-0001.newsecretnewsecretnewsecret')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /I have saved it/ }));
    expect(screen.queryByText('DL-0001.newsecretnewsecretnewsecret')).not.toBeInTheDocument();
  });

  it('does nothing when a delete is not confirmed, and deletes when it is', async () => {
    api.listLoggers.mockResolvedValue([summary()]);
    api.getTelemetry.mockResolvedValue(telemetry());
    api.deleteLogger.mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<DataLogger isAdmin />);
    await screen.findByText('Phase loss');
    fireEvent.click(screen.getByLabelText('Delete Logger A'));
    expect(api.deleteLogger).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByLabelText('Delete Logger A'));
    await waitFor(() => expect(api.deleteLogger).toHaveBeenCalledWith('DL-0001'));
  });

  it('blocks non-admins without calling the API', () => {
    render(<DataLogger isAdmin={false} />);
    expect(screen.getByText('Admin Access Only')).toBeInTheDocument();
    expect(api.listLoggers).not.toHaveBeenCalled();
  });

  describe('simulation mode', () => {
    it('switches to simulated data on its own when the service is unreachable and no choice was saved', async () => {
      api.listLoggers.mockRejectedValue(new Error('Cannot reach the server.'));
      render(<DataLogger isAdmin />);
      expect(await screen.findByText(/showing SIMULATED data/)).toBeInTheDocument();
      expect(screen.getByText('SIMULATED')).toBeInTheDocument();
      expect(screen.queryByText(/not reachable/)).not.toBeInTheDocument();
      expect(screen.getByLabelText('Logger')).toHaveValue('SIM-0001');
      expect(screen.getByRole('button', { name: /Add Data Logger/ })).toBeEnabled();
      expect(screen.queryByLabelText(/Issue a new key/)).not.toBeInTheDocument();
    });

    it('refreshes the readings every second', async () => {
      localStorage.setItem('motech_logger_source', 'sim');
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
      try {
        render(<DataLogger isAdmin />);
        const volts = () => (screen.getByText('L1').closest('tr') as HTMLElement).textContent;
        const first = volts();
        expect(first).toMatch(/\d{3}\.\d/);
        const seen = new Set([first]);
        for (let i = 0; i < 5; i++) {
          await act(async () => {
            vi.advanceTimersByTime(1000);
          });
          seen.add(volts());
        }
        expect(seen.size).toBeGreaterThan(2);
        expect(api.listLoggers).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('adds and removes a simulated logger without the API', async () => {
      localStorage.setItem('motech_logger_source', 'sim');
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      render(<DataLogger isAdmin />);
      fireEvent.click(screen.getByRole('button', { name: /Add Data Logger/ }));
      fireEvent.change(screen.getByPlaceholderText('MoTech 3-Phase Logger C'), { target: { value: 'Test Logger' } });
      fireEvent.change(screen.getByPlaceholderText('MT3PL-2026-0003'), { target: { value: 'SN-TEST-9' } });
      fireEvent.change(screen.getByPlaceholderText('Kasarani Feeder'), { target: { value: 'Mombasa' } });
      fireEvent.change(screen.getByPlaceholderText('+254700000000'), { target: { value: '+254711000000' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add Logger' }));
      await waitFor(() => expect(screen.getByLabelText('Logger')).toHaveValue('SIM-0003'));
      expect(api.registerLogger).not.toHaveBeenCalled();
      expect(JSON.parse(localStorage.getItem('motech_sim_loggers') ?? '[]')).toHaveLength(3);
      fireEvent.click(screen.getByLabelText('Delete Test Logger'));
      await waitFor(() => expect(screen.getByLabelText('Logger')).toHaveValue('SIM-0001'));
      expect(api.deleteLogger).not.toHaveBeenCalled();
    });

    it('lets the first logger be added from the empty dropdown', async () => {
      localStorage.setItem('motech_logger_source', 'live');
      api.listLoggers.mockResolvedValue([]);
      render(<DataLogger isAdmin />);
      const btn = await screen.findByRole('button', { name: /No loggers registered/ });
      fireEvent.click(btn);
      expect(screen.getByRole('heading', { name: 'Add Data Logger' })).toBeInTheDocument();
    });

    it('adds a live logger even while the service is down (shows the error from the API)', async () => {
      localStorage.setItem('motech_logger_source', 'live');
      api.listLoggers.mockRejectedValue(new Error('Cannot reach the server.'));
      render(<DataLogger isAdmin />);
      await screen.findByText(/not reachable/);
      expect(screen.getByRole('button', { name: /Add Data Logger/ })).toBeEnabled();
    });
  });
});
