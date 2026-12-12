import { createDeterministicSimCrypto, verifyAuthenticatedAck } from '../protocol/crypto.ts';
import { ReceiverEngine } from '../protocol/receiverEngine.ts';
import type {
  LayerNumber,
  QueuedLayer,
  ReceivedIncident,
  ReceiverEventLog,
  SchedulerType,
} from '../protocol/types.ts';
import { selectNextFifoLayer } from '../scheduler/fifo.ts';
import {
  DEFAULT_PRIORITY_WEIGHTS,
  selectNextWindowwiseLayer,
  type PriorityWeights,
} from '../scheduler/priority.ts';
import {
  generateSharedNetworkTrace,
  type NetworkTrace,
  type SimulationConfig,
} from './scenarios.ts';

export interface SimEvent {
  id: string;
  tick: number;
  scheduler: SchedulerType;
  type:
    | 'WINDOW_OPEN'
    | 'WINDOW_CLOSE'
    | 'WINDOW_DROP'
    | 'MESSAGE_CREATED'
    | 'LAYER_SELECTED'
    | 'PACKET_LOST'
    | 'PACKET_DELIVERED'
    | 'ACK_LOST'
    | 'ACK_VERIFIED'
    | 'DUPLICATE_ACK'
    | 'LAYER_EXPIRED'
    | 'RETRY_SCHEDULED'
    | 'RETRY_EXHAUSTED';
  incidentId?: string;
  messageId?: string;
  layerId?: LayerNumber;
  sequenceNumber?: number;
  bytes?: number;
  priorityScore?: number;
  detail: string;
}

export interface TimelinePoint {
  tick: number;
  fifoCriticalDelivered: number;
  windowwiseCriticalDelivered: number;
  fifoUsefulValue: number;
  windowwiseUsefulValue: number;
  windowOpen: number;
}

export interface SimulationMetrics {
  scheduler: SchedulerType;
  // 1. Critical Information Delivery Rate (% delivered within deadline)
  criticalDeliveryRatePct: number;
  criticalDeliveredOnTime: number;
  totalCriticalLayers: number;
  // 2. Time to First Critical Delivery (ticks from creation of first critical alert)
  timeToFirstCriticalTicks: number | null;
  // 3. Useful Information Received (weighted sum + count)
  usefulInformationScore: number;
  usefulLayersReceived: number;
  // 4. Useful Bytes Transmitted (accepted unique layer bytes)
  usefulBytesTransmitted: number;
  // 5. Average Information Freshness (average age in ticks at reception; lower = fresher)
  averageFreshnessAgeTicks: number | null;
  // 6. Successful ACK Rate (% authenticated ACKed unique layers / accepted unique layers)
  successfulAckRatePct: number;
  ackedUniqueLayers: number;
  acceptedUniqueLayers: number;
  // 7. Retry and Duplicate Count (kept strictly separate!)
  retryAttempts: number;
  duplicateReceptions: number;
  // Supporting breakdown
  expiredLayers: number;
  packetLossCount: number;
  ackLossCount: number;
  abortedDueToWindowClose: number;
}

export interface SingleRunResult {
  scheduler: SchedulerType;
  layers: QueuedLayer[];
  events: SimEvent[];
  incidents: ReceivedIncident[];
  receiverLogs: ReceiverEventLog[];
  metrics: SimulationMetrics;
}

export interface ComparisonSimulationResult {
  trace: NetworkTrace;
  fifo: SingleRunResult;
  windowwise: SingleRunResult;
  timeline: TimelinePoint[];
  explanation: string[];
}

function cloneLayers(layers: QueuedLayer[]): QueuedLayer[] {
  return layers.map((l) => ({
    ...l,
    encodedBytes: new Uint8Array(l.encodedBytes),
    packet: {
      ...l.packet,
      nonce: new Uint8Array(l.packet.nonce),
      ct: new Uint8Array(l.packet.ct),
      tag: new Uint8Array(l.packet.tag),
    },
    priority: undefined,
  }));
}

/**
 * Runs a single scheduler algorithm (FIFO or WINDOWWISE) against an identical cloned
 * NetworkTrace using discrete simulation ticks (never browser wall-clock timers).
 */
