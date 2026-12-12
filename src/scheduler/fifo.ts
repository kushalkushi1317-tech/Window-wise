import type { QueuedLayer } from '../protocol/types.ts';
import type { SchedulerSelectionResult } from './priority.ts';

/**
 * Traditional FIFO (First In, First Out) baseline scheduler.
 * Shares the exact same expiry, retry-exhaustion, backoff, and atomic window-fit rules
 * as WINDOWWISE so comparisons are strictly fair.
 */
export function selectNextFifoLayer(
  queue: QueuedLayer[],
  now: number,
  remainingWindowBytes: number
): SchedulerSelectionResult {
  const expiredIds: string[] = [];
  const exhaustedIds: string[] = [];
  const skippedTooLargeIds: string[] = [];
  const ready: QueuedLayer[] = [];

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

    ready.push(layer);
  }

  if (ready.length === 0) {
    return {
      selected: null,
      expiredIds,
      exhaustedIds,
      skippedTooLargeIds,
      reason: 'FIFO queue has no ready layers.',
    };
  }

  // Strict arrival order (oldest message first, then layer/sequence order)
  ready.sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.sequenceNumber - b.sequenceNumber;
  });

  const head = ready[0];
  if (head.encodedSize > remainingWindowBytes) {
    skippedTooLargeIds.push(head.id);
    return {
      selected: null,
      expiredIds,
      exhaustedIds,
      skippedTooLargeIds,
      reason: `FIFO head-of-line ${head.incidentId} L${head.layerId} (${head.encodedSize}B) exceeds remaining ${remainingWindowBytes}B capacity.`,
    };
  }

  return {
    selected: head,
    expiredIds,
    exhaustedIds,
    skippedTooLargeIds,
    reason: `FIFO selected oldest ready layer ${head.incidentId} L${head.layerId} (created t=${head.createdAt}, ${head.encodedSize}B).`,
  };
}
