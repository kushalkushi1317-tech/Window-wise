export const PROTOCOL_VERSION = 1;

export type OperatingMode = 'SIMULATION' | 'LIVE';
export type SchedulerType = 'FIFO' | 'WINDOWWISE';
export type DeviceRole = 'SENDER' | 'RECEIVER';

export type MessageCategory =
  | 'MEDICAL'
  | 'DANGER'
  | 'LOST'
  | 'TRAPPED'
  | 'SENSOR_ALERT'
  | 'SYSTEM_STATUS';

export type SeverityLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type LayerNumber = 1 | 2 | 3;

export type DeliveryState =
  | 'QUEUED'
  | 'TRANSMITTING'
  | 'RECEIVED'
  | 'ACK_PENDING'
  | 'ACKNOWLEDGED'
  | 'RETRY_PENDING'
  | 'REJECTED';

export type IncidentStatus = 'PARTIAL' | 'COMPLETE';

export type ProtocolErrorCode =
  | 'UNSUPPORTED_PROTOCOL_VERSION'
  | 'INVALID_PACKET_FORMAT'
  | 'PAYLOAD_LENGTH_MISMATCH'
  | 'INVALID_SEQUENCE_NUMBER'
  | 'DECRYPTION_OR_AUTH_FAILED'
  | 'REPLAY_PACKET_REJECTED'
  | 'DUPLICATE_PACKET_DETECTED'
  | 'ACK_AUTH_FAILED'
  | 'PACKET_EXCEEDS_WINDOW'
  | 'MESSAGE_EXPIRED'
  | 'RETRY_EXHAUSTED'
  | 'PAIRING_NOT_CONFIRMED';

export interface Layer1Payload {
  protocolVersion: number;
  messageId: string;
  incidentId: string;
  deviceId: string;
  senderId: string;
  category: MessageCategory;
  severity: SeverityLevel;
  urgency: number; // 0..1
  sequenceNumber: number;
  layerId: 1;
  createdAt: number;
  simulated: boolean;
}

export interface Layer2Payload {
  incidentId: string;
  messageId: string;
  category: MessageCategory;
  summary: string;
  coordinates?: { lat: number; lon: number; label?: string };
  waterLevelMeters?: number;
  rateOfRiseMPerHr?: number;
  temperatureC?: number;
  alertLevel?: 'NORMAL' | 'WATCH' | 'WARNING' | 'CRITICAL';
  sensorId?: string;
  heartRateBpm?: number;
  victimsCount?: number;
  immediateHazard?: string;
  simulated: boolean;
}

export interface Layer3Payload {
  incidentId: string;
  messageId: string;
  batteryPercent: number;
  signalDbm: number;
  sensorTrend?: string;
  deviceDiagnostics: string;
  timestampIso: string;
  additionalContext: string;
  simulated: boolean;
}

export type LayerPayload = Layer1Payload | Layer2Payload | Layer3Payload;

/**
 * Structured wire packet encoded via CBOR.
 * AES-GCM encrypts the CBOR-encoded layer payload using metadata as AAD.
 */
export interface WirePacket {
  v: number;           // Protocol version
  mid: string;         // Message ID
  iid: string;         // Incident ID
  did: string;         // Device ID
  lid: LayerNumber;    // Layer ID (1, 2, or 3)
  seq: number;         // Strictly increasing sequence number per device
  len: number;         // Encrypted payload byte length
  nonce: Uint8Array;   // Unique 12-byte AES-GCM IV
  ct: Uint8Array;      // Encrypted ciphertext bytes
  tag: Uint8Array;     // 16-byte AES-GCM authentication tag
}

export interface AuthenticatedAck {
  v: number;
  mid: string;
  iid: string;
  did: string;
  lid: LayerNumber;
  seq: number;
  receiverId: string;
  status: 'ACCEPTED' | 'DUPLICATE';
  receivedAt: number;
  mac: Uint8Array; // 32-byte HMAC-SHA-256
}

export interface PriorityBreakdown {
  totalScore: number;
  urgencyScore: number;
  severityScore: number;
  importanceScore: number;
  freshnessScore: number;
  deadlineScore: number;
  agingBoost: number;
  sizeEfficiency: number;
  emergencyOverride: boolean;
  reason: string;
}

export interface QueuedLayer {
  id: string; // `${messageId}-L${layerId}`
  messageId: string;
  incidentId: string;
  deviceId: string;
  senderId: string;
  category: MessageCategory;
  severity: SeverityLevel;
  urgency: number;         // 0..1
  importance: number;      // 0..1
  layerId: LayerNumber;
  sequenceNumber: number;
  createdAt: number;       // simulation tick or epoch ms
  deadlineAt: number;      // simulation tick or epoch ms
  emergencyOverride: boolean;
  isCritical: boolean;
  usefulValue: number;     // weighted information value for metrics
  payload: LayerPayload;
  encodedBytes: Uint8Array;
  encodedSize: number;
  packet: WirePacket;
  state: DeliveryState;
  attempts: number;
  maxRetries: number;
  lastAttemptAt?: number;
  nextRetryAt?: number;
  serverReceivedAt?: number;
  receiverAcceptedAt?: number;
  ackVerifiedAt?: number;
  lastError?: string;
  priority?: PriorityBreakdown;
  simulated: boolean;
}

export interface ReceivedLayerRecord {
  layerId: LayerNumber;
  messageId: string;
  sequenceNumber: number;
  receivedAt: number;
  encodedSize: number;
  nonceHex: string;
  aadVerified: boolean;
  decrypted: boolean;
  payload: LayerPayload;
  ackStatus: 'SENT' | 'PENDING' | 'FAILED';
}

export interface ReceivedIncident {
  incidentId: string;
  deviceId: string;
  senderId?: string;
  category?: MessageCategory;
  severity?: SeverityLevel;
  status: IncidentStatus;
  layers: Partial<Record<LayerNumber, ReceivedLayerRecord>>;
  missingLayers: LayerNumber[];
  firstReceivedAt: number;
  lastUpdatedAt: number;
  simulated: boolean;
}

export interface ReceiverEventLog {
  id: string;
  timestamp: number;
  type:
    | 'PACKET_RECEIVED'
    | 'DECRYPTED_VALID'
    | 'DUPLICATE_PACKET'
    | 'REPLAY_REJECTED'
    | 'VALIDATION_REJECTED'
    | 'ACK_SENT'
    | 'INCIDENT_UPDATED';
  incidentId?: string;
  messageId?: string;
  layerId?: LayerNumber;
  sequenceNumber?: number;
  detail: string;
  errorCode?: ProtocolErrorCode;
  simulated: boolean;
}
