import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  CopyIcon,
  CpuIcon,
  GaugeIcon,
  KeyRoundIcon,
  MapPinIcon,
  PlusCircleIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  Trash2Icon,
  WifiIcon,
  WifiOffIcon,
  XIcon,
  ZapIcon } from
'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis } from
'recharts';
import apiClient from '../services/api/client';
import { DEMO_MODE } from '../features/authentication/demo/demoAuth';
import { geocodeDevice, resolveCoordinatesSync } from '../utils/geocoding';
import {
  cacheLoggersForOtherScreens,
  deleteLogger,
  getTelemetry,
  listLoggers,
  registerLogger,
  rotateLoggerKey,
  timeAgo,
  type LoggerSummary,
  type LoggerTelemetry } from
'../utils/loggerApi';
import {
  loadSimLoggers,
  nextSimId,
  saveSimLoggers,
  simulatedSummary,
  simulateTelemetry,
  type SimLogger } from
'../utils/loggerSimulator';

interface DataLoggerProps {
  isAdmin: boolean;
}

const LIST_REFRESH_MS = 10_000;
const TELEMETRY_REFRESH_MS = 3_000;
/** Chart windows in minutes. Up to 60 are live readings; longer ones are averages of stored history. */
const RANGES = [5, 15, 30, 60, 360, 1440] as const;
const rangeLabel = (m: number) => m >= 60 ? `${m / 60} h` : `${m} min`;
const PHASE_COLORS = { L1: '#2563eb', L2: '#16a34a', L3: '#9333ea' } as const;
const NOMINAL_V = 240;
const SIM_TICK_MS = 1_000;
const SOURCE_KEY = 'motech_logger_source';

type Source = 'live' | 'sim';
const readSource = (): Source | null => {
  try {
    const v = localStorage.getItem(SOURCE_KEY);
    return v === 'live' || v === 'sim' ? v : null;
  } catch {
    return null;
  }
};

const fmt = (v: number | undefined | null, digits: number): string =>
v === undefined || v === null || !Number.isFinite(v) ? '—' : v.toFixed(digits);

/** Access gate. Kept separate from the body so the body's hooks always run in the same order. */
export function DataLogger({ isAdmin }: DataLoggerProps) {
  if (!isAdmin) {
    return (
      <div className="bg-white p-10 rounded-lg shadow text-center">
        <ShieldAlertIcon className="h-14 w-14 text-red-500 mx-auto mb-4" />
        <h2 className="text-xl font-bold text-gray-900 mb-2">
          Admin Access Only
        </h2>
        <p className="text-gray-600 max-w-md mx-auto">
          The 3-Phase Data Logger section is restricted to administrators.
          Please contact your system administrator if you require access.
        </p>
      </div>);

  }
  return <DataLoggerPanel />;
}

