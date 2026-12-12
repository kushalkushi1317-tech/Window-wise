import { encryptLayerPacket, type SessionCryptoContext } from './crypto.ts';
import {
  PROTOCOL_VERSION,
  type Layer1Payload,
  type Layer2Payload,
  type Layer3Payload,
  type MessageCategory,
  type QueuedLayer,
  type SeverityLevel,
} from './types.ts';

export interface BuildLayeredMessageInput {
  ctx: SessionCryptoContext;
  messageId: string;
  incidentId: string;
  deviceId: string;
  senderId: string;
  category: MessageCategory;
  severity: SeverityLevel;
  urgency: number; // 0..1
  createdAt: number;
  deadlineTicksOrMs: number;
  emergencyOverride?: boolean;
  startSequenceNumber: number;
  simulated: boolean;
  layer2Data: Omit<Layer2Payload, 'incidentId' | 'messageId' | 'category' | 'simulated'>;
  layer3Data: Omit<Layer3Payload, 'incidentId' | 'messageId' | 'simulated'>;
}

const SEVERITY_VALUE: Record<SeverityLevel, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3.5,
  CRITICAL: 5,
};

/**
 * Generates three independently encodable, independently encrypted atomic layers
 * for a single WINDOWWISE incident message.
 */
export async function buildThreeLayerMessage(
  input: BuildLayeredMessageInput
): Promise<QueuedLayer[]> {
  const isCritical =
    input.severity === 'CRITICAL' ||
    input.emergencyOverride === true ||
    input.category === 'MEDICAL' ||
    input.category === 'TRAPPED' ||
    input.category === 'DANGER';

  const layer1Payload: Layer1Payload = {
    protocolVersion: PROTOCOL_VERSION,
    messageId: input.messageId,
    incidentId: input.incidentId,
    deviceId: input.deviceId,
    senderId: input.senderId,
    category: input.category,
    severity: input.severity,
    urgency: input.urgency,
    sequenceNumber: input.startSequenceNumber,
    layerId: 1,
    createdAt: input.createdAt,
    simulated: input.simulated,
  };

  const layer2Payload: Layer2Payload = {
    incidentId: input.incidentId,
    messageId: input.messageId,
    category: input.category,
    simulated: input.simulated,
    ...input.layer2Data,
  };

  const layer3Payload: Layer3Payload = {
    incidentId: input.incidentId,
    messageId: input.messageId,
    simulated: input.simulated,
    ...input.layer3Data,
  };

  const enc1 = await encryptLayerPacket({
    ctx: input.ctx,
    messageId: input.messageId,
    incidentId: input.incidentId,
    deviceId: input.deviceId,
    layerId: 1,
    sequenceNumber: input.startSequenceNumber,
    payload: layer1Payload,
  });

  const enc2 = await encryptLayerPacket({
    ctx: input.ctx,
    messageId: input.messageId,
    incidentId: input.incidentId,
    deviceId: input.deviceId,
    layerId: 2,
    sequenceNumber: input.startSequenceNumber + 1,
    payload: layer2Payload,
  });

  const enc3 = await encryptLayerPacket({
    ctx: input.ctx,
    messageId: input.messageId,
    incidentId: input.incidentId,
    deviceId: input.deviceId,
    layerId: 3,
    sequenceNumber: input.startSequenceNumber + 2,
    payload: layer3Payload,
  });

  const baseSeverityVal = SEVERITY_VALUE[input.severity];
  const emergencyL1 = Boolean(input.emergencyOverride) || input.severity === 'CRITICAL';
  const emergencyL2 = Boolean(input.emergencyOverride) && input.severity === 'CRITICAL';

  const makeLayer = (
    layerId: 1 | 2 | 3,
    seq: number,
    payload: Layer1Payload | Layer2Payload | Layer3Payload,
    encoded: { packet: QueuedLayer['packet']; encodedBytes: Uint8Array },
    importance: number,
    urgencyFactor: number,
    emergencyOverride: boolean,
    usefulMultiplier: number,
    deadlineMultiplier: number
  ): QueuedLayer => ({
    id: `${input.messageId}-L${layerId}`,
    messageId: input.messageId,
    incidentId: input.incidentId,
    deviceId: input.deviceId,
    senderId: input.senderId,
    category: input.category,
    severity: input.severity,
    urgency: Math.min(1, Math.max(0.05, Number((input.urgency * urgencyFactor).toFixed(3)))),
    importance,
    layerId,
    sequenceNumber: seq,
    createdAt: input.createdAt,
    deadlineAt: input.createdAt + Math.round(input.deadlineTicksOrMs * deadlineMultiplier),
    emergencyOverride,
    isCritical: isCritical && layerId <= 2,
    usefulValue: Number((baseSeverityVal * usefulMultiplier).toFixed(2)),
    payload,
    encodedBytes: encoded.encodedBytes,
    encodedSize: encoded.encodedBytes.byteLength,
    packet: encoded.packet,
    state: 'QUEUED',
    attempts: 0,
    maxRetries: 5,
    simulated: input.simulated,
  });

  return [
    makeLayer(1, input.startSequenceNumber, layer1Payload, enc1, 1.0, 1.0, emergencyL1, 1.0, 1.0),
    makeLayer(2, input.startSequenceNumber + 1, layer2Payload, enc2, 0.85, 0.92, emergencyL2, 0.85, 1.2),
    makeLayer(3, input.startSequenceNumber + 2, layer3Payload, enc3, 0.35, 0.45, false, 0.35, 2.0),
  ];
}
