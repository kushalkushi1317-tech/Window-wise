import type { PriorityBreakdown, QueuedLayer, SeverityLevel } from '../protocol/types.ts';

export interface PriorityWeights {
  urgency: number;
  severity: number;
  importance: number;
  freshness: number;
  deadline: number;
}

export const DEFAULT_PRIORITY_WEIGHTS: PriorityWeights = {
  urgency: 0.25,
  severity: 0.25,
  importance: 0.20,
  freshness: 0.15,
  deadline: 0.15,
};

const SEVERITY_NORM: Record<SeverityLevel, number> = {
  LOW: 0.20,
  MEDIUM: 0.45,
  HIGH: 0.75,
  CRITICAL: 1.0,
};

export interface SchedulerSelectionResult {
  selected: QueuedLayer | null;
  expiredIds: string[];
  exhaustedIds: string[];
  skippedTooLargeIds: string[];
  reason: string;
}

/**
 * Evaluates WINDOWWISE Fresh Priority Transmission (FPT) score for a single layer.
 * Never assumes or predicts when the next window will arrive—optimizes only for the current window.
 */
export function calculateLayerPriority(
  layer: QueuedLayer,
  now: number,
  remainingWindowBytes: number,
  weights: PriorityWeights = DEFAULT_PRIORITY_WEIGHTS
): PriorityBreakdown {
  const ttl = Math.max(1, layer.deadlineAt - layer.createdAt);
  const age = Math.max(0, now - layer.createdAt);
  const remaining = Math.max(0, layer.deadlineAt - now);

  const urgencyScore = Math.min(1, Math.max(0, layer.urgency));
  const severityScore = SEVERITY_NORM[layer.severity];
  const importanceScore = Math.min(1, Math.max(0, layer.importance));

  // Exponential freshness decay: newer measurements have higher operational value
  const freshnessScore = Number(Math.exp(-age / (ttl * 0.65)).toFixed(4));

  // Deadline pressure rises as deadline approaches
  const deadlineScore = Number(Math.min(1, Math.max(0, 1 - remaining / ttl)).toFixed(4));

  // Bounded anti-starvation aging boost for important non-emergency layers (capped at 0.18)
  const agingBoost = Number(
    Math.min(0.18, (age / ttl) * 0.22 * (0.4 + 0.6 * importanceScore)).toFixed(4)
  );

  // Compact-packet efficiency bonus (favors smaller critical layers in tight windows)
  const fitRatio = remainingWindowBytes > 0 ? layer.encodedSize / remainingWindowBytes : 1;
  const sizeEfficiency = Number(Math.max(0, (1 - Math.min(1, fitRatio)) * 0.06).toFixed(4));

  const weightedSum =
    weights.urgency * urgencyScore +
    weights.severity * severityScore +
    weights.importance * importanceScore +
    weights.freshness * freshnessScore +
    weights.deadline * deadlineScore;

  // Emergency override places critical emergency layers in an unconditional top tier (+100)
  // while preserving ordering among emergency layers (e.g., Layer 1 before Layer 2, fresher first).
  const baseScore = weightedSum + agingBoost + sizeEfficiency;
  const totalScore = Number((layer.emergencyOverride ? 100 + baseScore : baseScore).toFixed(4));

  const reasons: string[] = [];
  if (layer.emergencyOverride) {
    reasons.push('Emergency override active');
  }
  reasons.push(`L${layer.layerId} ${layer.severity}`);
  if (freshnessScore >= 0.75) {
    reasons.push(`high freshness (${(freshnessScore * 100).toFixed(0)}%)`);
  }
  if (deadlineScore >= 0.65) {
    reasons.push('deadline pressure');
  }
  if (!layer.emergencyOverride && agingBoost >= 0.08) {
    reasons.push(`aging boost +${agingBoost.toFixed(2)}`);
  }
  reasons.push(`fits ${layer.encodedSize}B / ${remainingWindowBytes}B`);

  return {
    totalScore,
    urgencyScore,
    severityScore,
    importanceScore,
    freshnessScore,
    deadlineScore,
    agingBoost,
    sizeEfficiency,
    emergencyOverride: layer.emergencyOverride,
    reason: reasons.join(' · '),
  };
}

/**
 * WINDOWWISE Fresh Priority Transmission scheduler.
 * 1. Marks expired or retry-exhausted layers as REJECTED.
 * 2. Computes priority for all ready layers (QUEUED / RETRY_PENDING with backoff satisfied).
 * 3. Filters strictly to complete layers that fit in remainingWindowBytes.
 * 4. Selects the highest-priority complete layer.
 */
export function selectNextWindowwiseLayer(
  queue: QueuedLayer[],
  now: number,
  remainingWindowBytes: number,
  weights: PriorityWeights = DEFAULT_PRIORITY_WEIGHTS
): SchedulerSelectionResult {
  const expiredIds: string[] = [];
  const exhaustedIds: string[] = [];
  const skippedTooLargeIds: string[] = [];
  const eligible: QueuedLayer[] = [];

  for (const layer of queue) {
    if (layer.state !== 'QUEUED' && layer.state !== 'RETRY_PENDING') {
      continue;
    }

    if (now > layer.deadlineAt) {
      layer.state = 'REJECTED';
      layer.lastError = 'MESSAGE_EXPIRED: Deadline passed before delivery';
      expiredIds.push(layer.id);
      continue;
    }

    if (layer.attempts >= layer.maxRetries) {
      layer.state = 'REJECTED';
      layer.lastError = `RETRY_EXHAUSTED: Reached max retries (${layer.maxRetries})`;
      exhaustedIds.push(layer.id);
      continue;
    }

    if (layer.nextRetryAt !== undefined && now < layer.nextRetryAt) {
      continue;
    }

    // Recompute priority score whenever conditions change
    layer.priority = calculateLayerPriority(layer, now, remainingWindowBytes, weights);

    if (layer.encodedSize > remainingWindowBytes) {
      skippedTooLargeIds.push(layer.id);
      continue;
    }

    eligible.push(layer);
  }

  if (eligible.length === 0) {
    const reason =
      skippedTooLargeIds.length > 0
        ? `No pending layer fits remaining ${remainingWindowBytes}B capacity (${skippedTooLargeIds.length} queued layer(s) exceed window).`
        : 'No ready layers eligible for transmission.';
    return { selected: null, expiredIds, exhaustedIds, skippedTooLargeIds, reason };
  }

  eligible.sort((a, b) => {
    const scoreDiff = (b.priority?.totalScore ?? 0) - (a.priority?.totalScore ?? 0);
    if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
    if (a.layerId !== b.layerId) return a.layerId - b.layerId;
    return a.sequenceNumber - b.sequenceNumber;
  });

  const winner = eligible[0];
  return {
    selected: winner,
    expiredIds,
    exhaustedIds,
    skippedTooLargeIds,
    reason: `Selected ${winner.incidentId} L${winner.layerId} (score ${winner.priority?.totalScore.toFixed(2)}): ${winner.priority?.reason}`,
  };
}
