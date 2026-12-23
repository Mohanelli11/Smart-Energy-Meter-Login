import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GaugeIcon,
  ActivityIcon,
  ZapIcon,
  CpuIcon,
  HardDriveIcon,
  RadioIcon,
  PlusCircleIcon,
  XIcon,
  ShieldAlertIcon,
  CheckCircle2Icon,
  WifiIcon,
  WifiOffIcon,
  TrendingUpIcon,
  BatteryChargingIcon,
  AlertTriangleIcon,
  MapPinIcon,
  CopyIcon } from
'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend } from
'recharts';
import { geocodeDevice, resolveCoordinatesSync } from '../utils/geocoding';
import {
  cacheLoggersForOtherScreens,
  getTelemetry,
  listLoggers,
  registerLogger,
  timeAgo,
  type LoggerSummary,
  type LoggerTelemetry } from
'../utils/loggerApi';

interface DataLoggerProps {
  isAdmin: boolean;
}

const LIST_REFRESH_MS = 10_000;
const TELEMETRY_REFRESH_MS = 3_000;

const fmt = (v: number | undefined | null, digits: number, unit = ''): string =>
v === undefined || v === null || !Number.isFinite(v) ? '—' : `${v.toFixed(digits)}${unit}`;

const triple = (v: number[] | undefined, digits: number, unit: string): string =>
v ? `${v.map((x) => x.toFixed(digits)).join(' / ')} ${unit}` : '—';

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
  const [loggers, setLoggers] = useState<LoggerSummary[]>([]);
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [listError, setListError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<LoggerTelemetry | null>(null);
  const [telemetryError, setTelemetryError] = useState('');
  const [now, setNow] = useState(() => Date.now());

  const [showAddModal, setShowAddModal] = useState(false);
  const [form, setForm] = useState({
    name: '',
    serialNumber: '',
    location: '',
    gsmNumber: ''
  });
  const [formError, setFormError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [issuedKey, setIssuedKey] = useState<{name: string;key: string;} | null>(null);
  const [copied, setCopied] = useState(false);

  const refreshList = useCallback(async () => {
    try {
      const next = await listLoggers();
      setLoggers(next);
      cacheLoggersForOtherScreens(next);
      setListState('ready');
      setListError('');
      setSelectedId((cur) => cur && next.some((l) => l.id === cur) ? cur : next[0]?.id ?? null);
    } catch (err) {
      setListState('error');
      setListError(err instanceof Error ? err.message : 'Could not load data loggers.');
    }
  }, []);

  useEffect(() => {
    void refreshList();
    const timer = setInterval(() => void refreshList(), LIST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshList]);

  // Poll the selected logger. A request still in flight is never overlapped by the next tick.
  const inFlight = useRef(false);
  useEffect(() => {
    setTelemetry(null);
    setTelemetryError('');
    if (!selectedId) return;
    let cancelled = false;
    const tick = async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        const data = await getTelemetry(selectedId);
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
  }, [selectedId]);

  const selected = loggers.find((l) => l.id === selectedId) ?? null;
  const latest = telemetry?.latest ?? null;
  const online = telemetry?.online ?? false;

  const series = useMemo(
    () =>
    (telemetry?.series ?? []).map((p) => ({
      t: new Date(p.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      L1: p.v[0],
      L2: p.v[1],
      L3: p.v[2]
    })),
    [telemetry]
  );

  const loadProfile = useMemo(
    () =>
    (telemetry?.hourly ?? []).map((h) => ({
      hour: `${new Date(h.hourStart).getHours().toString().padStart(2, '0')}:00`,
      kWh: h.kWh
    })),
    [telemetry]
  );

  const handleAddLogger = async () => {
    if (
    !form.name.trim() ||
    !form.serialNumber.trim() ||
    !form.location.trim() ||
    !form.gsmNumber.trim())
    {
      setFormError('All fields are required.');
      return;
    }
    setIsSaving(true);
    try {
      // Resolve the device's coordinates for the Device Locations map; registration works without them.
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

  const copyKey = async () => {
    if (!issuedKey) return;
    try {
      await navigator.clipboard.writeText(issuedKey.key);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const features = [
  {
    icon: <GaugeIcon className="h-5 w-5" />,
    label: 'Three-Phase Metering',
    desc: 'Voltage, current, power and energy per phase'
  },
  {
    icon: <HardDriveIcon className="h-5 w-5" />,
    label: 'On-Device Flash Log',
    desc: '1 s records in external flash, energy recovered after a power cut'
  },
  {
    icon: <RadioIcon className="h-5 w-5" />,
    label: 'Remote Reporting',
    desc: 'Snapshots are posted here with a per-logger key'
  },
  {
    icon: <ActivityIcon className="h-5 w-5" />,
    label: 'Alarms & Self-Test',
    desc: 'Over/under voltage, phase loss, input clipping, clock and storage faults'
  }];

  const peakW = telemetry?.peakActivePowerW ?? null;
  const records = [
  {
    icon: <TrendingUpIcon className="h-5 w-5 text-blue-600" />,
    label: 'Energy, last 24 h',
    value: telemetry?.last24hKWh != null ? `${telemetry.last24hKWh.toFixed(1)} kWh` : '—'
  },
  {
    icon: <ZapIcon className="h-5 w-5 text-yellow-600" />,
    label: 'Peak demand (recent window)',
    value: peakW !== null ? `${(peakW / 1000).toFixed(2)} kW` : '—'
  },
  {
    icon: <BatteryChargingIcon className="h-5 w-5 text-green-600" />,
    label: 'Power factor',
    value: fmt(latest?.powerFactor, 3)
  },
  {
    icon: <AlertTriangleIcon className="h-5 w-5 text-red-600" />,
    label: 'Active alarms',
    value: latest ? String(latest.alarms.length) : '—'
  }];

  const dim = selected && !online ? 'opacity-60' : '';

  return (
    <div className="space-y-6">
      {/* Intro / capabilities */}
      <section className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div className="flex items-start">
            <div className="p-3 bg-blue-100 rounded-lg mr-4">
              <CpuIcon className="h-7 w-7 text-blue-600" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-gray-900">
                MoTech 3-Phase Data Logger
              </h2>
              <p className="text-gray-500 mt-1 max-w-2xl">
                Three-phase power monitoring with on-device logging and remote
                telemetry. Values on this page are the readings each logger
                reports; nothing is simulated.
              </p>
            </div>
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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
          {features.map((f) =>
          <div
            key={f.label}
            className="border border-gray-200 rounded-lg p-4 flex flex-col">

              <div className="flex items-center text-blue-600 mb-2">
                <span className="p-2 bg-blue-50 rounded-lg mr-2">{f.icon}</span>
                <CheckCircle2Icon className="h-4 w-4 text-green-500 ml-auto" />
              </div>
              <p className="font-semibold text-gray-900 text-sm">{f.label}</p>
              <p className="text-xs text-gray-500 mt-1">{f.desc}</p>
            </div>
          )}
        </div>
      </section>

      {issuedKey &&
      <section
        className="bg-amber-50 p-5 rounded-lg border border-amber-300"
        role="alert">

          <p className="font-semibold text-amber-900">
            Ingest key for {issuedKey.name}: copy it now, it is shown only once.
          </p>
          <p className="text-sm text-amber-800 mt-1">
            Configure the logger gateway to POST each JSON snapshot to{' '}
            <code className="font-mono">{window.location.origin}/api/loggers/ingest</code>{' '}
            with the header <code className="font-mono">Authorization: Bearer &lt;key&gt;</code>.
            Keep the key out of source control. If it is lost, register the logger again.
          </p>
          <div className="mt-3 flex items-center gap-2">
            <code className="flex-1 px-3 py-2 bg-white border border-amber-200 rounded font-mono text-sm break-all select-all">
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

      {/* Registered loggers */}
      <section className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
        <h3 className="text-lg font-semibold text-gray-900 mb-4">
          Registered Loggers
        </h3>
        {listState === 'loading' &&
        <p className="text-gray-500 text-sm">Loading data loggers…</p>
        }
        {listState === 'error' &&
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded p-2">
            {listError}
          </p>
        }
        {listState === 'ready' && loggers.length === 0 &&
        <p className="text-gray-500 text-sm">
            No data loggers registered yet. Add one to begin monitoring.
          </p>
        }
        {loggers.length > 0 &&
        <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  {[
                'Device',
                'Serial No.',
                'Location',
                'GSM Number',
                'Status',
                'Last Data'].
                map((h) =>
                <th
                  key={h}
                  className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">

                      {h}
                    </th>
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

                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-medium text-gray-900">{l.name}</div>
                      <div className="text-xs text-gray-400">{l.id}</div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                      {l.serialNumber}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                      {l.location}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                      {l.gsmNumber}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {l.online ?
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-green-100 text-green-800">
                          <WifiIcon className="h-3 w-3 mr-1" /> Online
                        </span> :

                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-gray-100 text-gray-600">
                          <WifiOffIcon className="h-3 w-3 mr-1" /> Offline
                        </span>
                  }
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-xs text-gray-500">
                      {l.lastSeen ? `${new Date(l.lastSeen).toLocaleString()} (${timeAgo(l.lastSeen, now)})` : 'Never'}
                    </td>
                  </tr>
              )}
              </tbody>
            </table>
          </div>
        }
      </section>

      {/* Live monitored parameters */}
      <section>
        <div className="flex items-center mb-4 flex-wrap gap-2">
          <span
            className={`inline-block w-2 h-2 rounded-full mr-2 ${online ? 'bg-green-500 animate-pulse' : 'bg-gray-400'}`} />

          <h3 className="text-lg font-semibold text-gray-900">
            Real-Time Monitoring{selected ? `: ${selected.name}` : ''}
          </h3>
          {latest &&
          <span className="text-xs text-gray-500 ml-2">
              reading from {new Date(latest.t).toLocaleTimeString()}
              {latest.fw ? ` · firmware ${latest.fw}` : ''}
            </span>
          }
        </div>

        {!selected && listState === 'ready' &&
        <p className="text-sm text-gray-500">
            Register a data logger to see its readings here.
          </p>
        }
        {telemetryError &&
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded p-2 mb-4">
            {telemetryError}
          </p>
        }
        {selected && telemetry && !latest &&
        <p className="text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded p-3 mb-4">
            Waiting for the first reading from {selected.name}. Once its gateway
            posts data with this logger&apos;s key, values appear here.
          </p>
        }
        {selected && latest && !online &&
        <p className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded p-3 mb-4">
            This logger is offline. Last data {timeAgo(telemetry?.lastSeen ?? null, now)};
            the values below are its last reading, not current.
          </p>
        }
        {latest && !latest.valid &&
        <p className="text-sm text-red-900 bg-red-50 border border-red-200 rounded p-3 mb-4">
            The logger flags its latest measurement as not valid
            {latest.health.length ? ` (${latest.health.join(', ')})` : ''}. Do not rely on these values.
          </p>
        }
        {latest && !latest.clockOk &&
        <p className="text-xs text-gray-500 mb-4">
            The logger&apos;s clock is not set or is wrong, so readings are filed under the time the server received them.
          </p>
        }

        <div className={`grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 ${dim}`}>
          <MetricCard
            title="Voltage (3-Phase)"
            value={triple(latest?.voltage, 0, 'V')}
            sub="L1 / L2 / L3 (to neutral)"
            accent="blue" />

          <MetricCard
            title="Line Voltage"
            value={triple(latest?.lineVoltage ?? undefined, 0, 'V')}
            sub="L1-L2 / L2-L3 / L3-L1"
            accent="blue" />

          <MetricCard
            title="Current (3-Phase)"
            value={triple(latest?.current, 1, 'A')}
            sub="L1 / L2 / L3"
            accent="indigo" />

          <MetricCard
            title="Active Power"
            value={latest ? `${fmt(latest.activePowerW / 1000, 2)} kW` : '—'}
            sub={latest ? `${latest.powerW.map((p) => (p / 1000).toFixed(2)).join(' / ')} kW per phase` : 'Total'}
            accent="indigo" />

          <MetricCard
            title="Reactive / Apparent"
            value={latest ? `${fmt(latest.reactivePowerVar / 1000, 2)} kvar / ${fmt(latest.apparentPowerVa / 1000, 2)} kVA` : '—'}
            sub="Total"
            accent="purple" />

          <MetricCard
            title="Power Factor"
            value={fmt(latest?.powerFactor, 3)}
            sub="System"
            accent="green" />

          <MetricCard
            title="Frequency"
            value={latest ? `${fmt(latest.frequencyHz, 2)} Hz` : '—'}
            sub="Grid frequency"
            accent="yellow" />

          <MetricCard
            title="Energy"
            value={latest ? `${fmt(latest.energyWh / 1000, 1)} kWh` : '—'}
            sub="Cumulative (logger counter)"
            accent="blue" />

        </div>

        {latest &&
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
            <FlagList title="Alarms" empty="No active alarms" items={latest.alarms} tone="red" />
            <FlagList title="Self-test" empty="All checks passing" items={latest.health} tone="amber" />
          </div>
        }
      </section>

      {/* Charts */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
          <h3 className="text-sm font-semibold text-gray-900 mb-4">
            3-Phase Voltage (recent readings)
          </h3>
          {series.length === 0 ?
          <p className="text-sm text-gray-500 py-16 text-center">
              No readings in the last 15 minutes.
            </p> :

          <div
            style={{
              width: '100%',
              height: 260
            }}>

              <ResponsiveContainer>
                <LineChart data={series}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                  <XAxis
                  dataKey="t"
                  tick={{
                    fontSize: 11
                  }} />

                  <YAxis
                  domain={['auto', 'auto']}
                  tick={{
                    fontSize: 11
                  }} />

                  <Tooltip />
                  <Legend />
                  <Line
                  type="monotone"
                  dataKey="L1"
                  stroke="#2563eb"
                  dot={false}
                  isAnimationActive={false} />

                  <Line
                  type="monotone"
                  dataKey="L2"
                  stroke="#16a34a"
                  dot={false}
                  isAnimationActive={false} />

                  <Line
                  type="monotone"
                  dataKey="L3"
                  stroke="#9333ea"
                  dot={false}
                  isAnimationActive={false} />

                </LineChart>
              </ResponsiveContainer>
            </div>
          }
        </div>

        <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
          <h3 className="text-sm font-semibold text-gray-900 mb-1">
            Consumption by hour (last 24 h)
          </h3>
          <p className="text-xs text-gray-400 mb-3">
            From the logger&apos;s energy counter. Hours with no readings are left empty, not estimated.
          </p>
          <div
            style={{
              width: '100%',
              height: 240
            }}>

            <ResponsiveContainer>
              <BarChart data={loadProfile}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis
                  dataKey="hour"
                  tick={{
                    fontSize: 9
                  }}
                  interval={2} />

                <YAxis
                  tick={{
                    fontSize: 11
                  }} />

                <Tooltip />
                <Bar dataKey="kWh" fill="#2563eb" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Records */}
      <section className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
        <h3 className="text-lg font-semibold text-gray-900 mb-4">
          Logger Records
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {records.map((r) =>
          <div
            key={r.label}
            className="flex items-center p-4 bg-gray-50 rounded-lg border border-gray-100">

              <div className="p-2 bg-white rounded-lg shadow-sm mr-3">
                {r.icon}
              </div>
              <div>
                <p className="text-xs text-gray-500">{r.label}</p>
                <p className="font-semibold text-gray-900">{r.value}</p>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Add Logger Modal */}
      {showAddModal &&
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md">
            <div className="flex items-center justify-between p-5 border-b border-gray-200">
              <h3 className="text-lg font-bold text-gray-900">
                Add Data Logger
              </h3>
              <button
              onClick={() => setShowAddModal(false)}
              className="text-gray-400 hover:text-gray-600"
              aria-label="Close">

                <XIcon className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              {formError &&
            <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded p-2">
                  {formError}
                </p>
            }
              <FormField
              label="Device Name"
              value={form.name}
              onChange={(v) =>
              setForm({
                ...form,
                name: v
              })
              }
              placeholder="MoTech 3-Phase Logger C" />

              <FormField
              label="Serial Number"
              value={form.serialNumber}
              onChange={(v) =>
              setForm({
                ...form,
                serialNumber: v
              })
              }
              placeholder="MT3PL-2026-0003" />

              <FormField
              label="Location"
              value={form.location}
              onChange={(v) =>
              setForm({
                ...form,
                location: v
              })
              }
              placeholder="Kasarani Feeder" />

              <FormField
              label="GSM SIM Number"
              value={form.gsmNumber}
              onChange={(v) =>
              setForm({
                ...form,
                gsmNumber: v
              })
              }
              placeholder="+254700000000" />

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

                {isSaving ?
              <>
                    <MapPinIcon className="h-4 w-4 mr-2 animate-pulse" />
                    Registering…
                  </> :

              'Add Logger'
              }
              </button>
            </div>
          </div>
        </div>
      }
    </div>);

}
function FlagList({
  title,
  empty,
  items,
  tone




}: {title: string;empty: string;items: string[];tone: 'red' | 'amber';}) {
  const chip = tone === 'red' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800';
  return (
    <div className="bg-white p-4 rounded-lg shadow-sm border border-gray-200">
      <p className="text-xs text-gray-500 mb-2">{title}</p>
      {items.length === 0 ?
      <p className="text-sm text-green-700">{empty}</p> :

      <div className="flex flex-wrap gap-2">
          {items.map((i) =>
        <span key={i} className={`px-2 py-0.5 rounded-full text-xs ${chip}`}>
              {i}
            </span>
        )}
        </div>
      }
    </div>);

}
function MetricCard({
  title,
  value,
  sub,
  accent





}: {title: string;value: string;sub: string;accent: 'blue' | 'indigo' | 'green' | 'yellow' | 'purple' | 'red';}) {
  const accents: Record<string, string> = {
    blue: 'border-l-blue-500',
    indigo: 'border-l-indigo-500',
    green: 'border-l-green-500',
    yellow: 'border-l-yellow-500',
    purple: 'border-l-purple-500',
    red: 'border-l-red-500'
  };
  return (
    <div
      className={`bg-white p-4 rounded-lg shadow-sm border border-gray-200 border-l-4 ${accents[accent]}`}>

      <p className="text-xs text-gray-500">{title}</p>
      <p className="text-lg font-bold text-gray-900 mt-1 tabular-nums">
        {value}
      </p>
      <p className="text-xs text-gray-400 mt-0.5">{sub}</p>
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
      <label className="block text-sm font-medium text-gray-700 mb-1">
        {label}
      </label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" />

    </div>);

}