export async function runSchedulerOnTrace(
  trace: NetworkTrace,
  scheduler: SchedulerType,
  weights: PriorityWeights = DEFAULT_PRIORITY_WEIGHTS
): Promise<SingleRunResult> {
  const cryptoCtx = await createDeterministicSimCrypto(trace.config.seed);
  const receiver = new ReceiverEngine(`SIM-RX-${scheduler}`, true);
  const allLayers = cloneLayers(trace.initialLayers);
  const activeQueue: QueuedLayer[] = [];
  const events: SimEvent[] = [];

  let eventCounter = 0;
  const pushEvent = (ev: Omit<SimEvent, 'id' | 'scheduler'>) => {
    eventCounter += 1;
    events.push({ ...ev, id: `${scheduler}-ev-${eventCounter}`, scheduler });
  };

  let retryAttempts = 0;
  let packetLossCount = 0;
  let ackLossCount = 0;
  let abortedDueToWindowClose = 0;

  const acceptedUniqueIds = new Set<string>();
  const ackedUniqueIds = new Set<string>();
  const criticalDeliveredOnTimeIds = new Set<string>();
  const receptionAges: number[] = [];
  let usefulInformationScore = 0;
  let usefulBytesTransmitted = 0;
  let firstCriticalReceivedTick: number | null = null;

  const criticalLayers = allLayers.filter((l) => l.isCritical);
  const firstCriticalCreatedTick =
    criticalLayers.length > 0
      ? Math.min(...criticalLayers.map((l) => l.createdAt))
      : null;

  const windowByStart = new Map(trace.windows.map((w) => [w.startTick, w]));
  let activeWindow = trace.windows.find((w) => w.startTick === 0) ?? null;
  let remainingWindowBytes = activeWindow ? activeWindow.capacityBytes : 0;

  for (let tick = 0; tick < trace.config.durationTicks; tick++) {
    // 1. Enqueue layers created at this tick
    for (const layer of allLayers) {
      if (layer.createdAt === tick) {
        activeQueue.push(layer);
        if (layer.layerId === 1) {
          pushEvent({
            tick,
            type: 'MESSAGE_CREATED',
            incidentId: layer.incidentId,
            messageId: layer.messageId,
            layerId: 1,
            detail: `Created 3-layer ${layer.category} (${layer.severity}) incident ${layer.incidentId} from ${layer.deviceId}`,
          });
        }
      }
    }

    // 2. Check window transitions
    const opening = windowByStart.get(tick);
    if (opening) {
      activeWindow = opening;
      remainingWindowBytes = opening.capacityBytes;
      pushEvent({
        tick,
        type: 'WINDOW_OPEN',
        bytes: opening.capacityBytes,
        detail: `Window #${opening.windowId} opened (${opening.endTick - opening.startTick + 1} ticks, ${opening.capacityBytes}B capacity @ ${opening.bandwidthBytesPerTick}B/tick)`,
      });
    }

    // Check expiry on queued items even when window is closed
    for (const layer of activeQueue) {
      if (
        (layer.state === 'QUEUED' || layer.state === 'RETRY_PENDING') &&
        tick > layer.deadlineAt
      ) {
        layer.state = 'REJECTED';
        layer.lastError = 'MESSAGE_EXPIRED: Deadline passed during blackout';
        pushEvent({
          tick,
          type: 'LAYER_EXPIRED',
          incidentId: layer.incidentId,
          messageId: layer.messageId,
          layerId: layer.layerId,
          sequenceNumber: layer.sequenceNumber,
          detail: `${layer.incidentId} L${layer.layerId} expired at t=${tick} (deadline t=${layer.deadlineAt})`,
        });
      }
    }

    // 3. Transmit eligible complete layers within this active window's remaining byte capacity
    if (activeWindow && tick >= activeWindow.startTick && tick <= activeWindow.endTick) {
      // Cap remaining bytes by remaining ticks in the active window so past idle ticks aren't banked
      const ticksLeftInclusive = activeWindow.endTick - tick + 1;
      remainingWindowBytes = Math.min(
        remainingWindowBytes,
        ticksLeftInclusive * activeWindow.bandwidthBytesPerTick
      );

      let bytesSentThisTick = 0;
      const maxBytesPerTick = activeWindow.bandwidthBytesPerTick;

      while (remainingWindowBytes > 0 && bytesSentThisTick < maxBytesPerTick) {
        const selection =
          scheduler === 'WINDOWWISE'
            ? selectNextWindowwiseLayer(activeQueue, tick, remainingWindowBytes, weights)
            : selectNextFifoLayer(activeQueue, tick, remainingWindowBytes);

        for (const id of selection.expiredIds) {
          const l = activeQueue.find((x) => x.id === id);
          if (l) {
            pushEvent({
              tick,
              type: 'LAYER_EXPIRED',
              incidentId: l.incidentId,
              messageId: l.messageId,
              layerId: l.layerId,
              detail: `${l.incidentId} L${l.layerId} expired before transmission`,
            });
          }
        }
        for (const id of selection.exhaustedIds) {
          const l = activeQueue.find((x) => x.id === id);
          if (l) {
            pushEvent({
              tick,
              type: 'RETRY_EXHAUSTED',
              incidentId: l.incidentId,
              messageId: l.messageId,
              layerId: l.layerId,
              detail: `${l.incidentId} L${l.layerId} exhausted max retries (${l.maxRetries})`,
            });
          }
        }

        if (!selection.selected) {
          break;
        }

        const layer = selection.selected;
        const attemptIdx = layer.attempts;
        if (layer.attempts > 0) {
          retryAttempts += 1;
        }
        layer.attempts += 1;
        layer.lastAttemptAt = tick;
        layer.state = 'TRANSMITTING';

        pushEvent({
          tick,
          type: 'LAYER_SELECTED',
          incidentId: layer.incidentId,
          messageId: layer.messageId,
          layerId: layer.layerId,
          sequenceNumber: layer.sequenceNumber,
          bytes: layer.encodedSize,
          priorityScore: layer.priority?.totalScore,
          detail: selection.reason,
        });

        bytesSentThisTick += layer.encodedSize;
        remainingWindowBytes -= layer.encodedSize;

        const isAbruptDrop =
          activeWindow.abruptDropTick !== undefined &&
          tick === activeWindow.abruptDropTick;

        // If connection abruptly dropped during this tick, abort unfinished packet cleanly (no partial resume)
        if (isAbruptDrop) {
          abortedDueToWindowClose += 1;
          layer.state = 'RETRY_PENDING';
          layer.nextRetryAt = tick + Math.min(6, 2 ** Math.min(3, layer.attempts - 1));
          layer.lastError = 'CONNECTION_DROPPED: Window closed mid-transmission; full layer queued for retry';
          pushEvent({
            tick,
            type: 'WINDOW_DROP',
            incidentId: layer.incidentId,
            messageId: layer.messageId,
            layerId: layer.layerId,
            sequenceNumber: layer.sequenceNumber,
            detail: `Window #${activeWindow.windowId} dropped abruptly mid-packet; ${layer.incidentId} L${layer.layerId} aborted (no partial resume) and scheduled for retry.`,
          });
          remainingWindowBytes = 0;
          break;
        }

        const outcomes = trace.lossTable[layer.id];
        const pktLost = outcomes?.packetLost[attemptIdx] ?? false;
        const ackLost = outcomes?.ackLost[attemptIdx] ?? false;

        if (pktLost) {
          packetLossCount += 1;
          layer.state = 'RETRY_PENDING';
          layer.nextRetryAt = tick + Math.min(8, 2 ** Math.min(3, layer.attempts - 1));
          layer.lastError = 'PACKET_LOST: Simulated channel packet loss';
          pushEvent({
            tick,
            type: 'PACKET_LOST',
            incidentId: layer.incidentId,
            messageId: layer.messageId,
            layerId: layer.layerId,
            sequenceNumber: layer.sequenceNumber,
            detail: `Packet lost in transit for ${layer.incidentId} L${layer.layerId} (attempt #${layer.attempts}); retry scheduled at t=${layer.nextRetryAt}`,
          });
          continue;
        }

        // Server received and forwarded; packet arrives at real ReceiverEngine
        layer.serverReceivedAt = tick;
        layer.state = 'ACK_PENDING';

        const rxResult = await receiver.processRawPacket(layer.encodedBytes, cryptoCtx, tick);

        if (rxResult.outcome === 'ACCEPTED') {
          layer.receiverAcceptedAt = tick;
          if (!acceptedUniqueIds.has(layer.id)) {
            acceptedUniqueIds.add(layer.id);
            usefulInformationScore += layer.usefulValue;
            usefulBytesTransmitted += layer.encodedSize;
            receptionAges.push(tick - layer.createdAt);

            if (layer.isCritical && tick <= layer.deadlineAt) {
              criticalDeliveredOnTimeIds.add(layer.id);
              if (firstCriticalReceivedTick === null) {
                firstCriticalReceivedTick = tick;
              }
            }
          }

          pushEvent({
            tick,
            type: 'PACKET_DELIVERED',
            incidentId: layer.incidentId,
            messageId: layer.messageId,
            layerId: layer.layerId,
            sequenceNumber: layer.sequenceNumber,
            bytes: layer.encodedSize,
            detail: `Receiver validated & decrypted ${layer.incidentId} L${layer.layerId} (${layer.encodedSize}B). Incident status: ${rxResult.incident?.status}`,
          });
        } else if (rxResult.outcome === 'DUPLICATE') {
          pushEvent({
            tick,
            type: 'DUPLICATE_ACK',
            incidentId: layer.incidentId,
            messageId: layer.messageId,
            layerId: layer.layerId,
            sequenceNumber: layer.sequenceNumber,
            detail: `Receiver recognized duplicate ${layer.incidentId} L${layer.layerId} (seq #${layer.sequenceNumber}); re-sent authenticated ACK.`,
          });
        }

        // Handle ACK return channel
        if (ackLost || !rxResult.ack) {
          ackLossCount += 1;
          layer.state = 'RETRY_PENDING';
          layer.nextRetryAt = tick + Math.min(8, 2 ** Math.min(3, layer.attempts - 1));
          layer.lastError = 'ACK_TIMEOUT: Authenticated ACK lost on return path; retrying';
          pushEvent({
            tick,
            type: 'ACK_LOST',
            incidentId: layer.incidentId,
            messageId: layer.messageId,
            layerId: layer.layerId,
            sequenceNumber: layer.sequenceNumber,
            detail: `ACK lost for ${layer.incidentId} L${layer.layerId}; sender keeps layer unacknowledged and schedules retry at t=${layer.nextRetryAt}`,
          });
          continue;
        }

        // Sender cryptographically verifies HMAC-SHA-256 ACK
        const ackValid = await verifyAuthenticatedAck(cryptoCtx, rxResult.ack);
        if (ackValid) {
          layer.state = 'ACKNOWLEDGED';
          layer.ackVerifiedAt = tick;
          layer.lastError = undefined;
          ackedUniqueIds.add(layer.id);
          pushEvent({
            tick,
            type: 'ACK_VERIFIED',
            incidentId: layer.incidentId,
            messageId: layer.messageId,
            layerId: layer.layerId,
            sequenceNumber: layer.sequenceNumber,
            detail: `Sender verified HMAC-SHA-256 ACK for ${layer.incidentId} L${layer.layerId} (status: ${rxResult.ack.status})`,
          });
        } else {
          layer.state = 'RETRY_PENDING';
          layer.lastError = 'ACK_AUTH_FAILED: HMAC-SHA-256 verification failed';
        }
      }

      if (tick === activeWindow.endTick) {
        pushEvent({
          tick,
          type: 'WINDOW_CLOSE',
          bytes: remainingWindowBytes,
          detail: `Window #${activeWindow.windowId} closed (${remainingWindowBytes}B unused capacity).`,
        });
        activeWindow = null;
        remainingWindowBytes = 0;
      }
    }
  }

  const rxStats = receiver.getStats();
  const totalCriticalLayers = criticalLayers.length;
  const criticalDeliveredOnTime = criticalDeliveredOnTimeIds.size;
  const criticalDeliveryRatePct =
    totalCriticalLayers > 0
      ? Number(((criticalDeliveredOnTime / totalCriticalLayers) * 100).toFixed(1))
      : 0;

  const timeToFirstCriticalTicks =
    firstCriticalReceivedTick !== null && firstCriticalCreatedTick !== null
      ? Math.max(0, firstCriticalReceivedTick - firstCriticalCreatedTick)
      : null;

  const averageFreshnessAgeTicks =
    receptionAges.length > 0
      ? Number((receptionAges.reduce((s, a) => s + a, 0) / receptionAges.length).toFixed(1))
      : null;

  const acceptedUniqueLayers = acceptedUniqueIds.size;
  const ackedUniqueLayers = ackedUniqueIds.size;
  const successfulAckRatePct =
    acceptedUniqueLayers > 0
      ? Number(((ackedUniqueLayers / acceptedUniqueLayers) * 100).toFixed(1))
      : 0;

  const expiredLayers = allLayers.filter(
    (l) => l.state === 'REJECTED' && l.lastError?.startsWith('MESSAGE_EXPIRED')
  ).length;

  return {
    scheduler,
    layers: allLayers,
    events,
    incidents: receiver.getIncidents(),
    receiverLogs: receiver.getEventLog(),
    metrics: {
      scheduler,
      criticalDeliveryRatePct,
      criticalDeliveredOnTime,
      totalCriticalLayers,
      timeToFirstCriticalTicks,
      usefulInformationScore: Number(usefulInformationScore.toFixed(2)),
      usefulLayersReceived: acceptedUniqueLayers,
      usefulBytesTransmitted,
      averageFreshnessAgeTicks,
      successfulAckRatePct,
      ackedUniqueLayers,
      acceptedUniqueLayers,
      retryAttempts,
      duplicateReceptions: rxStats.duplicateCount,
      expiredLayers,
      packetLossCount,
      ackLossCount,
      abortedDueToWindowClose,
    },
  };
}

