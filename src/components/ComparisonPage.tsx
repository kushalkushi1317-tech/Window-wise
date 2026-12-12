import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { OperatingMode } from '../protocol/types.ts';
import type { ComparisonSimulationResult } from '../simulator/engine.ts';
import type { LiveSessionState } from '../live/client.ts';

interface ComparisonPageProps {
  mode: OperatingMode;
  simResult: ComparisonSimulationResult | null;
  simRunning: boolean;
  onRerunSimulation: () => void;
  liveState: LiveSessionState;
}

export function ComparisonPage({
  mode,
  simResult,
  simRunning,
  onRerunSimulation,
  liveState,
}: ComparisonPageProps) {
  const [viewTab, setViewTab] = useState<'SIMULATION' | 'LIVE'>(
    mode === 'LIVE' ? 'LIVE' : 'SIMULATION'
  );

  const fifo = simResult?.fifo.metrics;
  const ww = simResult?.windowwise.metrics;

  const rateBarData =
    fifo && ww
      ? [
          {
            metric: 'Critical Delivery (%)',
            FIFO: fifo.criticalDeliveryRatePct,
            WINDOWWISE: ww.criticalDeliveryRatePct,
          },
          {
            metric: 'Successful ACK (%)',
            FIFO: fifo.successfulAckRatePct,
            WINDOWWISE: ww.successfulAckRatePct,
          },
        ]
      : [];

  const volumeBarData =
    fifo && ww
      ? [
          {
            metric: 'Useful Value',
            FIFO: fifo.usefulInformationScore,
            WINDOWWISE: ww.usefulInformationScore,
          },
          {
            metric: 'Layers Received',
            FIFO: fifo.usefulLayersReceived,
            WINDOWWISE: ww.usefulLayersReceived,
          },
          {
            metric: 'Retry Attempts',
            FIFO: fifo.retryAttempts,
            WINDOWWISE: ww.retryAttempts,
          },
          {
            metric: 'Duplicate Rx',
            FIFO: fifo.duplicateReceptions,
            WINDOWWISE: ww.duplicateReceptions,
          },
        ]
      : [];

  const criticalComparisonRows = simResult
    ? simResult.trace.initialLayers
        .filter((l) => l.isCritical)
        .map((base) => {
          const fLayer = simResult.fifo.layers.find((x) => x.id === base.id);
          const wLayer = simResult.windowwise.layers.find((x) => x.id === base.id);
          return {
            id: base.id,
            incidentId: base.incidentId,
            category: base.category,
            layerId: base.layerId,
            createdAt: base.createdAt,
            deadlineAt: base.deadlineAt,
            fifoState: fLayer?.state ?? 'QUEUED',
            fifoRxAt: fLayer?.receiverAcceptedAt,
            wwState: wLayer?.state ?? 'QUEUED',
            wwRxAt: wLayer?.receiverAcceptedAt,
          };
        })
    : [];

  return (
    <div className="space-y-6">
      {/* Header & Strict Separation Switch */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="text-xs text-slate-500">
              {viewTab === 'SIMULATION'
                ? 'Deterministic Benchmark · Computed Strictly from Actual Simulation Events'
                : 'Live Device Telemetry · Strictly Separated from Simulation Comparisons'}
            </div>
            <h1 className="text-xl font-bold text-slate-900 mt-0.5">
              {viewTab === 'SIMULATION'
                ? 'Performance Comparison: FIFO vs WINDOWWISE'
                : 'Live Device Communication Statistics'}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex p-1 bg-slate-100 rounded-lg" role="group" aria-label="Statistics Scope">
              <button
                type="button"
                onClick={() => setViewTab('SIMULATION')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  viewTab === 'SIMULATION'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Simulation Comparison
              </button>
              <button
                type="button"
                onClick={() => setViewTab('LIVE')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  viewTab === 'LIVE'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Live Device Stats (Separate)
              </button>
            </div>

            {viewTab === 'SIMULATION' && (
              <button
                type="button"
                onClick={onRerunSimulation}
                disabled={simRunning}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${simRunning ? 'animate-spin' : ''}`} />
                <span>Reset &amp; Rerun</span>
              </button>
            )}
          </div>
        </div>

        {viewTab === 'SIMULATION' && simResult && (
          <div className="mt-4 pt-4 border-t border-slate-200 flex flex-wrap gap-x-6 gap-y-1 text-xs font-mono text-slate-600">
            <span>Scenario: <strong className="text-slate-900">{simResult.trace.config.scenario}</strong></span>
            <span>Seed: <strong className="text-slate-900">{simResult.trace.config.seed}</strong></span>
            <span>Duration: <strong className="text-slate-900">{simResult.trace.config.durationTicks} ticks</strong></span>
            <span>Windows: <strong className="text-slate-900">{simResult.trace.windows.length}</strong></span>
            <span>Bandwidth: <strong className="text-slate-900">{simResult.trace.config.bandwidthBytesPerTick} B/tick</strong></span>
            <span>Packet Loss: <strong className="text-slate-900">{Math.round(simResult.trace.config.packetLossRate * 100)}%</strong></span>
            <span>ACK Loss: <strong className="text-slate-900">{Math.round(simResult.trace.config.ackLossRate * 100)}%</strong></span>
          </div>
        )}
      </section>

      {viewTab === 'LIVE' ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Live Session Metrics (Isolated from Deterministic Simulation)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              These counters reflect only real WebSocket packets and HMAC-SHA-256 ACKs exchanged in Live Device Mode.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-5 pt-2 border-t border-slate-200">
            <div>
              <div className="text-xs text-slate-500">Live Packets Transmitted</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {liveState.stats.packetsTransmitted}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Server Receipts</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-sky-700">
                {liveState.stats.serverReceipts}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Authenticated ACKs Verified</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
                {liveState.stats.authenticatedAcks}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Live Bytes Transmitted</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {liveState.stats.bytesTransmitted}B
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Sender Retries Sent</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
                {liveState.stats.retriesSent}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Receiver Accepted Layers</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-teal-700">
                {liveState.stats.packetsReceived}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Duplicates Re-ACKed</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
                {liveState.stats.duplicatesHandled}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Replays / Invalid Rejected</div>
              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-red-700">
                {liveState.stats.replaysRejected + liveState.stats.validationFailures}
              </div>
            </div>
          </div>
        </section>
      ) : !simResult || !fifo || !ww ? (
        <section className="bg-white border border-slate-200 rounded-xl p-12 text-center text-sm text-slate-500">
          No simulation comparison data yet. Click <strong>Reset &amp; Rerun</strong> to execute FIFO and WINDOWWISE on an identical trace.
        </section>
      ) : (
        <>
          {/* Seven Required Side-by-Side Metric Cards */}
          <section
            aria-label="Seven Performance Comparison Metrics"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
          >
            <MetricCompareCard
              index="01"
              title="Critical Information Delivery Rate"
              subtitle="Delivered before deadline"
              wwValue={`${ww.criticalDeliveryRatePct}%`}
              wwMeta={`${ww.criticalDeliveredOnTime}/${ww.totalCriticalLayers} critical layers`}
              fifoValue={`${fifo.criticalDeliveryRatePct}%`}
              fifoMeta={`${fifo.criticalDeliveredOnTime}/${fifo.totalCriticalLayers} critical layers`}
              wwBetter={ww.criticalDeliveryRatePct > fifo.criticalDeliveryRatePct}
              fifoBetter={fifo.criticalDeliveryRatePct > ww.criticalDeliveryRatePct}
            />

            <MetricCompareCard
              index="02"
              title="Time to First Critical Delivery"
              subtitle="Ticks from first critical event (lower is faster)"
              wwValue={ww.timeToFirstCriticalTicks !== null ? `${ww.timeToFirstCriticalTicks}t` : 'None'}
              wwMeta="WINDOWWISE latency"
              fifoValue={fifo.timeToFirstCriticalTicks !== null ? `${fifo.timeToFirstCriticalTicks}t` : 'None'}
              fifoMeta="FIFO latency"
              wwBetter={
                ww.timeToFirstCriticalTicks !== null &&
                (fifo.timeToFirstCriticalTicks === null ||
                  ww.timeToFirstCriticalTicks < fifo.timeToFirstCriticalTicks)
              }
              fifoBetter={
                fifo.timeToFirstCriticalTicks !== null &&
                (ww.timeToFirstCriticalTicks === null ||
                  fifo.timeToFirstCriticalTicks < ww.timeToFirstCriticalTicks)
              }
            />

            <MetricCompareCard
              index="03"
              title="Useful Information Received"
              subtitle="Weighted operational layer value"
              wwValue={`${ww.usefulInformationScore}`}
              wwMeta={`${ww.usefulLayersReceived} unique layers`}
              fifoValue={`${fifo.usefulInformationScore}`}
              fifoMeta={`${fifo.usefulLayersReceived} unique layers`}
              wwBetter={ww.usefulInformationScore > fifo.usefulInformationScore}
              fifoBetter={fifo.usefulInformationScore > ww.usefulInformationScore}
            />

            <MetricCompareCard
              index="04"
              title="Useful Bytes Transmitted"
              subtitle="Unique accepted layer bytes"
              wwValue={`${ww.usefulBytesTransmitted}B`}
              wwMeta="Delivered payload bytes"
              fifoValue={`${fifo.usefulBytesTransmitted}B`}
              fifoMeta="Delivered payload bytes"
              wwBetter={ww.usefulBytesTransmitted > fifo.usefulBytesTransmitted}
              fifoBetter={fifo.usefulBytesTransmitted > ww.usefulBytesTransmitted}
            />

            <MetricCompareCard
              index="05"
              title="Average Information Freshness"
              subtitle="Mean age at reception (lower = fresher)"
              wwValue={
                ww.averageFreshnessAgeTicks !== null ? `${ww.averageFreshnessAgeTicks}t` : '—'
              }
              wwMeta="Average age in ticks"
              fifoValue={
                fifo.averageFreshnessAgeTicks !== null ? `${fifo.averageFreshnessAgeTicks}t` : '—'
              }
              fifoMeta="Average age in ticks"
              wwBetter={
                ww.averageFreshnessAgeTicks !== null &&
                fifo.averageFreshnessAgeTicks !== null &&
                ww.averageFreshnessAgeTicks < fifo.averageFreshnessAgeTicks
              }
              fifoBetter={
                ww.averageFreshnessAgeTicks !== null &&
                fifo.averageFreshnessAgeTicks !== null &&
                fifo.averageFreshnessAgeTicks < ww.averageFreshnessAgeTicks
              }
            />

            <MetricCompareCard
              index="06"
              title="Successful ACK Rate"
              subtitle="Verified HMAC ACKs / accepted unique layers"
              wwValue={`${ww.successfulAckRatePct}%`}
              wwMeta={`${ww.ackedUniqueLayers}/${ww.acceptedUniqueLayers} layers ACKed`}
              fifoValue={`${fifo.successfulAckRatePct}%`}
              fifoMeta={`${fifo.ackedUniqueLayers}/${fifo.acceptedUniqueLayers} layers ACKed`}
              wwBetter={ww.successfulAckRatePct > fifo.successfulAckRatePct}
              fifoBetter={fifo.successfulAckRatePct > ww.successfulAckRatePct}
            />

            <div className="sm:col-span-2 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>07 · Retry &amp; Duplicate Count (Reported Separately)</span>
                <span className="font-mono">Loss + ACK Recovery</span>
              </div>
              <div className="grid grid-cols-2 gap-6 mt-3 pt-3 border-t border-slate-100">
                <div>
                  <div className="text-xs font-medium text-sky-700">WINDOWWISE</div>
                  <div className="mt-1 flex items-baseline gap-4 font-mono tabular-nums">
                    <div>
                      <span className="text-xl font-bold text-slate-900">{ww.retryAttempts}</span>{' '}
                      <span className="text-xs text-slate-500">retries</span>
                    </div>
                    <div>
                      <span className="text-xl font-bold text-slate-900">{ww.duplicateReceptions}</span>{' '}
                      <span className="text-xs text-slate-500">duplicates</span>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1 font-mono whitespace-nowrap">
                    Expired: {ww.expiredLayers} · Aborted: {ww.abortedDueToWindowClose}
                  </div>
                </div>
                <div className="border-l border-slate-100 pl-6">
                  <div className="text-xs font-medium text-slate-600">FIFO</div>
                  <div className="mt-1 flex items-baseline gap-4 font-mono tabular-nums">
                    <div>
                      <span className="text-xl font-bold text-slate-900">{fifo.retryAttempts}</span>{' '}
                      <span className="text-xs text-slate-500">retries</span>
                    </div>
                    <div>
                      <span className="text-xl font-bold text-slate-900">{fifo.duplicateReceptions}</span>{' '}
                      <span className="text-xs text-slate-500">duplicates</span>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-1 font-mono whitespace-nowrap">
                    Expired: {fifo.expiredLayers} · Aborted: {fifo.abortedDueToWindowClose}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Charts: Bar Comparisons + Delivery Timeline */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h2 className="text-base font-semibold text-slate-900">
                Critical Delivery &amp; ACK Rates (%)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 mb-4">
                Measured directly from identical trace execution
              </p>
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rateBarData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="metric" tick={{ fontSize: 12, fill: '#475569' }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748B' }} tickFormatter={(v) => `${v}%`} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar dataKey="FIFO" fill="#94A3B8" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="WINDOWWISE" fill="#0369A1" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h2 className="text-base font-semibold text-slate-900">
                Useful Information, Retries &amp; Duplicates
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 mb-4">
                Weighted operational value alongside separated retry and duplicate counts
              </p>
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={volumeBarData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="metric" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar dataKey="FIFO" fill="#94A3B8" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="WINDOWWISE" fill="#0D9488" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </section>

          {/* Delivery Timeline Chart */}
          <section className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Cumulative Critical Information Delivery Timeline
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  On-time critical layers delivered across simulation ticks (0 to {simResult.trace.config.durationTicks})
                </p>
              </div>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={simResult.timeline} margin={{ top: 8, right: 20, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="tick" tick={{ fontSize: 11, fill: '#64748B' }} tickFormatter={(v) => `t=${v}`} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Line
                    type="stepAfter"
                    dataKey="fifoCriticalDelivered"
                    name="FIFO Critical Delivered"
                    stroke="#64748B"
                    strokeWidth={2}
                    dot={false}
                  />
                  <Line
                    type="stepAfter"
                    dataKey="windowwiseCriticalDelivered"
                    name="WINDOWWISE Critical Delivered"
                    stroke="#0369A1"
                    strokeWidth={2.5}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Honest Analytical Explanation + Critical Message Breakdown */}
          <section className="grid grid-cols-1 lg:grid-cols-5 gap-6">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6 space-y-3">
              <h2 className="text-base font-semibold text-slate-900">
                Measured Outcome Analysis
              </h2>
              <p className="text-xs text-slate-500">
                Derived transparently from actual simulation outcomes—no artificial bias or hardcoded wins.
              </p>
              <ul className="space-y-3 pt-2 border-t border-slate-200 text-sm text-slate-700">
                {simResult.explanation.map((line, i) => (
                  <li key={i} className="leading-relaxed">
                    {line}
                  </li>
                ))}
              </ul>
            </div>

            <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-6 overflow-hidden">
              <h2 className="text-base font-semibold text-slate-900 mb-3">
                Critical Layer Delivery Comparison
              </h2>
              <div className="overflow-x-auto max-h-72 ww-scroll">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2 px-3 font-medium">Incident / Layer</th>
                      <th className="py-2 px-3 font-medium">Category</th>
                      <th className="py-2 px-3 font-medium text-right">Created / DL</th>
                      <th className="py-2 px-3 font-medium">FIFO Result</th>
                      <th className="py-2 px-3 font-medium">WINDOWWISE Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {criticalComparisonRows.map((row) => (
                      <tr key={row.id}>
                        <td className="py-2 px-3 font-mono font-semibold text-slate-900">
                          {row.incidentId} L{row.layerId}
                        </td>
                        <td className="py-2 px-3 text-slate-700">{row.category}</td>
                        <td className="py-2 px-3 font-mono tabular-nums text-right text-slate-500">
                          t={row.createdAt} / t={row.deadlineAt}
                        </td>
                        <td className="py-2 px-3 font-mono">
                          {row.fifoRxAt !== undefined ? (
                            <span className="text-emerald-700">Rx t={row.fifoRxAt} (+{row.fifoRxAt - row.createdAt}t)</span>
                          ) : (
                            <span className="text-red-700">{row.fifoState}</span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono">
                          {row.wwRxAt !== undefined ? (
                            <span className="text-sky-700 font-semibold">Rx t={row.wwRxAt} (+{row.wwRxAt - row.createdAt}t)</span>
                          ) : (
                            <span className="text-red-700">{row.wwState}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function MetricCompareCard({
  index,
  title,
  subtitle,
  wwValue,
  wwMeta,
  fifoValue,
  fifoMeta,
  wwBetter,
  fifoBetter,
}: {
  index: string;
  title: string;
  subtitle: string;
  wwValue: string;
  wwMeta: string;
  fifoValue: string;
  fifoMeta: string;
  wwBetter: boolean;
  fifoBetter: boolean;
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
      <div>
        <div className="text-xs font-mono text-slate-400">{index}</div>
        <h3 className="text-sm font-semibold text-slate-900 mt-0.5">{title}</h3>
        <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
      </div>
      <div className="grid grid-cols-2 gap-3 mt-4 pt-3 border-t border-slate-100">
        <div>
          <div className="text-[11px] font-medium text-sky-700">WINDOWWISE</div>
          <div
            className={`text-xl font-bold font-mono tabular-nums mt-0.5 ${
              wwBetter ? 'text-sky-800' : 'text-slate-900'
            }`}
          >
            {wwValue}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">{wwMeta}</div>
        </div>
        <div className="border-l border-slate-100 pl-3">
          <div className="text-[11px] font-medium text-slate-500">FIFO</div>
          <div
            className={`text-xl font-bold font-mono tabular-nums mt-0.5 ${
              fifoBetter ? 'text-teal-700' : 'text-slate-700'
            }`}
          >
            {fifoValue}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">{fifoMeta}</div>
        </div>
      </div>
    </div>
  );
}
