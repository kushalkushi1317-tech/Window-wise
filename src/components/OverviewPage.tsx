import { ArrowRight, Lock, Radio, ShieldCheck, Sliders, Wifi } from 'lucide-react';
import type { OperatingMode } from '../protocol/types.ts';
import type { ComparisonSimulationResult } from '../simulator/engine.ts';
import type { LiveSessionState } from '../live/client.ts';
import type { NavSection } from './Layout.tsx';

interface OverviewPageProps {
  mode: OperatingMode;
  onModeChange: (mode: OperatingMode) => void;
  onNavigate: (section: NavSection) => void;
  simResult: ComparisonSimulationResult | null;
  liveState: LiveSessionState;
  onOpenSetupGuide: () => void;
  onSwitchToLiveRole: (role: 'SENDER' | 'RECEIVER') => void;
}

export function OverviewPage({
  mode,
  onModeChange,
  onNavigate,
  simResult,
  liveState,
  onOpenSetupGuide,
  onSwitchToLiveRole,
}: OverviewPageProps) {
  const isSim = mode === 'SIMULATION';

  // Compute real current KPIs strictly from the active operating mode (never mixed!)
  const activeDevices = isSim
    ? simResult?.trace.deviceIds.length ?? 0
    : liveState.connectionStatus === 'CONNECTED'
      ? liveState.connectedDevicesOnServer
      : 0;

  const pendingLayers = isSim
    ? simResult?.windowwise.layers.filter(
        (l) => l.state === 'QUEUED' || l.state === 'RETRY_PENDING' || l.state === 'ACK_PENDING'
      ).length ?? 0
    : liveState.senderQueue.filter(
        (l) => l.state === 'QUEUED' || l.state === 'RETRY_PENDING' || l.state === 'ACK_PENDING'
      ).length;

  const criticalAlerts = isSim
    ? simResult?.windowwise.layers.filter((l) => l.isCritical && l.layerId === 1).length ?? 0
    : liveState.senderQueue.filter((l) => l.isCritical && l.layerId === 1).length +
      liveState.receiverIncidents.filter((i) => i.severity === 'CRITICAL').length;

  const connectionLabel = isSim
    ? simResult
      ? `Simulated (${simResult.trace.windows.length} windows)`
      : 'Ready to run'
    : liveState.connectionStatus;

  const windowStatusLabel = isSim
    ? simResult
      ? `${simResult.trace.config.windowDurationMin}–${simResult.trace.config.windowDurationMax} ticks`
      : 'Not generated'
    : liveState.windowState.isOpen
      ? 'OPEN (App-level)'
      : 'CLOSED (App-level)';

  const availableCapacityLabel = isSim
    ? simResult
      ? `${simResult.trace.config.bandwidthBytesPerTick} B/tick`
      : '—'
    : `${liveState.windowState.remainingBytes} / ${liveState.windowState.capacityBytes} B`;

  const recentSimEvents = simResult ? simResult.windowwise.events.slice(-8).reverse() : [];
  const recentLiveEvents = liveState.activityLog.slice(0, 8);

  return (
    <div className="space-y-6">
      {/* Header & Mode Selector */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-6">
          <div className="max-w-2xl">
            <div className="text-xs font-medium text-sky-700 mb-1.5">
              Fresh Priority Transmission Protocol · CBOR + AES-GCM + ECDH P-256
            </div>
            <h1 className="text-2xl lg:text-3xl font-bold tracking-tight text-slate-900">
              WINDOWWISE
            </h1>
            <p className="text-base text-slate-600 mt-1.5 leading-relaxed">
              Intelligent Communication When Connectivity Is Limited. When a device reaches the network for only a few unpredictable seconds, WINDOWWISE transmits the highest-value complete encrypted layer first instead of letting routine backlog block emergencies.
            </p>
          </div>

          <div className="shrink-0 flex flex-col gap-2 min-w-[260px]">
            <div className="text-xs font-medium text-slate-500">Select Operating Mode</div>
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => onModeChange('SIMULATION')}
                className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  isSim
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Simulation Mode
              </button>
              <button
                type="button"
                onClick={() => onModeChange('LIVE')}
                className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  !isSim
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Live Device Mode
              </button>
            </div>
            <p className="text-xs text-slate-500">
              {isSim
                ? 'Active: Deterministic seeded simulation (FIFO vs WINDOWWISE).'
                : 'Active: Real WebSocket relay for two physical laptops.'}
            </p>
          </div>
        </div>

        {/* 6-Metric Operational Strip (Single Elevation Hairline Grid) */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 mt-6 pt-6 border-t border-slate-200">
          <div>
            <div className="text-xs text-slate-500">Connection Status</div>
            <div className="mt-1 text-sm font-semibold text-slate-900 font-mono tabular-nums">
              {connectionLabel}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              {isSim ? 'Simulated trace' : 'Real WebSocket'}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500">Active Devices</div>
            <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
              {activeDevices}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              {isSim ? 'Simulated sensors' : 'Registered on relay'}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500">Pending Layers</div>
            <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
              {pendingLayers}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">Queued / ACK pending</div>
          </div>

          <div>
            <div className="text-xs text-slate-500">Critical Alerts</div>
            <div className="mt-1 text-xl font-bold text-red-700 font-mono tabular-nums">
              {criticalAlerts}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">Emergency incidents</div>
          </div>

          <div>
            <div className="text-xs text-slate-500">Transmission Window</div>
            <div className="mt-1 text-sm font-semibold text-slate-900 font-mono tabular-nums">
              {windowStatusLabel}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              {isSim ? 'Unpredictable bursts' : 'Scheduler gate'}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500">Available Capacity</div>
            <div className="mt-1 text-sm font-semibold text-teal-700 font-mono tabular-nums">
              {availableCapacityLabel}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">Atomic layer fit</div>
          </div>
        </div>
      </section>

      {/* Quick Access Dual-Mode Launchers */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 text-xs text-slate-500 mb-2">
              <span>Mode A · Deterministic Engineering Benchmark</span>
              <span>Simulated Data</span>
            </div>
            <h2 className="text-lg font-semibold text-slate-900">
              Deterministic Short-Window Simulator
            </h2>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
              Generate one fixed-seed network trace with unpredictable short windows, packet loss, ACK loss, and sudden connection drops. Execute FIFO and WINDOWWISE against identical cloned inputs and measure all seven performance metrics.
            </p>
            <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-2 gap-3 text-xs text-slate-600">
              <div>
                <div className="font-semibold text-slate-900">Flood Monitoring</div>
                <p className="mt-0.5">Rolling baseline, rate-of-rise, 4.2m hard danger &amp; fault spike filter.</p>
              </div>
              <div>
                <div className="font-semibold text-slate-900">Human SOS</div>
                <p className="mt-0.5">MEDICAL, TRAPPED, DANGER, LOST 3-layer emergency bursts.</p>
              </div>
            </div>
          </div>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => {
                onModeChange('SIMULATION');
                onNavigate('simulator');
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Sliders className="w-4 h-4" />
              <span>Open Simulator</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                onModeChange('SIMULATION');
                onNavigate('comparison');
              }}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              View 7-Metric Comparison
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 text-xs text-slate-500 mb-2">
              <span>Mode B · Real Two-Laptop Communication</span>
              <button
                type="button"
                onClick={onOpenSetupGuide}
                className="font-medium text-sky-700 hover:text-sky-900 transition-colors whitespace-nowrap"
              >
                Wi-Fi / WSS Guide
              </button>
            </div>
            <h2 className="text-lg font-semibold text-slate-900">
              Encrypted Two-Device Live Channel
            </h2>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
              Pair two independent laptops over Same Wi-Fi (LAN) or Different Networks (WSS). Establish ECDH P-256 + HKDF session keys, verify safety fingerprints out-of-band, transmit AES-GCM encrypted CBOR layers, and verify HMAC-SHA-256 ACKs.
            </p>
            <div className="mt-4 pt-4 border-t border-slate-100 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-teal-700" />
                Zero-knowledge relay
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-teal-700" />
                AAD metadata protection
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Wifi className="w-3.5 h-3.5 text-teal-700" />
                SQLite offline buffering
              </span>
            </div>
          </div>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => onSwitchToLiveRole('SENDER')}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <span>Launch as Sender</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onSwitchToLiveRole('RECEIVER')}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Radio className="w-4 h-4 text-teal-700" />
              <span>Launch as Receiver</span>
            </button>
          </div>
        </div>
      </section>

      {/* Protocol Architecture Summary + Recent System Activity */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Three-Layer Atomic Packet Design
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Shared identically across Simulation Mode and Live Device Mode
            </p>
          </div>
          <div className="space-y-3 text-sm divide-y divide-slate-100">
            <div className="pt-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">Layer 1 · Identity &amp; Emergency</span>
                <span className="font-mono text-xs text-sky-700">Highest Priority</span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Compact incident ID, category, severity, urgency, sequence number, and timestamp. Fits tightest windows first.
              </p>
            </div>
            <div className="pt-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">Layer 2 · Essential Action Data</span>
                <span className="font-mono text-xs text-teal-700">Actionable</span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Coordinates, water level &amp; rate of rise, heart rate, victim count, and core emergency description.
              </p>
            </div>
            <div className="pt-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">Layer 3 · Diagnostics &amp; Context</span>
                <span className="font-mono text-xs text-slate-500">Deferrable</span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Battery level, signal diagnostics, sensor trends, and supplementary notes sent only when capacity permits.
              </p>
            </div>
          </div>
        </div>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Recent System Activity</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isSim
                  ? 'Latest WINDOWWISE events from the active deterministic simulation (Simulated)'
                  : 'Real-time transport, pairing, window, and ACK log from Live Device Mode (Live)'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(isSim ? 'simulator' : 'inspector')}
              className="text-xs font-medium text-sky-700 hover:text-sky-900 whitespace-nowrap"
            >
              Inspect all
            </button>
          </div>

          {isSim ? (
            recentSimEvents.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">
                No simulation trace executed yet. Open the Simulator to run FIFO vs WINDOWWISE.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {recentSimEvents.map((ev) => (
                  <div key={ev.id} className="py-2.5 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-slate-500 font-mono">
                        <span className="text-slate-900 font-semibold">t={ev.tick}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            ev.type === 'ACK_VERIFIED' || ev.type === 'PACKET_DELIVERED'
                              ? 'text-emerald-700 font-medium'
                              : ev.type === 'PACKET_LOST' || ev.type === 'ACK_LOST' || ev.type === 'WINDOW_DROP'
                                ? 'text-amber-700 font-medium'
                                : ev.type === 'LAYER_EXPIRED' || ev.type === 'RETRY_EXHAUSTED'
                                  ? 'text-red-700 font-medium'
                                  : 'text-sky-700 font-medium'
                          }
                        >
                          {ev.type}
                        </span>
                        {ev.incidentId && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{ev.incidentId}</span>
                          </>
                        )}
                      </div>
                      <p className="text-slate-700 mt-0.5 leading-snug">{ev.detail}</p>
                    </div>
                    <span className="font-mono text-slate-400 shrink-0">SIM</span>
                  </div>
                ))}
              </div>
            )
          ) : recentLiveEvents.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No live WebSocket activity yet. Connect as Sender or Receiver to establish an encrypted channel.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {recentLiveEvents.map((entry) => (
                <div key={entry.id} className="py-2.5 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-mono text-slate-500">
                      <span>{new Date(entry.timestamp).toLocaleTimeString()}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          entry.level === 'SUCCESS'
                            ? 'text-emerald-700 font-medium'
                            : entry.level === 'ERROR'
                              ? 'text-red-700 font-medium'
                              : entry.level === 'WARN'
                                ? 'text-amber-700 font-medium'
                                : 'text-sky-700 font-medium'
                        }
                      >
                        {entry.source}
                      </span>
                    </div>
                    <p className="text-slate-700 mt-0.5 leading-snug">{entry.message}</p>
                  </div>
                  <span className="font-mono text-teal-700 shrink-0">LIVE</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