function buildDeliveryTimeline(
  trace: NetworkTrace,
  fifo: SingleRunResult,
  windowwise: SingleRunResult
): TimelinePoint[] {
  const openTicks = new Set<number>();
  for (const w of trace.windows) {
    for (let t = w.startTick; t <= w.endTick; t++) {
      openTicks.add(t);
    }
  }

  const points: TimelinePoint[] = [];
  const step = Math.max(1, Math.floor(trace.config.durationTicks / 40));

  for (let tick = 0; tick <= trace.config.durationTicks; tick += step) {
    const fifoAccepted = fifo.layers.filter(
      (l) => l.receiverAcceptedAt !== undefined && l.receiverAcceptedAt <= tick
    );
    const wwAccepted = windowwise.layers.filter(
      (l) => l.receiverAcceptedAt !== undefined && l.receiverAcceptedAt <= tick
    );

    points.push({
      tick,
      fifoCriticalDelivered: fifoAccepted.filter(
        (l) => l.isCritical && (l.receiverAcceptedAt ?? Infinity) <= l.deadlineAt
      ).length,
      windowwiseCriticalDelivered: wwAccepted.filter(
        (l) => l.isCritical && (l.receiverAcceptedAt ?? Infinity) <= l.deadlineAt
      ).length,
      fifoUsefulValue: Number(fifoAccepted.reduce((s, l) => s + l.usefulValue, 0).toFixed(1)),
      windowwiseUsefulValue: Number(wwAccepted.reduce((s, l) => s + l.usefulValue, 0).toFixed(1)),
      windowOpen: openTicks.has(tick) ? 1 : 0,
    });
  }

  return points;
}

