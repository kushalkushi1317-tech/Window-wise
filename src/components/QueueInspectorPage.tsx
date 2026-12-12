import { useMemo, useState } from 'react';
import { Lock, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { bytesToHex } from '../protocol/cbor.ts';
import type {
  DeliveryState,
  OperatingMode,
  QueuedLayer,
  SchedulerType,
} from '../protocol/types.ts';
import type { ComparisonSimulationResult } from '../simulator/engine.ts';
import type { LiveDeviceClient, LiveSessionState } from '../live/client.ts';

interface QueueInspectorPageProps {
  mode: OperatingMode;
  simResult: ComparisonSimulationResult | null;
  liveState: LiveSessionState;
  liveClient: LiveDeviceClient;
}

const STATE_COLOR: Record<DeliveryState, string> = {
  QUEUED: 'text-slate-600',
  TRANSMITTING: 'text-sky-700',
  RECEIVED: 'text-teal-700',
  ACK_PENDING: 'text-amber-700',
  ACKNOWLEDGED: 'text-emerald-700',
  RETRY_PENDING: 'text-amber-700',
  REJECTED: 'text-red-700',
};

export function QueueInspectorPage({
  mode,
  simResult,
  liveState,
  liveClient,
}: QueueInspectorPageProps) {
  const [simQueueView, setSimQueueView] = useState<SchedulerType>('WINDOWWISE');
  const [stateFilter, setStateFilter] = useState<'ALL' | DeliveryState>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);

  const isSim = mode === 'SIMULATION';

  const sourceLayers: QueuedLayer[] = useMemo(() => {
    if (!isSim) return liveState.senderQueue;
    if (!simResult) return [];
    return simQueueView === 'WINDOWWISE'
      ? simResult.windowwise.layers
      : simResult.fifo.layers;
  }, [isSim, liveState.senderQueue, simResult, simQueueView]);

  const filteredLayers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return sourceLayers.filter((l) => {
      if (stateFilter !== 'ALL' && l.state !== stateFilter) return false;
      if (
        q &&
        !l.incidentId.toLowerCase().includes(q) &&
        !l.messageId.toLowerCase().includes(q) &&
        !l.category.toLowerCase().includes(q) &&
        !l.deviceId.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [sourceLayers, stateFilter, searchTerm]);

  const selectedLayer = useMemo(() => {
    if (selectedLayerId) {
      const found = sourceLayers.find((l) => l.id === selectedLayerId);
      if (found) return found;
    }
    return filteredLayers[0] ?? sourceLayers[0] ?? null;
  }, [selectedLayerId, sourceLayers, filteredLayers]);

  const cborHexDump = useMemo(() => {
    if (!selectedLayer) return '';
    return bytesToHex(selectedLayer.encodedBytes, true);
  }, [selectedLayer]);

  return (
    <div className="space-y-6">
      {/* Header & Filters */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <div className="text-xs text-slate-500">
              {isSim
                ? `Simulated Queue · ${simQueueView} Scheduler · Real CBOR + AES-GCM Packets`
                : 'Live Device Queue · Real Encrypted Packets Pending or Sent over WebSocket'}
            </div>
            <h1 className="text-xl font-bold text-slate-900 mt-0.5">
              Message Queue &amp; CBOR Packet Inspector
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {isSim && (
              <div className="inline-flex p-1 bg-slate-100 rounded-lg" role="group" aria-label="Select simulated queue">
                <button
                  type="button"
                  onClick={() => setSimQueueView('WINDOWWISE')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    simQueueView === 'WINDOWWISE'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  WINDOWWISE Queue
                </button>
                <button
                  type="button"
                  onClick={() => setSimQueueView('FIFO')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    simQueueView === 'FIFO'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  FIFO Queue
                </button>
              </div>
            )}

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                aria-label="Search messages by incident, category, or device"
                placeholder="Filter incident or category..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg w-56 focus:outline-none focus:ring-2 focus:ring-sky-600/30 focus:border-sky-600"
              />
            </div>
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by delivery state">
            {(
              [
                'ALL',
                'QUEUED',
                'ACK_PENDING',
                'ACKNOWLEDGED',
                'RETRY_PENDING',
                'REJECTED',
              ] as const
            ).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStateFilter(st)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  stateFilter === st
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'ALL' ? `All (${sourceLayers.length})` : st}
              </button>
            ))}
          </div>

          <div className="text-xs font-mono text-slate-500 tabular-nums">
            Showing {filteredLayers.length} of {sourceLayers.length} atomic layers
          </div>
        </div>
      </section>

      {/* Queue Table + Real CBOR Packet Inspector Split */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Queue Table */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredLayers.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              {isSim
                ? 'No layers match this filter. Run a simulation or clear the filter.'
                : 'No live layers queued yet. Pair with a Receiver and encrypt a message in Live Sender.'}
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[620px] ww-scroll">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">#</th>
                    <th className="py-2.5 px-3 font-medium">Incident / Msg</th>
                    <th className="py-2.5 px-3 font-medium">Category</th>
                    <th className="py-2.5 px-3 font-medium">Layer</th>
                    <th className="py-2.5 px-3 font-medium text-right">Priority</th>
                    <th className="py-2.5 px-3 font-medium text-right">Bytes</th>
                    <th className="py-2.5 px-3 font-medium text-right">Tries</th>
                    <th className="py-2.5 px-3 font-medium">State &amp; ACK</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLayers.map((layer, index) => {
                    const isSelected = selectedLayer?.id === layer.id;
                    return (
                      <tr
                        key={layer.id}
                        onClick={() => setSelectedLayerId(layer.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-sky-50/75' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400">
                          {index + 1}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-mono font-semibold text-slate-900">
                            {layer.incidentId}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {layer.messageId} · seq #{layer.sequenceNumber}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-800">{layer.category}</div>
                          <div
                            className={`text-[11px] font-mono ${
                              layer.severity === 'CRITICAL'
                                ? 'text-red-700 font-semibold'
                                : layer.severity === 'HIGH'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {layer.severity}
                            {layer.emergencyOverride ? ' · OVERRIDE' : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono font-semibold text-slate-800">
                          L{layer.layerId}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-sky-800 font-medium">
                          {layer.priority ? layer.priority.totalScore.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-700">
                          {layer.encodedSize}B
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-600">
                          {layer.attempts}/{layer.maxRetries}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className={`font-mono font-semibold ${STATE_COLOR[layer.state]}`}>
                            {layer.state}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {layer.ackVerifiedAt !== undefined
                              ? 'ACK verified'
                              : layer.serverReceivedAt !== undefined
                                ? 'Server rx only'
                                : isSim
                                  ? `dl t=${layer.deadlineAt}`
                                  : 'Not sent'}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Real CBOR Packet Inspector */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">CBOR Packet Inspector</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Actual encoded wire bytes &amp; AES-GCM metadata (private/session keys never exposed)
              </p>
            </div>
            <Lock className="w-4 h-4 text-teal-700 shrink-0" />
          </div>

          {!selectedLayer ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Select a queued layer on the left to inspect its CBOR wire structure and hexadecimal payload.
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              {/* Structured Wire Header */}
              <div className="grid grid-cols-2 gap-y-2 gap-x-4 pb-4 border-b border-slate-200">
                <div>
                  <span className="text-slate-500">Protocol Version</span>
                  <div className="font-mono font-semibold text-slate-900">
                    v{selectedLayer.packet.v}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Layer / Sequence</span>
                  <div className="font-mono font-semibold text-slate-900">
                    Layer {selectedLayer.packet.lid} · seq #{selectedLayer.packet.seq}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Incident ID</span>
                  <div className="font-mono text-slate-900">{selectedLayer.packet.iid}</div>
                </div>
                <div>
                  <span className="text-slate-500">Device ID</span>
                  <div className="font-mono text-slate-900">{selectedLayer.packet.did}</div>
                </div>
                <div>
                  <span className="text-slate-500">Ciphertext / Total CBOR</span>
                  <div className="font-mono tabular-nums text-slate-900">
                    {selectedLayer.packet.len}B ct / {selectedLayer.encodedSize}B wire
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Encryption &amp; AAD</span>
                  <div className="font-mono text-emerald-700 font-semibold inline-flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    AES-GCM-256 + AAD
                  </div>
                </div>
              </div>

              {/* Nonce & Auth Tag */}
              <div className="space-y-2 pb-4 border-b border-slate-200">
                <div>
                  <div className="text-slate-500">Unique 96-bit Nonce (12 bytes)</div>
                  <div className="font-mono text-slate-900 break-all mt-0.5">
                    {bytesToHex(selectedLayer.packet.nonce, true)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">AES-GCM Authentication Tag (16 bytes)</div>
                  <div className="font-mono text-slate-900 break-all mt-0.5">
                    {bytesToHex(selectedLayer.packet.tag, true)}
                  </div>
                </div>
                {selectedLayer.lastError && (
                  <div className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
                    <strong>Last State Note:</strong> {selectedLayer.lastError}
                  </div>
                )}
              </div>

              {/* Priority Breakdown */}
              {selectedLayer.priority && (
                <div className="pb-4 border-b border-slate-200 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">
                      WINDOWWISE Priority Breakdown
                    </span>
                    <span className="font-mono font-bold text-sky-700">
                      {selectedLayer.priority.totalScore.toFixed(3)}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 font-mono text-[11px] text-slate-600 tabular-nums">
                    <div>Urgency: {selectedLayer.priority.urgencyScore.toFixed(2)}</div>
                    <div>Severity: {selectedLayer.priority.severityScore.toFixed(2)}</div>
                    <div>Importance: {selectedLayer.priority.importanceScore.toFixed(2)}</div>
                    <div>Freshness: {selectedLayer.priority.freshnessScore.toFixed(2)}</div>
                    <div>Deadline: {selectedLayer.priority.deadlineScore.toFixed(2)}</div>
                    <div>Aging: +{selectedLayer.priority.agingBoost.toFixed(2)}</div>
                  </div>
                  <p className="text-slate-600">{selectedLayer.priority.reason}</p>
                </div>
              )}

              {/* Real CBOR Hexadecimal Representation */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-semibold text-slate-900">
                    CBOR Wire Packet (Hexadecimal · {selectedLayer.encodedSize} bytes)
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">RFC 8949</span>
                </div>
                <pre className="bg-slate-900 text-slate-100 rounded-lg p-3 font-mono text-[11px] leading-relaxed max-h-40 overflow-y-auto ww-scroll whitespace-pre-wrap break-all">
                  {cborHexDump}
                </pre>
              </div>

              {/* Decoded Layer Payload (Sender Side Preview) */}
              <div>
                <div className="font-semibold text-slate-900 mb-1.5">
                  Plaintext Layer {selectedLayer.layerId} Payload (Before AES-GCM Encryption)
                </div>
                <pre className="bg-slate-50 border border-slate-200 text-slate-800 rounded-lg p-3 font-mono text-[11px] max-h-36 overflow-y-auto ww-scroll">
                  {JSON.stringify(selectedLayer.payload, null, 2)}
                </pre>
              </div>

              {!isSim && (
                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => liveClient.retransmitLayerForTest(selectedLayer.id)}
                    disabled={liveState.connectionStatus !== 'CONNECTED' || !liveState.fullyPaired}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-45 rounded-lg transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retransmit Packet (Test Duplicate ACK)</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