function DataLoggerPanel() {
  // Whether the person has chosen a data source before. Without a choice, an unreachable service switches to simulation.
  const savedChoice = useRef<Source | null>(readSource());
  const everConnected = useRef(false);
  const [source, setSource] = useState<Source>(savedChoice.current ?? 'live');
  const [autoSim, setAutoSim] = useState(false);
  const simulating = source === 'sim';

  const [liveLoggers, setLiveLoggers] = useState<LoggerSummary[]>([]);
  const [simLoggers, setSimLoggers] = useState<SimLogger[]>(loadSimLoggers);
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [listError, setListError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<LoggerTelemetry | null>(null);
  const [telemetryError, setTelemetryError] = useState('');
  const [minutes, setMinutes] = useState<number>(15);
  const [now, setNow] = useState(() => Date.now());

  const [showAddModal, setShowAddModal] = useState(false);
  const [form, setForm] = useState({ name: '', serialNumber: '', location: '', gsmNumber: '' });
  const [formError, setFormError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [issuedKey, setIssuedKey] = useState<{name: string;key: string;} | null>(null);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState('');

  const chooseSource = (next: Source) => {
    savedChoice.current = next;
    try {
      localStorage.setItem(SOURCE_KEY, next);
    } catch {
      /* remembered only until the page is reloaded */
    }
    setAutoSim(false);
    setActionError('');
    setTelemetry(null);
    setSource(next);
  };

  const loggers: LoggerSummary[] = useMemo(
    () => simulating ? simLoggers.map((l) => simulatedSummary(l, now)) : liveLoggers,
    [simulating, simLoggers, liveLoggers, now]
  );
  const idKey = loggers.map((l) => l.id).join(',');
  useEffect(() => {
    setSelectedId((cur) => cur && idKey.split(',').includes(cur) ? cur : idKey.split(',')[0] || null);
  }, [idKey, simulating]);

  const refreshList = useCallback(async () => {
    try {
      const next = await listLoggers();
      everConnected.current = true;
      setLiveLoggers(next);
      cacheLoggersForOtherScreens(next);
      setListState('ready');
      setListError('');
    } catch (err) {
      setListState('error');
      setListError(err instanceof Error ? err.message : 'Could not load data loggers.');
      // First visit, service down, and no saved choice: show the simulation instead of an empty page.
      if (!savedChoice.current && !everConnected.current) {
        setAutoSim(true);
        setTelemetry(null);
        setSource('sim');
      }
    }
  }, []);

  useEffect(() => {
    if (simulating) return;
    void refreshList();
    const timer = setInterval(() => void refreshList(), LIST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshList, simulating]);

  // Simulation: regenerate the readings and every graph once a second.
  const simSelected = simLoggers.find((l) => l.id === selectedId) ?? null;
  useEffect(() => {
    if (!simulating) return;
    setTelemetryError('');
    if (!simSelected) {
      setTelemetry(null);
      return;
    }
    const tick = () => {
      const t = Date.now();
      setTelemetry(simulateTelemetry(simSelected, minutes, t));
      setNow(t);
    };
    tick();
    const timer = setInterval(tick, SIM_TICK_MS);
    return () => clearInterval(timer);
  }, [simulating, simSelected, minutes]);

  // Live: poll the selected logger. A request still in flight is never overlapped by the next tick.
  const inFlight = useRef(false);
  useEffect(() => {
    if (simulating) return;
    setTelemetry(null);
    setTelemetryError('');
    if (!selectedId) return;
    let cancelled = false;
    const tick = async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const data = await getTelemetry(selectedId, minutes);
        if (!cancelled) {
          setTelemetry(data);
          setTelemetryError('');
        }
      } catch (err) {
        if (!cancelled) setTelemetryError(err instanceof Error ? err.message : 'Could not load telemetry.');
      } finally {
        inFlight.current = false;
        if (!cancelled) setNow(Date.now());
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), TELEMETRY_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selectedId, minutes, simulating]);

  const selected = loggers.find((l) => l.id === selectedId) ?? null;
  const latest = telemetry?.latest ?? null;
  const online = telemetry?.online ?? false;
  const serverDown = !simulating && listState === 'error';

  const series = useMemo(
    () =>
    (telemetry?.series ?? []).map((p) => ({
      t: new Date(p.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      V1: p.v[0], V2: p.v[1], V3: p.v[2],
      I1: p.i[0], I2: p.i[1], I3: p.i[2],
      kW: p.activePowerW / 1000,
      kvar: p.reactivePowerVar / 1000,
      pf: p.powerFactor,
      hz: p.frequencyHz
    })),
    [telemetry]
  );

  const hourly = useMemo(
    () =>
    (telemetry?.hourly ?? []).map((h) => ({
      hour: `${new Date(h.hourStart).getHours().toString().padStart(2, '0')}:00`,
      kWh: h.kWh
    })),
    [telemetry]
  );

  const phases = latest ?
  ['L1', 'L2', 'L3'].map((name, k) => ({
    name,
    volts: latest.voltage[k],
    amps: latest.current[k],
    kW: latest.powerW[k] / 1000,
    lineV: latest.lineVoltage?.[k] ?? null
  })) :
  [];

  // Current imbalance: worst deviation from the mean, as a share of the mean.
  const meanAmps = phases.length ? phases.reduce((a, p) => a + p.amps, 0) / phases.length : 0;
  const imbalance = meanAmps > 0.5 ?
  Math.max(...phases.map((p) => Math.abs(p.amps - meanAmps))) / meanAmps * 100 :
  null;

  const handleAddLogger = async () => {
    if (!form.name.trim() || !form.serialNumber.trim() || !form.location.trim() || !form.gsmNumber.trim()) {
      setFormError('All fields are required.');
      return;
    }
    if (simulating) {
      // Simulation: nothing is sent anywhere; the logger exists only in this browser.
      const created: SimLogger = {
        id: nextSimId(simLoggers),
        name: form.name.trim(),
        serialNumber: form.serialNumber.trim(),
        location: form.location.trim(),
        gsmNumber: form.gsmNumber.trim(),
        createdAt: new Date().toISOString()
      };
      if (simLoggers.some((l) => l.serialNumber.toLowerCase() === created.serialNumber.toLowerCase())) {
        setFormError('A logger with that serial number already exists.');
        return;
      }
      const next = [...simLoggers, created];
      setSimLoggers(next);
      saveSimLoggers(next);
      setSelectedId(created.id);
      setForm({ name: '', serialNumber: '', location: '', gsmNumber: '' });
      setFormError('');
      setShowAddModal(false);
      return;
    }
    setIsSaving(true);
    try {
      // Resolve coordinates for the Device Locations map; registration works without them.
      let coords: {latitude: number;longitude: number;};
      try {
        const geo = await geocodeDevice(form.location.trim(), form.serialNumber.trim());
        coords = { latitude: geo.latitude, longitude: geo.longitude };
      } catch {
        coords = resolveCoordinatesSync(form.location.trim(), form.serialNumber.trim());
      }
      const { logger, ingestKey } = await registerLogger({
        name: form.name.trim(),
        serialNumber: form.serialNumber.trim(),
        location: form.location.trim(),
        gsmNumber: form.gsmNumber.trim(),
        ...coords
      });
      setIssuedKey({ name: logger.name, key: ingestKey });
      setCopied(false);
      setForm({ name: '', serialNumber: '', location: '', gsmNumber: '' });
      setFormError('');
      setShowAddModal(false);
      await refreshList();
      setSelectedId(logger.id);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not register the logger.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRotate = async (l: LoggerSummary) => {
    if (!window.confirm(`Issue a new key for ${l.name}? Its current key stops working immediately, so update the gateway.`)) return;
    try {
      const { ingestKey } = await rotateLoggerKey(l.id);
      setIssuedKey({ name: l.name, key: ingestKey });
      setCopied(false);
      setActionError('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not rotate the key.');
    }
  };

  const handleDelete = async (l: LoggerSummary) => {
    if (simulating) {
      if (!window.confirm(`Remove the simulated logger ${l.name}?`)) return;
      const next = simLoggers.filter((x) => x.id !== l.id);
      setSimLoggers(next);
      saveSimLoggers(next);
      return;
    }
    if (!window.confirm(`Delete ${l.name} (${l.serialNumber})? Its key stops working and its readings are discarded.`)) return;
    try {
      await deleteLogger(l.id);
      setActionError('');
      await refreshList();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete the logger.');
    }
  };

  const copyKey = async () => {
    if (!issuedKey) return;
    try {
      await navigator.clipboard.writeText(issuedKey.key);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const statusPill = !selected ?
  null :
  simulating ?
  <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-900">
        <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse mr-1.5" /> SIMULATED
      </span> :
  online ?
  <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800">
        <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse mr-1.5" /> Live
      </span> :

  <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-gray-200 text-gray-700">
        <WifiOffIcon className="h-3 w-3 mr-1" /> Offline
      </span>;


  const waiting = !!selected && !latest && !!telemetry;
  const emptyChart = serverDown ?
  'Data service unreachable' :
  !selected ?
  'No logger selected' :
  waiting ?
  'Waiting for first reading' :
  'No readings in this window';
  const dim = selected && latest && !online ? 'opacity-60' : '';
  const blankPhases = ['L1', 'L2', 'L3'].map((name) => ({ name, volts: null, amps: null, kW: null, lineV: null }));

  return (
    <div className="space-y-6">
      {/* Header bar: logger picker, status, window, actions */}
      <section className="bg-white p-5 rounded-lg shadow-sm border border-gray-200">
        <div className="flex flex-wrap items-center gap-4">
          <div className="p-3 bg-blue-100 rounded-lg">
            <CpuIcon className="h-7 w-7 text-blue-600" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-bold text-gray-900">
              MoTech 3-Phase Data Logger
            </h2>
            <p className="text-sm text-gray-500">
              {simulating ?
              'SIMULATED readings, regenerated every second. Not from a real logger.' :
              'Readings reported by the logger. Nothing here is simulated.'}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden" role="group" aria-label="Data source">
            {(['live', 'sim'] as Source[]).map((m) =>
            <button
              key={m}
              onClick={() => chooseSource(m)}
              aria-pressed={source === m}
              className={`px-3 py-2 text-sm ${source === m ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>

                {m === 'live' ? 'Live' : 'Simulation'}
              </button>
            )}
          </div>
          <button
            onClick={() => {
              setFormError('');
              setShowAddModal(true);
            }}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 flex items-center">

            <PlusCircleIcon className="h-4 w-4 mr-2" />
            Add Data Logger
          </button>
        </div>

        <div className="mt-4 pt-4 border-t border-gray-100 flex flex-wrap items-center gap-3">
          <label className="text-sm text-gray-600" htmlFor="logger-select">
            Logger
          </label>
          {loggers.length === 0 ?
          <button
            onClick={() => {
              setFormError('');
              setShowAddModal(true);
            }}
            className="px-3 py-2 border border-blue-300 text-blue-700 rounded-lg text-sm bg-blue-50 hover:bg-blue-100">

              No loggers registered. Add your first logger
            </button> :

          <select
            id="logger-select"
            value={selectedId ?? ''}
            onChange={(e) => setSelectedId(e.target.value || null)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500">

              {loggers.map((l) =>
            <option key={l.id} value={l.id}>
                  {l.name} — {l.serialNumber}
                </option>
            )}
            </select>
          }
          {statusPill}
          {selected &&
          <span className="text-sm text-gray-500 flex items-center">
              <MapPinIcon className="h-4 w-4 mr-1" />
              {selected.location}
              <span className="mx-2 text-gray-300">|</span>
              last data {timeAgo(telemetry?.lastSeen ?? selected.lastSeen, now)}
              {latest?.fw ? <span className="ml-2 text-gray-400">fw {latest.fw}</span> : null}
            </span>
          }
          <div className="ml-auto flex items-center gap-1" role="group" aria-label="Chart window">
            <span className="text-sm text-gray-500 mr-1">Chart window</span>
            {RANGES.map((r) =>
            <button
              key={r}
              onClick={() => setMinutes(r)}
              aria-pressed={minutes === r}
              className={`px-2.5 py-1 text-xs rounded-md border ${minutes === r ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-gray-300 text-gray-600 hover:bg-gray-50'}`}>

                {rangeLabel(r)}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Connection and data-state notices */}
      {serverDown &&
      <section className="bg-red-50 border border-red-200 rounded-lg p-4 flex flex-wrap items-center gap-3" role="alert">
          <AlertTriangleIcon className="h-5 w-5 text-red-600 shrink-0" />
          <div className="flex-1 min-w-[16rem]">
            <p className="text-sm font-medium text-red-900">
              The data logger service is not reachable: {listError}
            </p>
            <p className="text-xs text-red-800 mt-0.5">
              This screen reads from the platform API at <code>{String(apiClient.defaults.baseURL)}/loggers</code>. The
              API server must be deployed and running there, then retry. The panels below fill in as soon as it connects.
              {DEMO_MODE ?
              ' This build also uses the browser-only demo sign-in, which has no API session, so the logger API will refuse it even once reachable. Rebuild without VITE_DEMO_MODE after the API is live.' :
              ''}
            </p>
          </div>
          <button
            onClick={() => void refreshList()}
            className="px-3 py-2 bg-white border border-red-300 text-red-800 rounded-lg text-sm hover:bg-red-100 flex items-center">

            <RefreshCwIcon className="h-4 w-4 mr-1.5" />
            Retry
          </button>
          <button
            onClick={() => chooseSource('sim')}
            className="px-3 py-2 bg-white border border-red-300 text-red-800 rounded-lg text-sm hover:bg-red-100">

            Use simulation
          </button>
        </section>
      }
      {simulating &&
      <section className="bg-amber-50 border border-amber-200 rounded-lg p-4 flex flex-wrap items-center gap-3" role="status">
          <p className="flex-1 min-w-[16rem] text-sm text-amber-900">
            {autoSim ?
          'The data logger service could not be reached, so this page is showing SIMULATED data. ' :
          'Simulation mode: '}
            Values are generated in this browser and refresh every second. Loggers you add here stay on this device and
            never reach the platform.
          </p>
          <button
            onClick={() => chooseSource('live')}
            className="px-3 py-2 bg-white border border-amber-300 text-amber-900 rounded-lg text-sm hover:bg-amber-100">

            Try live data
          </button>
        </section>
      }
      {!simulating && !serverDown && listState === 'ready' && loggers.length === 0 &&
      <section className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-900">
          No data loggers are registered yet. Choose <strong>Add Data Logger</strong> to register one and get its key.
        </section>
      }
      {telemetryError && !serverDown &&
      <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-3">{telemetryError}</p>
      }
      {waiting && !telemetryError &&
      <p className="text-sm text-gray-700 bg-gray-50 border border-gray-200 rounded p-3">
          Waiting for the first reading from {selected?.name}. Once its gateway posts data with this logger&apos;s key,
          every panel below fills in.
        </p>
      }
      {latest && !online &&
      <p className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded p-3">
          This logger is offline. Last data {timeAgo(telemetry?.lastSeen ?? null, now)}; the values below are its last
          reading, not current.
        </p>
      }
      {latest && !latest.valid &&
      <p className="text-sm text-red-900 bg-red-50 border border-red-200 rounded p-3">
          The logger flags its latest measurement as not valid
          {latest.health.length ? ` (${latest.health.join(', ')})` : ''}. Do not rely on these values.
        </p>
      }
      {latest && !latest.clockOk &&
      <p className="text-xs text-gray-500">
          The logger&apos;s clock is not set or is wrong, so readings are filed under the time the server received them.
        </p>
      }
      {actionError &&
      <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-3">{actionError}</p>
      }

      {issuedKey &&
      <section className="bg-amber-50 p-5 rounded-lg border border-amber-300" role="alert">
          <p className="font-semibold text-amber-900">
            Ingest key for {issuedKey.name}: copy it now, it is shown only once.
          </p>
          <p className="text-sm text-amber-800 mt-1">
            Configure the logger gateway to POST each JSON snapshot to{' '}
            <code className="font-mono">{window.location.origin}/api/loggers/ingest</code> with the header{' '}
            <code className="font-mono">Authorization: Bearer &lt;key&gt;</code>. Keep the key out of source control.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-[16rem] px-3 py-2 bg-white border border-amber-200 rounded font-mono text-sm break-all select-all">
              {issuedKey.key}
            </code>
            <button
            onClick={copyKey}
            className="px-3 py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 flex items-center text-sm">

              <CopyIcon className="h-4 w-4 mr-1" />
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
            onClick={() => setIssuedKey(null)}
            className="px-3 py-2 border border-amber-300 rounded-lg text-amber-900 hover:bg-amber-100 text-sm">

              I have saved it
            </button>
          </div>
        </section>
      }

      {/* Headline readings */}
      <section className={`grid grid-cols-2 lg:grid-cols-4 gap-4 ${dim}`}>
        <Kpi
          icon={<ZapIcon className="h-5 w-5" />}
          title="Active Power"
          value={latest ? fmt(latest.activePowerW / 1000, 2) : '—'}
          unit="kW"
          sub={latest ? `${fmt(latest.reactivePowerVar / 1000, 2)} kvar · ${fmt(latest.apparentPowerVa / 1000, 2)} kVA` : 'Reactive · apparent'}
          accent="indigo" />

        <Kpi
          icon={<GaugeIcon className="h-5 w-5" />}
          title="Energy"
          value={latest ? fmt(latest.energyWh / 1000, 1) : '—'}
          unit="kWh"
          sub={telemetry?.last24hKWh != null ? `${telemetry.last24hKWh.toFixed(1)} kWh in the last 24 h` : 'Cumulative counter'}
          accent="blue" />

        <Kpi
          icon={<ActivityIcon className="h-5 w-5" />}
          title="Power Factor"
          value={fmt(latest?.powerFactor, 3)}
          unit=""
          sub="System"
          accent="green" />

        <Kpi
          icon={<ActivityIcon className="h-5 w-5" />}
          title="Frequency"
          value={fmt(latest?.frequencyHz, 2)}
          unit="Hz"
          sub={telemetry?.peakActivePowerW != null ? `Peak ${(telemetry.peakActivePowerW / 1000).toFixed(2)} kW in window` : 'Grid frequency'}
          accent="yellow" />

      </section>

      {/* Per-phase table + status */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className={`lg:col-span-2 bg-white p-5 rounded-lg shadow-sm border border-gray-200 ${dim}`}>
          <h3 className="text-sm font-semibold text-gray-900 mb-3">Per-Phase Readings</h3>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase text-gray-500 border-b border-gray-200">
                  <th className="py-2 pr-4 font-medium">Phase</th>
                  <th className="py-2 pr-4 font-medium text-right">Voltage (V)</th>
                  <th className="py-2 pr-4 font-medium text-right">Current (A)</th>
                  <th className="py-2 pr-4 font-medium text-right">Power (kW)</th>
                  <th className="py-2 font-medium text-right">Line voltage (V)</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {(phases.length ? phases : blankPhases).map((p, k) =>
                <tr key={p.name} className="border-b border-gray-100 last:border-0">
                    <td className="py-2 pr-4">
                      <span className="inline-block w-2.5 h-2.5 rounded-full mr-2" style={{ background: PHASE_COLORS[p.name as keyof typeof PHASE_COLORS] }} />
                      {p.name}
                    </td>
                    <td className="py-2 pr-4 text-right">{fmt(p.volts, 1)}</td>
                    <td className="py-2 pr-4 text-right">{fmt(p.amps, 2)}</td>
                    <td className="py-2 pr-4 text-right">{fmt(p.kW, 2)}</td>
                    <td className="py-2 text-right text-gray-600">
                      {fmt(p.lineV, 0)}
                      <span className="text-xs text-gray-400 ml-1">{['L1-L2', 'L2-L3', 'L3-L1'][k]}</span>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-500 mt-3">
            Current imbalance:{' '}
            <span className="font-medium text-gray-700">{imbalance !== null ? `${imbalance.toFixed(1)} %` : '—'}</span>
            <span className="text-gray-400"> (worst phase vs the mean; shown above 0.5 A average)</span>
          </p>
        </div>

        <div className="bg-white p-5 rounded-lg shadow-sm border border-gray-200 space-y-4">
          <h3 className="text-sm font-semibold text-gray-900">Alarms &amp; Self-Test</h3>
          <FlagList title="Alarms" empty="No active alarms" unknown={!latest} items={latest?.alarms ?? []} tone="red" />
          <FlagList title="Self-test" empty="All checks passing" unknown={!latest} items={latest?.health ?? []} tone="amber" />
        </div>
      </section>

      {/* Graphs: every one is always drawn, with an overlay when there is nothing to plot */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <ChartCard title="3-Phase Voltage" subtitle={`Volts to neutral, last ${rangeLabel(minutes)} · dashed line = ${NOMINAL_V} V nominal, when in range`} empty={series.length === 0} emptyText={emptyChart}>
          <LineChart data={series}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
            <XAxis dataKey="t" tick={{ fontSize: 11 }} minTickGap={32} />
            <YAxis domain={series.length ? ['auto', 'auto'] : [200, 260]} tick={{ fontSize: 11 }} unit=" V" width={56} />
            <Tooltip />
            <Legend />
            <ReferenceLine y={NOMINAL_V} stroke="#9ca3af" strokeDasharray="4 4" />
            <Line type="monotone" dataKey="V1" name="L1" stroke={PHASE_COLORS.L1} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="V2" name="L2" stroke={PHASE_COLORS.L2} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="V3" name="L3" stroke={PHASE_COLORS.L3} dot={false} isAnimationActive={false} />
          </LineChart>
        </ChartCard>

        <ChartCard title="3-Phase Current" subtitle={`Amps RMS, last ${rangeLabel(minutes)}`} empty={series.length === 0} emptyText={emptyChart}>
          <LineChart data={series}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
            <XAxis dataKey="t" tick={{ fontSize: 11 }} minTickGap={32} />
            <YAxis domain={series.length ? ['auto', 'auto'] : [0, 100]} tick={{ fontSize: 11 }} unit=" A" width={56} />
            <Tooltip />
            <Legend />
            <Line type="monotone" dataKey="I1" name="L1" stroke={PHASE_COLORS.L1} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="I2" name="L2" stroke={PHASE_COLORS.L2} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="I3" name="L3" stroke={PHASE_COLORS.L3} dot={false} isAnimationActive={false} />
          </LineChart>
        </ChartCard>

        <ChartCard title="Active & Reactive Power" subtitle={`Total, last ${rangeLabel(minutes)}`} empty={series.length === 0} emptyText={emptyChart}>
          <AreaChart data={series}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
            <XAxis dataKey="t" tick={{ fontSize: 11 }} minTickGap={32} />
            <YAxis tick={{ fontSize: 11 }} width={56} />
            <Tooltip />
            <Legend />
            <Area type="monotone" dataKey="kW" name="Active (kW)" stroke="#4f46e5" fill="#4f46e5" fillOpacity={0.15} isAnimationActive={false} />
            <Area type="monotone" dataKey="kvar" name="Reactive (kvar)" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.1} isAnimationActive={false} />
          </AreaChart>
        </ChartCard>

        <ChartCard title="Power Factor & Frequency" subtitle={`Power factor (left), frequency Hz (right), last ${rangeLabel(minutes)}`} empty={series.length === 0} emptyText={emptyChart}>
          <LineChart data={series}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
            <XAxis dataKey="t" tick={{ fontSize: 11 }} minTickGap={32} />
            <YAxis yAxisId="pf" domain={[0, 1]} tick={{ fontSize: 11 }} width={40} />
            <YAxis yAxisId="hz" orientation="right" domain={series.length ? ['auto', 'auto'] : [49, 51]} tick={{ fontSize: 11 }} width={48} />
            <Tooltip />
            <Legend />
            <Line yAxisId="pf" type="monotone" dataKey="pf" name="Power factor" stroke="#16a34a" dot={false} isAnimationActive={false} />
            <Line yAxisId="hz" type="monotone" dataKey="hz" name="Frequency (Hz)" stroke="#ca8a04" dot={false} isAnimationActive={false} />
          </LineChart>
        </ChartCard>

        <ChartCard title="Load by Phase" subtitle="Active power per phase, latest reading (kW)" empty={phases.length === 0} emptyText={emptyChart}>
          <BarChart data={phases.length ? phases : blankPhases.map((p) => ({ ...p, kW: 0 }))}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
            <XAxis dataKey="name" tick={{ fontSize: 11 }} />
            <YAxis tick={{ fontSize: 11 }} width={56} />
            <Tooltip />
            <Bar dataKey="kW" name="Power (kW)" fill="#4f46e5" radius={[3, 3, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ChartCard>

        <ChartCard title="Consumption by Hour" subtitle="kWh per hour, last 24 h, from the energy counter. Hours with no readings are left empty." empty={!telemetry?.hourly.some((h) => h.kWh !== null)} emptyText={emptyChart === 'No readings in this window' ? 'No energy readings yet' : emptyChart}>
          <BarChart data={hourly}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
            <XAxis dataKey="hour" tick={{ fontSize: 10 }} interval={2} />
            <YAxis tick={{ fontSize: 11 }} width={56} />
            <Tooltip />
            <Bar dataKey="kWh" name="kWh" fill="#2563eb" radius={[3, 3, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ChartCard>
      </section>

      {/* Registered loggers */}
      <section className="bg-white p-5 rounded-lg shadow-sm border border-gray-200">
        <h3 className="text-sm font-semibold text-gray-900 mb-3">Registered Loggers</h3>
        {listState === 'loading' && <p className="text-gray-500 text-sm">Loading data loggers…</p>}
        {listState !== 'loading' && loggers.length === 0 &&
        <p className="text-gray-500 text-sm">{serverDown ? 'Unavailable until the service is reachable.' : 'None registered yet.'}</p>
        }
        {loggers.length > 0 &&
        <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  {['Device', 'Serial No.', 'Location', 'GSM Number', 'Status', 'Last Data', ''].map((h, i) =>
                <th key={i} className="px-4 py-2.5 text-left text-xs font-medium text-gray-500 uppercase">{h}</th>
                )}
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {loggers.map((l) =>
              <tr
                key={l.id}
                onClick={() => setSelectedId(l.id)}
                className={`cursor-pointer hover:bg-gray-50 ${l.id === selectedId ? 'bg-blue-50' : ''}`}
                aria-selected={l.id === selectedId}>

                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <div className="font-medium text-gray-900">{l.name}</div>
                      <div className="text-xs text-gray-400">{l.id}</div>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{l.serialNumber}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{l.location}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{l.gsmNumber}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {l.online ?
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-green-100 text-green-800"><WifiIcon className="h-3 w-3 mr-1" /> Online</span> :
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-gray-100 text-gray-600"><WifiOffIcon className="h-3 w-3 mr-1" /> Offline</span>
                  }
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-xs text-gray-500">
                      {l.lastSeen ? `${new Date(l.lastSeen).toLocaleString()} (${timeAgo(l.lastSeen, now)})` : 'Never'}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-right">
                      {!simulating &&
                      <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleRotate(l);
                    }}
                    className="p-1.5 text-gray-500 hover:text-blue-700 hover:bg-blue-50 rounded"
                    title="Issue a new key"
                    aria-label={`Issue a new key for ${l.name}`}>

                        <KeyRoundIcon className="h-4 w-4" />
                      </button>
                      }
                      <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDelete(l);
                    }}
                    className="p-1.5 text-gray-500 hover:text-red-700 hover:bg-red-50 rounded ml-1"
                    title="Delete logger"
                    aria-label={`Delete ${l.name}`}>

                        <Trash2Icon className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
              )}
              </tbody>
            </table>
          </div>
        }
      </section>

      {/* Add Logger Modal */}
      {showAddModal &&
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md">
            <div className="flex items-center justify-between p-5 border-b border-gray-200">
              <h3 className="text-lg font-bold text-gray-900">Add Data Logger</h3>
              <button onClick={() => setShowAddModal(false)} className="text-gray-400 hover:text-gray-600" aria-label="Close">
                <XIcon className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              {formError && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded p-2">{formError}</p>}
              <FormField label="Device Name" value={form.name} onChange={(v) => setForm({ ...form, name: v })} placeholder="MoTech 3-Phase Logger C" />
              <FormField label="Serial Number" value={form.serialNumber} onChange={(v) => setForm({ ...form, serialNumber: v })} placeholder="MT3PL-2026-0003" />
              <FormField label="Location" value={form.location} onChange={(v) => setForm({ ...form, location: v })} placeholder="Kasarani Feeder" />
              <FormField label="GSM SIM Number" value={form.gsmNumber} onChange={(v) => setForm({ ...form, gsmNumber: v })} placeholder="+254700000000" />
            </div>
            <div className="flex justify-end space-x-3 p-5 border-t border-gray-200">
              <button
              onClick={() => setShowAddModal(false)}
              disabled={isSaving}
              className="px-4 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-50">

                Cancel
              </button>
              <button
              onClick={handleAddLogger}
              disabled={isSaving}
              className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed flex items-center">

                {isSaving ? <><MapPinIcon className="h-4 w-4 mr-2 animate-pulse" />Registering…</> : 'Add Logger'}
              </button>
            </div>
          </div>
        </div>
      }
    </div>);

}

function ChartCard({
  title,
  subtitle,
  empty,
  emptyText,
  children





}: {title: string;subtitle: string;empty: boolean;emptyText: string;children: ReactNode;}) {
  return (
    <div className="bg-white p-5 rounded-lg shadow-sm border border-gray-200">
      <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
      <p className="text-xs text-gray-400 mb-3">{subtitle}</p>
      <div className="relative" style={{ width: '100%', height: 250 }}>
        <ResponsiveContainer>{children as never}</ResponsiveContainer>
        {empty &&
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="px-3 py-1.5 rounded-full bg-gray-100 border border-gray-200 text-xs text-gray-600">
              {emptyText}
            </span>
          </div>
        }
      </div>
    </div>);

}

function Kpi({
  icon,
  title,
  value,
  unit,
  sub,
  accent







}: {icon: ReactNode;title: string;value: string;unit: string;sub: string;accent: 'blue' | 'indigo' | 'green' | 'yellow';}) {
  const accents = {
    blue: { border: 'border-l-blue-500', chip: 'text-blue-600 bg-blue-50' },
    indigo: { border: 'border-l-indigo-500', chip: 'text-indigo-600 bg-indigo-50' },
    green: { border: 'border-l-green-500', chip: 'text-green-600 bg-green-50' },
    yellow: { border: 'border-l-yellow-500', chip: 'text-yellow-600 bg-yellow-50' }
  };
  return (
    <div className={`bg-white p-4 rounded-lg shadow-sm border border-gray-200 border-l-4 ${accents[accent].border}`}>
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-500">{title}</p>
        <span className={`p-1.5 rounded-lg ${accents[accent].chip}`}>{icon}</span>
      </div>
      <p className="mt-1 text-2xl font-bold text-gray-900 tabular-nums">
        {value}
        {unit && value !== '—' ? <span className="text-sm font-medium text-gray-500 ml-1">{unit}</span> : null}
      </p>
      <p className="text-xs text-gray-400 mt-0.5">{sub}</p>
    </div>);

}

function FlagList({
  title,
  empty,
  items,
  unknown,
  tone





}: {title: string;empty: string;items: string[];unknown: boolean;tone: 'red' | 'amber';}) {
  const chip = tone === 'red' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800';
  return (
    <div>
      <p className="text-xs text-gray-500 mb-1.5">{title}</p>
      {unknown ?
      <p className="text-sm text-gray-400">No reading yet</p> :
      items.length === 0 ?
      <p className="text-sm text-green-700 flex items-center"><CheckCircle2Icon className="h-4 w-4 mr-1.5" />{empty}</p> :

      <div className="flex flex-wrap gap-2">
          {items.map((i) =>
        <span key={i} className={`px-2 py-0.5 rounded-full text-xs ${chip}`}>{i}</span>
        )}
        </div>
      }
    </div>);

}

function FormField({
  label,
  value,
  onChange,
  placeholder





}: {label: string;value: string;onChange: (v: string) => void;placeholder?: string;}) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" />

    </div>);

}