function buildHonestExplanation(
  fifo: SimulationMetrics,
  ww: SimulationMetrics
): string[] {
  const lines: string[] = [];

  if (ww.criticalDeliveryRatePct > fifo.criticalDeliveryRatePct) {
    lines.push(
      `WINDOWWISE delivered ${ww.criticalDeliveryRatePct}% of critical layers before deadline (${ww.criticalDeliveredOnTime}/${ww.totalCriticalLayers}) versus ${fifo.criticalDeliveryRatePct}% for FIFO (${fifo.criticalDeliveredOnTime}/${fifo.totalCriticalLayers}), because emergency overrides and compact Layer 1 packets preempted older routine telemetry.`
    );
  } else if (ww.criticalDeliveryRatePct < fifo.criticalDeliveryRatePct) {
    lines.push(
      `FIFO delivered more critical layers on time (${fifo.criticalDeliveryRatePct}% vs ${ww.criticalDeliveryRatePct}%) under this specific trace and loss pattern—likely due to higher capacity availability or favorable packet-loss alignment on FIFO's arrival order.`
    );
  } else {
    lines.push(
      `Both schedulers achieved the same on-time critical delivery rate (${ww.criticalDeliveryRatePct}%) on this trace, indicating available window capacity was sufficient (or similarly constrained) for both ordering strategies.`
    );
  }

  if (ww.timeToFirstCriticalTicks !== null && fifo.timeToFirstCriticalTicks !== null) {
    const diff = fifo.timeToFirstCriticalTicks - ww.timeToFirstCriticalTicks;
    if (diff > 0) {
      lines.push(
        `First critical layer reached the receiver ${diff} tick(s) sooner under WINDOWWISE (${ww.timeToFirstCriticalTicks} ticks vs ${fifo.timeToFirstCriticalTicks} ticks for FIFO).`
      );
    } else if (diff < 0) {
      lines.push(
        `FIFO delivered the first critical layer ${Math.abs(diff)} tick(s) earlier (${fifo.timeToFirstCriticalTicks} vs ${ww.timeToFirstCriticalTicks} ticks).`
      );
    } else {
      lines.push(
        `Both algorithms delivered the first critical layer in ${ww.timeToFirstCriticalTicks} ticks.`
      );
    }
  } else if (ww.timeToFirstCriticalTicks !== null && fifo.timeToFirstCriticalTicks === null) {
    lines.push(
      `WINDOWWISE delivered its first critical layer in ${ww.timeToFirstCriticalTicks} ticks, while FIFO failed to deliver any critical layer within its deadline.`
    );
  }

  if (ww.averageFreshnessAgeTicks !== null && fifo.averageFreshnessAgeTicks !== null) {
    if (ww.averageFreshnessAgeTicks < fifo.averageFreshnessAgeTicks) {
      lines.push(
        `Received layers under WINDOWWISE averaged ${ww.averageFreshnessAgeTicks} ticks of age at reception (fresher than FIFO's ${fifo.averageFreshnessAgeTicks} ticks).`
      );
    } else if (ww.averageFreshnessAgeTicks > fifo.averageFreshnessAgeTicks) {
      lines.push(
        `FIFO had lower average reception age (${fifo.averageFreshnessAgeTicks} ticks vs ${ww.averageFreshnessAgeTicks} ticks) because WINDOWWISE retained and delivered older backlog layers after emergencies cleared.`
      );
    }
  }

  lines.push(
    `Useful information value received: WINDOWWISE ${ww.usefulInformationScore} (${ww.usefulLayersReceived} layers, ${ww.usefulBytesTransmitted}B) vs FIFO ${fifo.usefulInformationScore} (${fifo.usefulLayersReceived} layers, ${fifo.usefulBytesTransmitted}B). Retries: ${ww.retryAttempts} vs ${fifo.retryAttempts}; Duplicate receptions: ${ww.duplicateReceptions} vs ${fifo.duplicateReceptions}.`
  );

  return lines;
}

/**
 * Runs a complete deterministic comparison of FIFO vs WINDOWWISE on one shared trace.
 */
export async function runComparisonSimulation(
  config: SimulationConfig,
  weights: PriorityWeights = DEFAULT_PRIORITY_WEIGHTS
): Promise<ComparisonSimulationResult> {
  const trace = await generateSharedNetworkTrace(config);
  const fifo = await runSchedulerOnTrace(trace, 'FIFO', weights);
  const windowwise = await runSchedulerOnTrace(trace, 'WINDOWWISE', weights);
  const timeline = buildDeliveryTimeline(trace, fifo, windowwise);
  const explanation = buildHonestExplanation(fifo.metrics, windowwise.metrics);

  return {
    trace,
    fifo,
    windowwise,
    timeline,
    explanation,
  };
}
