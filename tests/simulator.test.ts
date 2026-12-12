import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeterministicSimCrypto } from '../src/protocol/crypto.ts';
import { buildThreeLayerMessage } from '../src/protocol/layers.ts';
import { selectNextFifoLayer } from '../src/scheduler/fifo.ts';
import { selectNextWindowwiseLayer } from '../src/scheduler/priority.ts';
import { runComparisonSimulation, runSchedulerOnTrace } from '../src/simulator/engine.ts';
import { FloodSensorMonitor } from '../src/simulator/floodDetector.ts';
import {
  DEFAULT_SIM_CONFIG,
  generateSharedNetworkTrace,
} from '../src/simulator/scenarios.ts';

test('13 & 15 & 16 & 17. Atomic packet-window fit, FIFO ordering, WINDOWWISE priority selection, and Emergency Override', async () => {
  const ctx = await createDeterministicSimCrypto(999);

  // Older low-priority routine message created at t=1
  const routineLayers = await buildThreeLayerMessage({
    ctx,
    messageId: 'MSG-ROUTINE',
    incidentId: 'INC-ROUTINE',
    deviceId: 'DEV-1',
    senderId: 'HUB',
    category: 'SYSTEM_STATUS',
    severity: 'LOW',
    urgency: 0.15,
    createdAt: 1,
    deadlineTicksOrMs: 80,
    emergencyOverride: false,
    startSequenceNumber: 1,
    simulated: true,
    layer2Data: { summary: 'Routine check-in with verbose diagnostic payload padding 1234567890' },
    layer3Data: {
      batteryPercent: 90,
      signalDbm: -100,
      deviceDiagnostics: 'Verbose diagnostic dump padding '.repeat(6),
      timestampIso: '2026-12-12T07:00:01Z',
      additionalContext: 'Routine non-critical log',
    },
  });

  // Newer critical emergency message created at t=5 with emergency override
  const emergencyLayers = await buildThreeLayerMessage({
    ctx,
    messageId: 'MSG-SOS',
    incidentId: 'INC-SOS',
    deviceId: 'DEV-2',
    senderId: 'HIKER',
    category: 'MEDICAL',
    severity: 'CRITICAL',
    urgency: 0.99,
    createdAt: 5,
    deadlineTicksOrMs: 25,
    emergencyOverride: true,
    startSequenceNumber: 1,
    simulated: true,
    layer2Data: { summary: 'Severe cardiac distress at ridge', heartRateBpm: 145 },
    layer3Data: {
      batteryPercent: 20,
      signalDbm: -115,
      deviceDiagnostics: 'Emergency beacon active',
      timestampIso: '2026-12-12T07:00:05Z',
      additionalContext: 'Simulated SOS',
    },
  });

  const combinedFifo = [...routineLayers, ...emergencyLayers].map((l) => ({ ...l }));
  const combinedWw = [...routineLayers, ...emergencyLayers].map((l) => ({ ...l }));

  // 13. Atomic window fit: if window is tiny (50 bytes), neither scheduler may start any packet
  const tinyWw = selectNextWindowwiseLayer(combinedWw, 6, 50);
  const tinyFifo = selectNextFifoLayer(combinedFifo, 6, 50);
  assert.equal(tinyWw.selected, null);
  assert.equal(tinyFifo.selected, null);
  assert.ok(tinyWw.skippedTooLargeIds.length > 0);

  // 15. FIFO selects oldest message (INC-ROUTINE L1 created at t=1)
  const fifoChoice = selectNextFifoLayer(combinedFifo, 6, 600);
  assert.equal(fifoChoice.selected?.incidentId, 'INC-ROUTINE');
  assert.equal(fifoChoice.selected?.layerId, 1);

  // 16 & 17. WINDOWWISE selects emergency override (INC-SOS L1) ahead of older routine message
  const wwChoice = selectNextWindowwiseLayer(combinedWw, 6, 600);
  assert.equal(wwChoice.selected?.incidentId, 'INC-SOS');
  assert.equal(wwChoice.selected?.layerId, 1);
  assert.equal(wwChoice.selected?.priority?.emergencyOverride, true);
  assert.ok((wwChoice.selected?.priority?.totalScore ?? 0) > 100);
});

test('14. Retry after ACK loss causes duplicate recognition without double counting unique accepted layers', async () => {
  const trace = await generateSharedNetworkTrace({
    ...DEFAULT_SIM_CONFIG,
    seed: 4242,
    durationTicks: 80,
    packetLossRate: 0,
    ackLossRate: 0.45,
    connectionDropRate: 0,
  });

  const run = await runSchedulerOnTrace(trace, 'WINDOWWISE');
  assert.ok(run.metrics.ackLossCount > 0, 'Expected deterministic ACK losses under 45% ACK loss rate');
  assert.ok(run.metrics.retryAttempts > 0, 'Sender must retry layers whose ACKs were lost');
  assert.ok(
    run.metrics.duplicateReceptions > 0,
    'Receiver must recognize retransmitted layers after ACK loss as duplicates'
  );
  // Every incident ID on receiver must remain unique (no duplicate incident created)
  const ids = run.incidents.map((i) => i.incidentId);
  assert.equal(new Set(ids).size, ids.length);
});

test('18. Identical trace used by both FIFO and WINDOWWISE and deterministic reproducibility', async () => {
  const cfg = { ...DEFAULT_SIM_CONFIG, scenario: 'HUMAN_SOS' as const, seed: 7777 };
  const run1 = await runComparisonSimulation(cfg);
  const run2 = await runComparisonSimulation(cfg);

  // Exact same initial layer set fed to both schedulers
  assert.equal(run1.fifo.layers.length, run1.windowwise.layers.length);
  assert.deepEqual(
    run1.fifo.layers.map((l) => l.id),
    run1.windowwise.layers.map((l) => l.id)
  );

  // Reproducible across runs with the same fixed seed
  assert.deepEqual(run1.fifo.metrics, run2.fifo.metrics);
  assert.deepEqual(run1.windowwise.metrics, run2.windowwise.metrics);
});

test('Flood detector distinguishes isolated sensor fault spike from valid hard-danger breach', () => {
  const monitor = new FloodSensorMonitor('TEST-GAUGE');
  monitor.ingest(1, 1.5, 14);
  monitor.ingest(2, 1.6, 14);
  monitor.ingest(3, 1.7, 14);

  // Isolated implausible 9.5m spike must be flagged as sensor fault, NOT CRITICAL flood
  const fault = monitor.ingest(4, 9.5, 14);
  assert.equal(fault.sensorFaultSuspected, true);
  assert.equal(fault.hardDangerTriggered, false);
  assert.equal(fault.alertLevel, 'NORMAL');

  // Plausible steady rise crossing 4.2m hard-danger threshold must trigger CRITICAL
  monitor.ingest(5, 2.5, 14);
  monitor.ingest(6, 3.5, 14);
  const critical = monitor.ingest(7, 4.35, 14);
  assert.equal(critical.sensorFaultSuspected, false);
  assert.equal(critical.hardDangerTriggered, true);
  assert.equal(critical.alertLevel, 'CRITICAL');
});
