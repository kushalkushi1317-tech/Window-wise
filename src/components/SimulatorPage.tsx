import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  SkipForward,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  MessageCategory,
  OperatingMode,
  SeverityLevel,
} from '../protocol/types.ts';
import type { ComparisonSimulationResult } from '../simulator/engine.ts';
import type { ScenarioId, SimulationConfig } from '../simulator/scenarios.ts';
import type { LiveDeviceClient, LiveSessionState } from '../live/client.ts';
import { QrCodeView } from './QrCodeView.tsx';
import type { NavSection } from './Layout.tsx';

interface SimulatorPageProps {
  mode: OperatingMode;
  simConfig: SimulationConfig;
  onSimConfigChange: (next: SimulationConfig) => void;
  simResult: ComparisonSimulationResult | null;
  simRunning: boolean;
  onRunSimulation: (cfg?: SimulationConfig) => void;
  liveState: LiveSessionState;
  liveClient: LiveDeviceClient;
  onNavigate: (section: NavSection) => void;
  onOpenSetupGuide: () => void;
}

export function SimulatorPage({
  mode,
  simConfig,
  onSimConfigChange,
  simResult,
  simRunning,
  onRunSimulation,
  liveState,
  liveClient,
  onNavigate,
  onOpenSetupGuide,
}: SimulatorPageProps) {
  if (mode === 'LIVE') {
    return (
      <LiveSenderWorkspace
        liveState={liveState}
        liveClient={liveClient}
        onNavigate={onNavigate}
        onOpenSetupGuide={onOpenSetupGuide}
      />
    );
  }

  return (
    <DeterministicSimulatorView
      simConfig={simConfig}
      onSimConfigChange={onSimConfigChange}
      simResult={simResult}
      simRunning={simRunning}
      onRunSimulation={onRunSimulation}
      onNavigate={onNavigate}
    />
  );
}

function DeterministicSimulatorView({
  simConfig,
  onSimConfigChange,
  simResult,
  simRunning,
  onRunSimulation,
  onNavigate,
}: {
  simConfig: SimulationConfig;
  onSimConfigChange: (next: SimulationConfig) => void;
  simResult: ComparisonSimulationResult | null;
  simRunning: boolean;
  onRunSimulation: (cfg?: SimulationConfig) => void;
  onNavigate: (section: NavSection) => void;
}) {
  const maxTick = simResult ? simResult.trace.config.durationTicks : simConfig.durationTicks;
  const [playheadTick, setPlayheadTick] = useState<number>(maxTick);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [eventFilter, setEventFilter] = useState<'ALL' | 'WINDOWWISE' | 'FIFO'>('ALL');

  useEffect(() => {
    if (simResult) {
      setPlayheadTick(simResult.trace.config.durationTicks);
      setIsPlaying(false);
    }
  }, [simResult]);

  useEffect(() => {
    if (!isPlaying || !simResult) return;
    const timer = setInterval(() => {
      setPlayheadTick((prev) => {
        if (prev >= simResult.trace.config.durationTicks) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 120);
    return () => clearInterval(timer);
  }, [isPlaying, simResult]);

  const activeWindowAtTick = useMemo(() => {
    if (!simResult) return null;
    return (
      simResult.trace.windows.find(
        (w) => playheadTick >= w.startTick && playheadTick <= w.endTick
      ) ?? null
    );
  }, [simResult, playheadTick]);

  const visibleEvents = useMemo(() => {
    if (!simResult) return [];
    const merged = [
      ...simResult.windowwise.events,
      ...simResult.fifo.events,
    ]
      .filter((ev) => ev.tick <= playheadTick)
      .filter((ev) => (eventFilter === 'ALL' ? true : ev.scheduler === eventFilter))
      .sort((a, b) => b.tick - a.tick);
    return merged.slice(0, 80);
  }, [simResult, playheadTick, eventFilter]);

  const wwSelectionsAtOrBefore = useMemo(() => {
    if (!simResult) return [];
    return simResult.windowwise.events
      .filter((e) => e.type === 'LAYER_SELECTED' && e.tick <= playheadTick)
      .slice(-6)
      .reverse();
  }, [simResult, playheadTick]);

  const floodChartData = useMemo(() => {
    if (!simResult || simResult.trace.floodReadings.length === 0) return [];
    const byTick = new Map<
      number,
      {
        tick: number;
        northLevel?: number;
        northMean?: number;
        southLevel?: number;
        faultSpike?: boolean;
      }
    >();
    for (const r of simResult.trace.floodReadings) {
      if (r.tick > playheadTick) continue;
      const entry = byTick.get(r.tick) ?? { tick: r.tick };
      if (r.sensorId === 'FLOOD-NORTH-01') {
        entry.northLevel = r.waterLevelMeters;
        entry.northMean = r.rollingMean;
        if (r.sensorFaultSuspected) entry.faultSpike = true;
      } else {
        entry.southLevel = r.waterLevelMeters;
      }
      byTick.set(r.tick, entry);
    }
    return Array.from(byTick.values()).sort((a, b) => a.tick - b.tick);
  }, [simResult, playheadTick]);

  const handleScenarioChange = (scenario: ScenarioId) => {
    const next = { ...simConfig, scenario };
    onSimConfigChange(next);
    onRunSimulation(next);
  };

  const handleReplay = () => {
    setPlayheadTick(0);
    setIsPlaying(true);
  };

  const handleStep = () => {
    setIsPlaying(false);
    setPlayheadTick((prev) => Math.min(maxTick, prev + 2));
  };

  const handleResetPlayback = () => {
    setIsPlaying(false);
    setPlayheadTick(0);
  };

  const fifoDeliveredSoFar = simResult
    ? simResult.fifo.layers.filter(
        (l) => l.receiverAcceptedAt !== undefined && l.receiverAcceptedAt <= playheadTick
      ).length
    : 0;
  const wwDeliveredSoFar = simResult
    ? simResult.windowwise.layers.filter(
        (l) => l.receiverAcceptedAt !== undefined && l.receiverAcceptedAt <= playheadTick
      ).length
    : 0;

  return (
    <div className="space-y-6">
      {/* Configuration & Trace Control Panel */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <div className="text-xs text-slate-500">
              Mode A · Deterministic Discrete-Time Engine · Simulated Data Only
            </div>
            <h1 className="text-xl font-bold text-slate-900 mt-0.5">
              Communication Simulator (FIFO vs WINDOWWISE)
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex p-1 bg-slate-100 rounded-lg" role="group" aria-label="Simulation Scenario">
              <button
                type="button"
                onClick={() => handleScenarioChange('FLOOD_MONITORING')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  simConfig.scenario === 'FLOOD_MONITORING'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Flood Monitoring
              </button>
              <button
                type="button"
                onClick={() => handleScenarioChange('HUMAN_SOS')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  simConfig.scenario === 'HUMAN_SOS'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Human SOS
              </button>
            </div>

            <button
              type="button"
              onClick={() => onRunSimulation(simConfig)}
              disabled={simRunning}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${simRunning ? 'animate-spin' : ''}`} />
              <span>{simRunning ? 'Running...' : 'Run Comparison'}</span>
            </button>
          </div>
        </div>

        {/* Configurable Parameters */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-5">
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Random Seed</span>
            <input
              type="number"
              value={simConfig.seed}
              onChange={(e) =>
                onSimConfigChange({ ...simConfig, seed: Number(e.target.value) || 1 })
              }
              className="mt-1 w-full px-3 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Duration (ticks)</span>
            <input
              type="number"
              min={40}
              max={300}
              value={simConfig.durationTicks}
              onChange={(e) =>
                onSimConfigChange({
                  ...simConfig,
                  durationTicks: Math.max(40, Math.min(300, Number(e.target.value) || 120)),
                })
              }
              className="mt-1 w-full px-3 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Bandwidth (B/tick)</span>
            <input
              type="number"
              min={140}
              max={800}
              step={20}
              value={simConfig.bandwidthBytesPerTick}
              onChange={(e) =>
                onSimConfigChange({
                  ...simConfig,
                  bandwidthBytesPerTick: Math.max(140, Math.min(800, Number(e.target.value) || 240)),
                })
              }
              className="mt-1 w-full px-3 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Window Span (ticks)</span>
            <select
              value={`${simConfig.windowDurationMin}-${simConfig.windowDurationMax}`}
              onChange={(e) => {
                const [minD, maxD] = e.target.value.split('-').map(Number);
                onSimConfigChange({
                  ...simConfig,
                  windowDurationMin: minD,
                  windowDurationMax: maxD,
                });
              }}
              className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
            >
              <option value="1-2">Ultra-short (1–2t)</option>
              <option value="2-4">Short (2–4t)</option>
              <option value="3-6">Moderate (3–6t)</option>
            </select>
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">
              Packet Loss ({Math.round(simConfig.packetLossRate * 100)}%)
            </span>
            <input
              type="range"
              min={0}
              max={50}
              value={Math.round(simConfig.packetLossRate * 100)}
              onChange={(e) =>
                onSimConfigChange({
                  ...simConfig,
                  packetLossRate: Number(e.target.value) / 100,
                })
              }
              className="mt-2.5 w-full accent-sky-700"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">
              ACK Loss ({Math.round(simConfig.ackLossRate * 100)}%)
            </span>
            <input
              type="range"
              min={0}
              max={50}
              value={Math.round(simConfig.ackLossRate * 100)}
              onChange={(e) =>
                onSimConfigChange({
                  ...simConfig,
                  ackLossRate: Number(e.target.value) / 100,
                })
              }
              className="mt-2.5 w-full accent-teal-700"
            />
          </label>
        </div>

        {/* Deterministic Trace Playback Bar */}
        {simResult && (
          <div className="mt-5 pt-5 border-t border-slate-200 flex flex-col lg:flex-row lg:items-center gap-4">
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (playheadTick >= maxTick) setPlayheadTick(0);
                  setIsPlaying((p) => !p);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isPlaying ? 'Pause' : 'Play'}</span>
              </button>
              <button
                type="button"
                onClick={handleStep}
                aria-label="Step forward 2 ticks"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
              >
                <SkipForward className="w-3.5 h-3.5" />
                <span>Step</span>
              </button>
              <button
                type="button"
                onClick={handleReplay}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Replay</span>
              </button>
              <button
                type="button"
                onClick={handleResetPlayback}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors"
              >
                Reset
              </button>
            </div>

            <div className="flex-1 flex items-center gap-3 min-w-0">
              <input
                type="range"
                aria-label="Simulation tick playhead"
                min={0}
                max={maxTick}
                value={playheadTick}
                onChange={(e) => {
                  setIsPlaying(false);
                  setPlayheadTick(Number(e.target.value));
                }}
                className="flex-1 accent-sky-700"
              />
              <span className="text-xs font-mono tabular-nums text-slate-700 shrink-0">
                t={playheadTick}/{maxTick}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs font-mono shrink-0">
              <span className={activeWindowAtTick ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                {activeWindowAtTick
                  ? `WINDOW #${activeWindowAtTick.windowId} OPEN (${activeWindowAtTick.capacityBytes}B)`
                  : 'BLACKOUT (WINDOW CLOSED)'}
              </span>
              <span className="text-slate-300" aria-hidden="true">|</span>
              <span className="text-slate-600">FIFO Rx: {fifoDeliveredSoFar}</span>
              <span className="text-sky-700 font-semibold">WW Rx: {wwDeliveredSoFar}</span>
            </div>
          </div>
        )}
      </section>

      {/* Flood Monitoring Transparent Statistical Anomaly Chart (Scenario A) */}
      {simResult && simConfig.scenario === 'FLOOD_MONITORING' && floodChartData.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Simulated Flood Sensor Telemetry &amp; Statistical Threshold Rules
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Transparent rolling mean, rolling standard deviation, rate-of-rise, 4.20m hard-danger override, and isolated sensor-fault spike filter (no AI claims).
              </p>
            </div>
            <div className="text-xs font-mono text-slate-500">
              Hard Danger: 4.20m · Sensors: 2 (Simulated)
            </div>
          </div>

          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={floodChartData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis
                  dataKey="tick"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickFormatter={(v) => `t=${v}`}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  domain={[0, 10]}
                  tickFormatter={(v) => `${v}m`}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: '8px',
                    border: '1px solid #E2E8F0',
                    fontSize: '12px',
                  }}
                />
                <ReferenceLine
                  y={4.2}
                  stroke="#B91C1C"
                  strokeDasharray="4 4"
                  label={{ value: 'Hard Danger 4.2m', fill: '#B91C1C', fontSize: 11, position: 'insideTopRight' }}
                />
                <Line
                  type="monotone"
                  dataKey="northLevel"
                  name="North Weir (m)"
                  stroke="#0284C7"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
                <Line
                  type="monotone"
                  dataKey="northMean"
                  name="North Rolling Mean (m)"
                  stroke="#0F172A"
                  strokeDasharray="4 3"
                  strokeWidth={1.5}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="southLevel"
                  name="South Culvert (m)"
                  stroke="#0D9488"
                  strokeWidth={2}
                  dot={{ r: 2.5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Highlight filtered sensor fault vs valid hard danger readings */}
          <div className="mt-4 pt-4 border-t border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-3 font-medium">Tick</th>
                  <th className="py-2 pr-3 font-medium">Sensor</th>
                  <th className="py-2 pr-3 font-medium text-right">Level</th>
                  <th className="py-2 pr-3 font-medium text-right">Mean ± σ</th>
                  <th className="py-2 pr-3 font-medium text-right">Rise</th>
                  <th className="py-2 pr-3 font-medium">Classification</th>
                  <th className="py-2 font-medium">Rule Explanation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(() => {
                  const active = simResult.trace.floodReadings.filter(
                    (r) =>
                      r.tick <= playheadTick &&
                      (r.sensorFaultSuspected || r.alertLevel !== 'NORMAL')
                  );
                  const faults = active.filter((r) => r.sensorFaultSuspected);
                  const alerts = active.filter((r) => !r.sensorFaultSuspected).slice(-5);
                  return [...faults, ...alerts];
                })().map((r, idx) => (
                    <tr key={`${r.sensorId}-${r.tick}-${idx}`}>
                      <td className="py-2 pr-3 font-mono tabular-nums text-slate-600">t={r.tick}</td>
                      <td className="py-2 pr-3 font-mono text-slate-900">{r.sensorId}</td>
                      <td className="py-2 pr-3 font-mono tabular-nums text-right text-slate-900">
                        {r.waterLevelMeters.toFixed(2)}m
                      </td>
                      <td className="py-2 pr-3 font-mono tabular-nums text-right text-slate-600">
                        {r.rollingMean.toFixed(2)} ± {r.rollingStdDev.toFixed(2)}
                      </td>
                      <td className="py-2 pr-3 font-mono tabular-nums text-right text-slate-600">
                        {r.rateOfRiseMPerHr.toFixed(2)} m/h
                      </td>
                      <td className="py-2 pr-3 font-mono font-semibold">
                        <span
                          className={
                            r.sensorFaultSuspected
                              ? 'text-amber-700'
                              : r.alertLevel === 'CRITICAL'
                                ? 'text-red-700'
                                : r.alertLevel === 'WARNING'
                                  ? 'text-amber-700'
                                  : 'text-sky-700'
                          }
                        >
                          {r.sensorFaultSuspected ? 'FAULT_SPIKE_FILTERED' : r.alertLevel}
                        </span>
                      </td>
                      <td className="py-2 text-slate-600">{r.explanation}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Scheduler Decision-Making + Real-Time Event Timeline */}
      {simResult && (
        <section className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          {/* Scheduler Priority Reasoning */}
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                WINDOWWISE Scheduler Decision Trace
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Formula: <span className="font-mono text-slate-700">0.25U + 0.25S + 0.20I + 0.15F + 0.15D + Aging + SizeFit</span> (+100 tier for Emergency Override). Only complete layers that fit remaining window bytes are selected.
              </p>

              <div className="mt-4 divide-y divide-slate-100 text-xs">
                {wwSelectionsAtOrBefore.length === 0 ? (
                  <div className="py-6 text-slate-500">
                    Advance playhead to the first connection window to observe layer selection decisions.
                  </div>
                ) : (
                  wwSelectionsAtOrBefore.map((ev) => (
                    <div key={ev.id} className="py-2.5">
                      <div className="flex items-center justify-between gap-2 font-mono">
                        <span className="font-semibold text-slate-900">
                          t={ev.tick} · {ev.incidentId} L{ev.layerId}
                        </span>
                        {ev.priorityScore !== undefined && (
                          <span className="text-sky-700 font-semibold tabular-nums">
                            Score {ev.priorityScore.toFixed(2)}
                          </span>
                        )}
                      </div>
                      <p className="text-slate-600 mt-0.5 leading-snug">{ev.detail}</p>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="mt-5 pt-4 border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => onNavigate('inspector')}
                className="text-xs font-medium text-sky-700 hover:text-sky-900"
              >
                Inspect Queue &amp; CBOR Hex
              </button>
              <button
                type="button"
                onClick={() => onNavigate('comparison')}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
              >
                Open 7-Metric Comparison
              </button>
            </div>
          </div>

          {/* Shared Event Timeline */}
          <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Simulation Event Timeline
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Identical trace (Seed {simResult.trace.config.seed}, {simResult.trace.windows.length} windows, {simResult.trace.initialLayers.length} layers)
                </p>
              </div>
              <div className="inline-flex p-1 bg-slate-100 rounded-lg" role="group" aria-label="Filter timeline scheduler">
                {(['ALL', 'WINDOWWISE', 'FIFO'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setEventFilter(f)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                      eventFilter === f
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {f === 'ALL' ? 'Both' : f}
                  </button>
                ))}
              </div>
            </div>

            <div className="max-h-96 overflow-y-auto ww-scroll divide-y divide-slate-100 text-xs">
              {visibleEvents.map((ev) => (
                <div key={ev.id} className="py-2.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-slate-500">
                      <span className="font-semibold text-slate-900 tabular-nums">t={ev.tick}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          ev.scheduler === 'WINDOWWISE'
                            ? 'text-sky-700 font-semibold'
                            : 'text-slate-700 font-semibold'
                        }
                      >
                        {ev.scheduler}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          ev.type === 'ACK_VERIFIED' || ev.type === 'PACKET_DELIVERED'
                            ? 'text-emerald-700 font-medium'
                            : ev.type === 'PACKET_LOST' ||
                                ev.type === 'ACK_LOST' ||
                                ev.type === 'WINDOW_DROP'
                              ? 'text-amber-700 font-medium'
                              : ev.type === 'LAYER_EXPIRED' || ev.type === 'RETRY_EXHAUSTED'
                                ? 'text-red-700 font-medium'
                                : 'text-slate-700'
                        }
                      >
                        {ev.type}
                      </span>
                    </div>
                    <p className="text-slate-700 mt-0.5 leading-snug">{ev.detail}</p>
                  </div>
                  {ev.bytes !== undefined && (
                    <span className="font-mono tabular-nums text-slate-400 shrink-0">
                      {ev.bytes}B
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Live Device Mode — Sender Workspace (Section 12 Sender Interface)
 */
function LiveSenderWorkspace({
  liveState,
  liveClient,
  onNavigate,
  onOpenSetupGuide,
}: {
  liveState: LiveSessionState;
  liveClient: LiveDeviceClient;
  onNavigate: (section: NavSection) => void;
  onOpenSetupGuide: () => void;
}) {
  const [wsInput, setWsInput] = useState(liveState.wsUrl);
  const [deviceIdInput, setDeviceIdInput] = useState(liveState.deviceId);

  // Composer fields
  const [category, setCategory] = useState<MessageCategory>('MEDICAL');
  const [severity, setSeverity] = useState<SeverityLevel>('CRITICAL');
  const [summary, setSummary] = useState(
    'Medical emergency: climber injured near Sector 4 ridge, urgent extraction requested.'
  );
  const [lat, setLat] = useState('34.1981');
  const [lon, setLon] = useState('-118.1095');
  const [vitalsOrMetric, setVitalsOrMetric] = useState('132 bpm');
  const [additionalContext, setAdditionalContext] = useState(
    'Battery 34%, handheld beacon signal intermittent.'
  );
  const [deadlineSec, setDeadlineSec] = useState(120);
  const [emergencyOverride, setEmergencyOverride] = useState(true);

  useEffect(() => {
    setWsInput(liveState.wsUrl);
  }, [liveState.wsUrl]);

  const applyPreset = (preset: 'FLOOD' | 'SOS' | 'CUSTOM') => {
    if (preset === 'FLOOD') {
      setCategory('DANGER');
      setSeverity('CRITICAL');
      setEmergencyOverride(true);
      setDeadlineSec(90);
      setSummary('Flood sensor breached 4.25m hard-danger threshold (+1.1m/hr surge).');
      setLat('37.8199');
      setLon('-122.2651');
      setVitalsOrMetric('4.25m water level');
      setAdditionalContext('North Weir gauge operational; solar battery 62%, LTE intermittent.');
    } else if (preset === 'SOS') {
      setCategory('TRAPPED');
      setSeverity('CRITICAL');
      setEmergencyOverride(true);
      setDeadlineSec(90);
      setSummary('Two people trapped behind landslide; shelter stable, air flow clear.');
      setLat('34.1842');
      setLon('-118.1228');
      setVitalsOrMetric('118 bpm / 2 people');
      setAdditionalContext('Battery 28%; using WINDOWWISE short-window transmission.');
    } else {
      setCategory('SYSTEM_STATUS');
      setSeverity('LOW');
      setEmergencyOverride(false);
      setDeadlineSec(240);
      setSummary('Routine field diagnostic check-in and cache telemetry.');
      setLat('37.7749');
      setLon('-122.4194');
      setVitalsOrMetric('Battery 91%');
      setAdditionalContext('Non-critical diagnostic message for FIFO vs WINDOWWISE queue demo.');
    }
  };

  const handleEnqueue = async (e: React.FormEvent) => {
    e.preventDefault();
    const urgencyMap: Record<SeverityLevel, number> = {
      LOW: 0.2,
      MEDIUM: 0.5,
      HIGH: 0.8,
      CRITICAL: 0.98,
    };
    const numericWater = parseFloat(vitalsOrMetric);
    await liveClient.enqueueLiveMessage({
      category,
      severity,
      urgency: urgencyMap[severity],
      deadlineSec,
      emergencyOverride,
      layer2Data: {
        summary: summary.trim() || 'Live test alert',
        coordinates: {
          lat: Number(lat) || 0,
          lon: Number(lon) || 0,
          label: 'Device-reported coordinates',
        },
        waterLevelMeters: category === 'DANGER' || category === 'SENSOR_ALERT' ? (Number.isFinite(numericWater) ? numericWater : 4.25) : undefined,
        heartRateBpm: category === 'MEDICAL' || category === 'TRAPPED' ? (parseInt(vitalsOrMetric, 10) || 120) : undefined,
        immediateHazard: vitalsOrMetric,
      },
      layer3Data: {
        batteryPercent: 64,
        signalDbm: -109,
        deviceDiagnostics: `Role=SENDER · Scheduler=${liveState.scheduler}`,
        timestampIso: new Date().toISOString(),
        additionalContext: additionalContext.trim() || 'Additional live telemetry layer.',
      },
    });
  };

  const qrPayload = liveState.pairingCode
    ? JSON.stringify({ wsUrl: liveState.wsUrl, code: liveState.pairingCode })
    : '';

  const isConnected = liveState.connectionStatus === 'CONNECTED';

  return (
    <div className="space-y-6">
      {/* Live Connection & Role Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <div className="flex items-center gap-2 text-xs text-teal-700 font-medium">
              <span>Mode B · Live Device Communication (Real WebSocket Relay)</span>
            </div>
            <h1 className="text-xl font-bold text-slate-900 mt-0.5">
              Live Sender Console
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex p-1 bg-slate-100 rounded-lg" role="group" aria-label="Device Role">
              <button
                type="button"
                onClick={() => liveClient.setRole('SENDER')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  liveState.role === 'SENDER'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sender
              </button>
              <button
                type="button"
                onClick={() => {
                  liveClient.setRole('RECEIVER');
                  onNavigate('receiver');
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  liveState.role === 'RECEIVER'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Switch to Receiver
              </button>
            </div>
            <button
              type="button"
              onClick={onOpenSetupGuide}
              className="px-3 py-1.5 text-xs font-medium text-sky-700 bg-sky-50 hover:bg-sky-100 rounded-lg transition-colors whitespace-nowrap"
            >
              Same Wi-Fi / WSS Help
            </button>
          </div>
        </div>

        {/* WebSocket URL & Connection Controls */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-5 items-end">
          <label className="lg:col-span-6 block">
            <span className="text-xs font-medium text-slate-600">
              WebSocket Relay URL (ws://&lt;LAN-IP&gt;:3000/ws or hosted wss://...)
            </span>
            <input
              type="text"
              value={wsInput}
              onChange={(e) => setWsInput(e.target.value)}
              placeholder="ws://192.168.1.10:3000/ws"
              className="mt-1 w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
            />
          </label>

          <label className="lg:col-span-3 block">
            <span className="text-xs font-medium text-slate-600">Sender Device ID</span>
            <input
              type="text"
              value={deviceIdInput}
              onChange={(e) => setDeviceIdInput(e.target.value)}
              onBlur={() => liveClient.setDeviceId(deviceIdInput)}
              className="mt-1 w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
            />
          </label>

          <div className="lg:col-span-3 flex gap-2">
            {isConnected ? (
              <button
                type="button"
                onClick={() => liveClient.disconnect()}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-colors whitespace-nowrap"
              >
                <WifiOff className="w-4 h-4" />
                <span>Disconnect</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  liveClient.setDeviceId(deviceIdInput);
                  liveClient.setRole('SENDER');
                  liveClient.connect(wsInput);
                }}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition-colors whitespace-nowrap"
              >
                <Wifi className="w-4 h-4" />
                <span>Connect Relay</span>
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <div>
            Transport Status:{' '}
            <strong
              className={`font-mono ${
                isConnected
                  ? 'text-emerald-700'
                  : liveState.connectionStatus === 'ERROR'
                    ? 'text-red-700'
                    : 'text-amber-700'
              }`}
            >
              {liveState.connectionStatus}
            </strong>
            {liveState.reconnectAttempt > 0 && ` (backoff retry #${liveState.reconnectAttempt})`}
            {' · '}Active relay peers: <span className="font-mono text-slate-800">{liveState.connectedDevicesOnServer}</span>
          </div>
          {liveState.lastError && (
            <div className="text-red-700 font-medium flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{liveState.lastError}</span>
            </div>
          )}
        </div>
      </section>

      {/* Step 1: ECDH P-256 + HKDF Pairing & Out-of-Band Fingerprint Verification */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                1. Device Pairing &amp; ECDH Key Agreement
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Private keys stay in browser memory. Confirm safety fingerprint out-of-band before sending.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void liveClient.createPairingSession()}
              disabled={!isConnected}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{liveState.pairingCode ? 'New Session' : 'Create Pairing'}</span>
            </button>
          </div>

          {liveState.pairingCode ? (
            <div className="pt-3 border-t border-slate-200 flex flex-col sm:flex-row gap-5 items-start">
              <QrCodeView value={qrPayload} size={132} label={`Pairing code ${liveState.pairingCode}`} />
              <div className="flex-1 space-y-2.5 text-sm">
                <div>
                  <div className="text-xs text-slate-500">Pairing Code (share with Receiver)</div>
                  <div className="text-2xl font-bold font-mono tracking-widest text-slate-900 mt-0.5">
                    {liveState.pairingCode}
                  </div>
                </div>
                <div className="text-xs text-slate-600">
                  Paired Receiver:{' '}
                  <span className="font-mono font-semibold text-slate-900">
                    {liveState.peerDeviceId ?? 'Waiting for receiver to join...'}
                  </span>
                </div>

                {liveState.fingerprint && (
                  <div className="pt-2 border-t border-slate-200 space-y-2">
                    <div className="text-xs text-slate-500">
                      Safety Verification Fingerprint (compare verbally/visually with Receiver)
                    </div>
                    <div className="font-mono text-base font-bold text-sky-800 tracking-wider">
                      {liveState.fingerprint}
                    </div>
                    <div className="text-xs font-mono text-slate-500">
                      Digest: {liveState.fingerprintHex} · Local: {liveState.localConfirmed ? 'Confirmed' : 'Pending'} · Peer: {liveState.peerConfirmed ? 'Confirmed' : 'Pending'}
                    </div>
                    {!liveState.fullyPaired ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => liveClient.confirmFingerprintMatch()}
                          disabled={liveState.localConfirmed}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-lg transition-colors"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>{liveState.localConfirmed ? 'Waiting for Receiver...' : 'Confirm Fingerprint Match'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => liveClient.rejectFingerprintMismatch()}
                          className="px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors"
                        >
                          Abort Mismatch
                        </button>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Fingerprint Verified — AES-GCM &amp; HMAC Session Active</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-slate-500 border-t border-slate-100">
              Connect to the relay server and click <strong>Create Pairing</strong> to generate a pairing code and QR code for Laptop 2.
            </div>
          )}
        </div>

        {/* Step 2: Application-Level Short-Window Scheduler */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                2. Application-Level Short-Window Controller
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Gates when WINDOWWISE sends layers over WebSocket (distinct from physical radio or transport disconnects).
              </p>
            </div>
            <div className="inline-flex p-1 bg-slate-100 rounded-lg" role="group" aria-label="Live Scheduler Algorithm">
              <button
                type="button"
                onClick={() => liveClient.setScheduler('WINDOWWISE')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  liveState.scheduler === 'WINDOWWISE'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                WINDOWWISE
              </button>
              <button
                type="button"
                onClick={() => liveClient.setScheduler('FIFO')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  liveState.scheduler === 'FIFO'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                FIFO
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-200">
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Duration (sec)</span>
              <input
                type="number"
                min={2}
                max={120}
                value={liveState.windowState.durationSec}
                onChange={(e) =>
                  liveClient.updateWindowConfig({
                    durationSec: Math.max(2, Number(e.target.value) || 10),
                  })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Capacity (Bytes)</span>
              <input
                type="number"
                min={160}
                max={8000}
                step={50}
                value={liveState.windowState.capacityBytes}
                onChange={(e) =>
                  liveClient.updateWindowConfig({
                    capacityBytes: Math.max(160, Number(e.target.value) || 600),
                  })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Rate (B/sec)</span>
              <input
                type="number"
                min={150}
                max={4000}
                step={50}
                value={liveState.windowState.bandwidthBytesPerSec}
                onChange={(e) =>
                  liveClient.updateWindowConfig({
                    bandwidthBytesPerSec: Math.max(150, Number(e.target.value) || 320),
                  })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="text-xs font-mono">
              <span
                className={
                  liveState.windowState.isOpen
                    ? 'text-emerald-700 font-semibold'
                    : 'text-slate-600 font-semibold'
                }
              >
                WINDOW {liveState.windowState.isOpen ? 'OPEN' : 'CLOSED'}
              </span>
              {' · '}
              <span className="text-slate-700 tabular-nums">
                Remaining: {liveState.windowState.remainingBytes}B / {liveState.windowState.capacityBytes}B
              </span>
            </div>

            <div className="flex gap-2">
              {liveState.windowState.isOpen ? (
                <>
                  <button
                    type="button"
                    onClick={() => liveClient.flushWindowStep()}
                    className="px-3 py-1.5 text-xs font-medium text-sky-700 bg-sky-50 hover:bg-sky-100 rounded-lg transition-colors"
                  >
                    Send Step Now
                  </button>
                  <button
                    type="button"
                    onClick={() => liveClient.closeTransmissionWindow()}
                    className="px-3.5 py-1.5 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors"
                  >
                    Close Window
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => liveClient.openTransmissionWindow()}
                  disabled={!liveState.fullyPaired}
                  className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap"
                >
                  Open Transmission Window
                </button>
              )}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 grid grid-cols-3 gap-2 text-xs">
            <div>
              <div className="text-slate-500">Server Receipts</div>
              <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {liveState.stats.serverReceipts}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Verified ACKs</div>
              <div className="font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                {liveState.stats.authenticatedAcks}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Retries Sent</div>
              <div className="font-mono text-sm font-semibold text-amber-700 tabular-nums">
                {liveState.stats.retriesSent}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Step 3: Compose & Encrypt 3-Layer Live Message */}
      <section className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <form
          onSubmit={handleEnqueue}
          className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                3. Create &amp; Encrypt Three-Layer Message
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Generates independent CBOR + AES-GCM layers (L1 Identity, L2 Essential, L3 Context).
              </p>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => applyPreset('FLOOD')}
                className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
              >
                Flood Alert
              </button>
              <button
                type="button"
                onClick={() => applyPreset('SOS')}
                className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
              >
                Human SOS
              </button>
              <button
                type="button"
                onClick={() => applyPreset('CUSTOM')}
                className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
              >
                Routine Status
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Category</span>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as MessageCategory)}
                className="mt-1 w-full px-2.5 py-1.5 text-sm bg-white border border-slate-200 rounded-lg"
              >
                <option value="MEDICAL">MEDICAL</option>
                <option value="TRAPPED">TRAPPED</option>
                <option value="DANGER">DANGER</option>
                <option value="LOST">LOST</option>
                <option value="SENSOR_ALERT">SENSOR_ALERT</option>
                <option value="SYSTEM_STATUS">SYSTEM_STATUS</option>
              </select>
            </label>

            <label className="block">
              <span className="text-xs font-medium text-slate-600">Severity</span>
              <select
                value={severity}
                onChange={(e) => setSeverity(e.target.value as SeverityLevel)}
                className="mt-1 w-full px-2.5 py-1.5 text-sm bg-white border border-slate-200 rounded-lg"
              >
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
            </label>

            <label className="block">
              <span className="text-xs font-medium text-slate-600">Deadline (sec)</span>
              <input
                type="number"
                min={15}
                max={600}
                value={deadlineSec}
                onChange={(e) => setDeadlineSec(Math.max(15, Number(e.target.value) || 90))}
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-lg"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Layer 2 · Essential Emergency / Alert Details</span>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Latitude</span>
              <input
                type="text"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Longitude</span>
              <input
                type="text"
                value={lon}
                onChange={(e) => setLon(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono border border-slate-200 rounded-lg"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Key Sensor / Vitals</span>
              <input
                type="text"
                value={vitalsOrMetric}
                onChange={(e) => setVitalsOrMetric(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 text-sm border border-slate-200 rounded-lg"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-600">Layer 3 · Additional Diagnostics &amp; Context</span>
            <input
              type="text"
              value={additionalContext}
              onChange={(e) => setAdditionalContext(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={emergencyOverride}
                onChange={(e) => setEmergencyOverride(e.target.checked)}
                className="rounded border-slate-300 text-sky-700 focus:ring-sky-600"
              />
              <span>Enable Emergency Override on Layer 1/2</span>
            </label>

            <button
              type="submit"
              disabled={!liveState.fullyPaired}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Encrypt &amp; Enqueue 3 Layers</span>
            </button>
          </div>
        </form>

        {/* Live Activity & Delivery State Feed */}
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">Live Sender Log</h2>
            <button
              type="button"
              onClick={() => onNavigate('inspector')}
              className="text-xs font-medium text-sky-700 hover:text-sky-900"
            >
              Inspect Queue ({liveState.senderQueue.length})
            </button>
          </div>

          <div className="flex-1 max-h-80 overflow-y-auto ww-scroll divide-y divide-slate-100 text-xs mt-2">
            {liveState.activityLog.length === 0 ? (
              <div className="py-10 text-center text-slate-500">
                Connect to the relay server to begin logging live transport, pairing, and ACK verification events.
              </div>
            ) : (
              liveState.activityLog.slice(0, 30).map((entry) => (
                <div key={entry.id} className="py-2">
                  <div className="flex items-center gap-2 font-mono text-slate-500">
                    <span>{new Date(entry.timestamp).toLocaleTimeString()}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        entry.level === 'SUCCESS'
                          ? 'text-emerald-700 font-semibold'
                          : entry.level === 'ERROR'
                            ? 'text-red-700 font-semibold'
                            : entry.level === 'WARN'
                              ? 'text-amber-700 font-semibold'
                              : 'text-sky-700 font-semibold'
                      }
                    >
                      {entry.source}
                    </span>
                  </div>
                  <p className="text-slate-700 mt-0.5 leading-snug">{entry.message}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
