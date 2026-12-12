import {
  base64ToBytes,
  bytesToBase64,
  decodeAck,
  encodeAck,
} from '../protocol/cbor.ts';
import {
  deriveSessionKeys,
  generateEcdhKeyPair,
  verifyAuthenticatedAck,
  type EphemeralIdentity,
  type SessionCryptoContext,
} from '../protocol/crypto.ts';
import { buildThreeLayerMessage } from '../protocol/layers.ts';
import { ReceiverEngine } from '../protocol/receiverEngine.ts';
import type {
  DeviceRole,
  Layer2Payload,
  Layer3Payload,
  MessageCategory,
  QueuedLayer,
  ReceivedIncident,
  ReceiverEventLog,
  SchedulerType,
  SeverityLevel,
} from '../protocol/types.ts';
import { selectNextFifoLayer } from '../scheduler/fifo.ts';
import { selectNextWindowwiseLayer } from '../scheduler/priority.ts';

export type ConnectionStatus =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'ERROR';

export interface LiveLogEntry {
  id: string;
  timestamp: number;
  level: 'INFO' | 'SUCCESS' | 'WARN' | 'ERROR';
  source: 'TRANSPORT' | 'PAIRING' | 'WINDOW' | 'SENDER' | 'RECEIVER';
  message: string;
}

export interface LiveWindowState {
  isOpen: boolean;
  durationSec: number;
  capacityBytes: number;
  remainingBytes: number;
  bandwidthBytesPerSec: number;
  openedAt: number | null;
  closesAt: number | null;
}

export interface LiveStats {
  packetsTransmitted: number;
  serverReceipts: number;
  authenticatedAcks: number;
  retriesSent: number;
  packetsReceived: number;
  duplicatesHandled: number;
  replaysRejected: number;
  validationFailures: number;
  bytesTransmitted: number;
}

export interface LiveSessionState {
  deviceId: string;
  role: DeviceRole;
  wsUrl: string;
  connectionStatus: ConnectionStatus;
  reconnectAttempt: number;
  connectedDevicesOnServer: number;
  lastError: string | null;

  // Pairing & Cryptography (never exposes private or session key bytes!)
  sessionId: string | null;
  pairingCode: string | null;
  peerDeviceId: string | null;
  peerOnline: boolean;
  fingerprint: string | null;
  fingerprintHex: string | null;
  localConfirmed: boolean;
  peerConfirmed: boolean;
  fullyPaired: boolean;

  // Sender controls & state
  scheduler: SchedulerType;
  windowState: LiveWindowState;
  senderQueue: QueuedLayer[];
  nextSequenceNumber: number;

  // Receiver state
  receiverIncidents: ReceivedIncident[];
  receiverLogs: ReceiverEventLog[];

  // Strictly separated live telemetry
  stats: LiveStats;
  activityLog: LiveLogEntry[];
}

interface PersistedPendingDraft {
  id: string;
  messageId: string;
  incidentId: string;
  deviceId: string;
  senderId: string;
  category: MessageCategory;
  severity: SeverityLevel;
  urgency: number;
  importance: number;
  layerId: 1 | 2 | 3;
  sequenceNumber: number;
  createdAt: number;
  deadlineAt: number;
  emergencyOverride: boolean;
  isCritical: boolean;
  usefulValue: number;
  payload: QueuedLayer['payload'];
  state: QueuedLayer['state'];
  attempts: number;
  maxRetries: number;
}

const STORAGE_DEVICE_KEY = 'windowwise_live_device_id_v1';
const STORAGE_PENDING_KEY = 'windowwise_live_pending_drafts_v1';
const ACK_TIMEOUT_MS = 6000;

export function getDefaultWsUrl(): string {
  const configured = import.meta.env.VITE_WSS_URL as string | undefined;
  if (configured && configured.trim().length > 0) {
    return configured.trim();
  }
  if (typeof window !== 'undefined' && window.location) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }
  return 'ws://localhost:3000/ws';
}

export function validateWebSocketUrl(url: string): { valid: boolean; reason?: string } {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return { valid: false, reason: 'WebSocket URL must start with ws:// or wss://' };
    }
    if (!parsed.hostname) {
      return { valid: false, reason: 'WebSocket URL must contain a valid hostname or LAN IPv4 address' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Invalid WebSocket URL format (example: ws://192.168.1.10:3000/ws or wss://host/ws)' };
  }
}

function loadOrCreateDeviceId(): string {
  try {
    const saved = localStorage.getItem(STORAGE_DEVICE_KEY);
    if (saved && /^[A-Za-z0-9_-]{4,64}$/.test(saved)) return saved;
    const id = `WW-DEV-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    localStorage.setItem(STORAGE_DEVICE_KEY, id);
    return id;
  } catch {
    return `WW-DEV-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  }
}

export class LiveDeviceClient {
  private ws: WebSocket | null = null;
  private identity: EphemeralIdentity | null = null;
  private cryptoCtx: SessionCryptoContext | null = null;
  private receiverEngine: ReceiverEngine;
  private listeners = new Set<(state: LiveSessionState) => void>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private windowTimer: ReturnType<typeof setInterval> | null = null;
  private ackCheckTimer: ReturnType<typeof setInterval> | null = null;
  private manualDisconnect = false;
  private logSeq = 0;

  private state: LiveSessionState;

  constructor() {
    const deviceId = loadOrCreateDeviceId();
    this.receiverEngine = new ReceiverEngine(deviceId, false);
    this.state = {
      deviceId,
      role: 'SENDER',
      wsUrl: getDefaultWsUrl(),
      connectionStatus: 'DISCONNECTED',
      reconnectAttempt: 0,
      connectedDevicesOnServer: 0,
      lastError: null,
      sessionId: null,
      pairingCode: null,
      peerDeviceId: null,
      peerOnline: false,
      fingerprint: null,
      fingerprintHex: null,
      localConfirmed: false,
      peerConfirmed: false,
      fullyPaired: false,
      scheduler: 'WINDOWWISE',
      windowState: {
        isOpen: false,
        durationSec: 12,
        capacityBytes: 900,
        remainingBytes: 900,
        bandwidthBytesPerSec: 320,
        openedAt: null,
        closesAt: null,
      },
      senderQueue: [],
      nextSequenceNumber: 1,
      receiverIncidents: [],
      receiverLogs: [],
      stats: {
        packetsTransmitted: 0,
        serverReceipts: 0,
        authenticatedAcks: 0,
        retriesSent: 0,
        packetsReceived: 0,
        duplicatesHandled: 0,
        replaysRejected: 0,
        validationFailures: 0,
        bytesTransmitted: 0,
      },
      activityLog: [],
    };
    this.startAckWatchdog();
  }

  subscribe(listener: (state: LiveSessionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): LiveSessionState {
    return {
      ...this.state,
      windowState: { ...this.state.windowState },
      senderQueue: [...this.state.senderQueue],
      receiverIncidents: [...this.state.receiverIncidents],
      receiverLogs: [...this.state.receiverLogs],
      stats: { ...this.state.stats },
      activityLog: [...this.state.activityLog],
    };
  }

  private emit() {
    const snapshot = this.getState();
    for (const l of this.listeners) {
      l(snapshot);
    }
  }

  private log(
    level: LiveLogEntry['level'],
    source: LiveLogEntry['source'],
    message: string
  ) {
    this.logSeq += 1;
    this.state.activityLog.unshift({
      id: `live-log-${this.logSeq}`,
      timestamp: Date.now(),
      level,
      source,
      message,
    });
    if (this.state.activityLog.length > 200) {
      this.state.activityLog.length = 200;
    }
  }

  setRole(role: DeviceRole) {
    if (this.state.role === role) return;
    this.state.role = role;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendWs({
        type: 'REGISTER',
        deviceId: this.state.deviceId,
        role,
        sessionId: this.state.sessionId ?? undefined,
      });
    }
    this.log('INFO', 'TRANSPORT', `Switched live device role to ${role}.`);
    this.emit();
  }

  setDeviceId(newId: string) {
    const clean = newId.trim().replace(/[^A-Za-z0-9_-]/g, '');
    if (clean.length < 3) return;
    this.state.deviceId = clean;
    this.receiverEngine = new ReceiverEngine(clean, false);
    try {
      localStorage.setItem(STORAGE_DEVICE_KEY, clean);
    } catch {
      // ignore storage errors
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendWs({
        type: 'REGISTER',
        deviceId: clean,
        role: this.state.role,
        sessionId: this.state.sessionId ?? undefined,
      });
    }
    this.emit();
  }

  setWsUrl(url: string) {
    this.state.wsUrl = url;
    this.emit();
  }

  setScheduler(scheduler: SchedulerType) {
    this.state.scheduler = scheduler;
    this.log('INFO', 'WINDOW', `Live sender scheduler set to ${scheduler}.`);
    this.emit();
  }

  updateWindowConfig(cfg: Partial<Pick<LiveWindowState, 'durationSec' | 'capacityBytes' | 'bandwidthBytesPerSec'>>) {
    this.state.windowState = {
      ...this.state.windowState,
      ...cfg,
      remainingBytes: this.state.windowState.isOpen
        ? Math.min(this.state.windowState.remainingBytes, cfg.capacityBytes ?? this.state.windowState.capacityBytes)
        : cfg.capacityBytes ?? this.state.windowState.capacityBytes,
    };
    this.emit();
  }

  connect(overrideUrl?: string) {
    const targetUrl = (overrideUrl ?? this.state.wsUrl).trim();
    const check = validateWebSocketUrl(targetUrl);
    if (!check.valid) {
      this.state.connectionStatus = 'ERROR';
      this.state.lastError = check.reason ?? 'Invalid WebSocket URL';
      this.log('ERROR', 'TRANSPORT', this.state.lastError);
      this.emit();
      return;
    }

    this.state.wsUrl = targetUrl;
    this.manualDisconnect = false;
    this.clearReconnectTimer();

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    this.state.connectionStatus =
      this.state.reconnectAttempt > 0 ? 'RECONNECTING' : 'CONNECTING';
    this.state.lastError = null;
    this.log('INFO', 'TRANSPORT', `Opening real WebSocket connection to ${targetUrl}...`);
    this.emit();

    try {
      const socket = new WebSocket(targetUrl);
      this.ws = socket;

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.state.connectionStatus = 'CONNECTED';
        this.state.reconnectAttempt = 0;
        this.state.lastError = null;
        this.log('SUCCESS', 'TRANSPORT', `WebSocket connected to ${targetUrl}. Registering ${this.state.deviceId}...`);
        this.sendWs({
          type: 'REGISTER',
          deviceId: this.state.deviceId,
          role: this.state.role,
          sessionId: this.state.sessionId ?? undefined,
        });
        this.emit();
      };

      socket.onmessage = (ev) => {
        if (this.ws !== socket) return;
        void this.handleServerMessage(String(ev.data));
      };

      socket.onerror = () => {
        if (this.ws !== socket) return;
        this.state.lastError = `Unable to reach WebSocket relay at ${targetUrl}. Check server status, LAN IP, or firewall.`;
        this.log('ERROR', 'TRANSPORT', this.state.lastError);
        this.emit();
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.ws = null;
        if (this.manualDisconnect) {
          this.state.connectionStatus = 'DISCONNECTED';
          this.log('WARN', 'TRANSPORT', 'Disconnected from relay server by user. Pending layers remain preserved.');
          this.emit();
          return;
        }
        // Real WebSocket transport disconnect (distinct from application-level window closure!)
        this.scheduleBoundedReconnect();
      };
    } catch (err) {
      this.state.connectionStatus = 'ERROR';
      this.state.lastError = err instanceof Error ? err.message : 'WebSocket initialization failed';
      this.log('ERROR', 'TRANSPORT', this.state.lastError);
      this.emit();
    }
  }

  disconnect() {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.closeTransmissionWindow('Disconnected from WebSocket server');
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.state.connectionStatus = 'DISCONNECTED';
    this.emit();
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleBoundedReconnect() {
    if (this.state.reconnectAttempt >= 6) {
      this.state.connectionStatus = 'ERROR';
      this.state.lastError = 'Server unavailable after 6 reconnection attempts. Click Connect to retry manually.';
      this.log('ERROR', 'TRANSPORT', this.state.lastError);
      this.emit();
      return;
    }
    this.state.reconnectAttempt += 1;
    const delayMs = Math.min(16000, 1000 * 2 ** (this.state.reconnectAttempt - 1));
    this.state.connectionStatus = 'RECONNECTING';
    this.log(
      'WARN',
      'TRANSPORT',
      `WebSocket connection lost. Bounded exponential backoff attempt #${this.state.reconnectAttempt} in ${(delayMs / 1000).toFixed(1)}s...`
    );
    this.emit();

    this.reconnectTimer = setTimeout(() => {
      if (!this.manualDisconnect) {
        this.connect();
      }
    }, delayMs);
  }

  private sendWs(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  /**
   * Sender: generates ephemeral ECDH P-256 keypair in memory and requests a pairing session.
   */
  async createPairingSession() {
    if (this.state.connectionStatus !== 'CONNECTED') {
      this.state.lastError = 'Connect to the WebSocket relay server before creating a pairing session.';
      this.log('ERROR', 'PAIRING', this.state.lastError);
      this.emit();
      return;
    }
    this.identity = await generateEcdhKeyPair();
    this.cryptoCtx = null;
    this.state.localConfirmed = false;
    this.state.peerConfirmed = false;
    this.state.fullyPaired = false;
    this.state.fingerprint = null;
    this.state.fingerprintHex = null;
    this.state.peerDeviceId = null;

    this.sendWs({
      type: 'CREATE_PAIRING',
      senderPublicKey: this.identity.publicKeyBase64,
    });
    this.log('INFO', 'PAIRING', 'Generated ephemeral ECDH P-256 keypair in memory. Creating pairing session...');
    this.emit();
  }

  /**
   * Receiver: generates ephemeral ECDH P-256 keypair and joins an existing pairing code.
   */
  async joinPairingSession(code: string) {
    const clean = code.trim().toUpperCase();
    if (clean.length < 6) {
      this.state.lastError = 'Enter a valid 6-character pairing code.';
      this.log('ERROR', 'PAIRING', this.state.lastError);
      this.emit();
      return;
    }
    if (this.state.connectionStatus !== 'CONNECTED') {
      this.state.lastError = 'Connect to the WebSocket relay server before joining a pairing session.';
      this.log('ERROR', 'PAIRING', this.state.lastError);
      this.emit();
      return;
    }

    this.identity = await generateEcdhKeyPair();
    this.cryptoCtx = null;
    this.state.localConfirmed = false;
    this.state.peerConfirmed = false;
    this.state.fullyPaired = false;
    this.state.fingerprint = null;
    this.state.fingerprintHex = null;

    this.sendWs({
      type: 'JOIN_PAIRING',
      pairingCode: clean,
      receiverPublicKey: this.identity.publicKeyBase64,
    });
    this.log('INFO', 'PAIRING', `Joining pairing session ${clean} with ephemeral ECDH P-256 public key...`);
    this.emit();
  }

  confirmFingerprintMatch() {
    if (!this.state.sessionId || !this.cryptoCtx) {
      this.state.lastError = 'No active key agreement to confirm.';
      this.emit();
      return;
    }
    this.state.localConfirmed = true;
    this.sendWs({
      type: 'CONFIRM_FINGERPRINT',
      sessionId: this.state.sessionId,
    });
    this.log('SUCCESS', 'PAIRING', `Local user confirmed safety fingerprint (${this.state.fingerprint}).`);
    this.emit();
  }

  rejectFingerprintMismatch() {
    this.cryptoCtx = null;
    this.identity = null;
    this.state.sessionId = null;
    this.state.pairingCode = null;
    this.state.peerDeviceId = null;
    this.state.fingerprint = null;
    this.state.fingerprintHex = null;
    this.state.localConfirmed = false;
    this.state.peerConfirmed = false;
    this.state.fullyPaired = false;
    this.state.lastError = 'FINGERPRINT_MISMATCH: Pairing aborted by user due to unverified safety code.';
    this.log('ERROR', 'PAIRING', this.state.lastError);
    this.emit();
  }

  /**
   * Creates a 3-layer encrypted message on the Sender and enqueues it for the transmission window.
   */
  async enqueueLiveMessage(params: {
    category: MessageCategory;
    severity: SeverityLevel;
    urgency: number;
    deadlineSec: number;
    emergencyOverride: boolean;
    layer2Data: Omit<Layer2Payload, 'incidentId' | 'messageId' | 'category' | 'simulated'>;
    layer3Data: Omit<Layer3Payload, 'incidentId' | 'messageId' | 'simulated'>;
  }) {
    if (!this.cryptoCtx || !this.state.fullyPaired) {
      this.state.lastError = 'Complete pairing and confirm safety fingerprints on both devices before encrypting live messages.';
      this.log('ERROR', 'SENDER', this.state.lastError);
      this.emit();
      return;
    }

    const now = Date.now();
    const shortId = Math.random().toString(36).slice(2, 6).toUpperCase();
    const messageId = `LIVE-MSG-${shortId}`;
    const incidentId = `LIVE-INC-${shortId}`;
    const startSeq = this.state.nextSequenceNumber;
    this.state.nextSequenceNumber += 3;

    const layers = await buildThreeLayerMessage({
      ctx: this.cryptoCtx,
      messageId,
      incidentId,
      deviceId: this.state.deviceId,
      senderId: this.state.deviceId,
      category: params.category,
      severity: params.severity,
      urgency: params.urgency,
      createdAt: now,
      deadlineTicksOrMs: params.deadlineSec * 1000,
      emergencyOverride: params.emergencyOverride,
      startSequenceNumber: startSeq,
      simulated: false,
      layer2Data: params.layer2Data,
      layer3Data: params.layer3Data,
    });

    this.state.senderQueue.push(...layers);
    this.persistPendingDrafts();
    this.log(
      'INFO',
      'SENDER',
      `Encrypted 3 CBOR layers for ${incidentId} (${params.category}/${params.severity}): L1=${layers[0].encodedSize}B, L2=${layers[1].encodedSize}B, L3=${layers[2].encodedSize}B.`
    );
    this.emit();

    // If transmission window is currently open, immediately attempt transmission
    if (this.state.windowState.isOpen) {
      this.flushWindowStep();
    }
  }

  /**
   * Application-level Short Transmission Window controller (distinct from WebSocket connection).
   */
  openTransmissionWindow() {
    if (!this.state.fullyPaired) {
      this.state.lastError = 'Pair and confirm fingerprints before opening a live transmission window.';
      this.log('WARN', 'WINDOW', this.state.lastError);
      this.emit();
      return;
    }
    const now = Date.now();
    this.state.windowState.isOpen = true;
    this.state.windowState.openedAt = now;
    this.state.windowState.closesAt = now + this.state.windowState.durationSec * 1000;
    this.state.windowState.remainingBytes = this.state.windowState.capacityBytes;

    this.log(
      'SUCCESS',
      'WINDOW',
      `Application-level transmission window OPENED (${this.state.windowState.durationSec}s, ${this.state.windowState.capacityBytes}B capacity, ${this.state.windowState.bandwidthBytesPerSec}B/s).`
    );

    if (this.windowTimer) clearInterval(this.windowTimer);
    this.flushWindowStep();
    this.windowTimer = setInterval(() => {
      if (!this.state.windowState.isOpen) {
        if (this.windowTimer) clearInterval(this.windowTimer);
        return;
      }
      if (
        this.state.windowState.closesAt &&
        Date.now() >= this.state.windowState.closesAt
      ) {
        this.closeTransmissionWindow('Configured window duration elapsed');
        return;
      }
      this.flushWindowStep();
    }, 1000);

    this.emit();
  }

  closeTransmissionWindow(reason = 'Closed manually by operator') {
    if (!this.state.windowState.isOpen) return;
    this.state.windowState.isOpen = false;
    this.state.windowState.closesAt = null;
    if (this.windowTimer) {
      clearInterval(this.windowTimer);
      this.windowTimer = null;
    }

    // Any layer still mid-flight without server receipt reverts to RETRY_PENDING
    for (const layer of this.state.senderQueue) {
      if (layer.state === 'TRANSMITTING') {
        layer.state = 'RETRY_PENDING';
        layer.lastError = 'Window closed mid-attempt; entire layer retained for retry.';
      }
    }

    this.log(
      'WARN',
      'WINDOW',
      `Application-level transmission window CLOSED (${reason}). Unacknowledged layers remain pending.`
    );
    this.persistPendingDrafts();
    this.emit();
  }

  /**
   * Sends eligible complete layers that fit both the remaining window capacity and per-second rate.
   */
  flushWindowStep() {
    if (!this.state.windowState.isOpen) return;
    if (this.state.connectionStatus !== 'CONNECTED') {
      this.log('WARN', 'WINDOW', 'Window open, but WebSocket transport is offline. Layers remain queued.');
      this.emit();
      return;
    }
    if (!this.state.sessionId || !this.state.fullyPaired) return;

    const now = Date.now();
    let bytesSentThisStep = 0;
    const rateBudget = this.state.windowState.bandwidthBytesPerSec;

    while (this.state.windowState.remainingBytes > 0 && bytesSentThisStep < rateBudget) {
      const budget = this.state.windowState.remainingBytes;
      const result =
        this.state.scheduler === 'WINDOWWISE'
          ? selectNextWindowwiseLayer(this.state.senderQueue, now, budget)
          : selectNextFifoLayer(this.state.senderQueue, now, budget);

      if (!result.selected) {
        if (result.skippedTooLargeIds.length > 0) {
          this.log('INFO', 'WINDOW', result.reason);
        }
        break;
      }

      const layer = result.selected;
      if (layer.attempts > 0) {
        this.state.stats.retriesSent += 1;
      }
      layer.attempts += 1;
      layer.lastAttemptAt = now;
      layer.state = 'TRANSMITTING';

      const sent = this.sendWs({
        type: 'RELAY_PACKET',
        sessionId: this.state.sessionId,
        packetId: layer.id,
        incidentId: layer.incidentId,
        layerId: layer.layerId,
        sequenceNumber: layer.sequenceNumber,
        cborBase64: bytesToBase64(layer.encodedBytes),
      });

      if (!sent) {
        layer.state = 'RETRY_PENDING';
        layer.lastError = 'WebSocket send failed; layer queued for retry.';
        break;
      }

      bytesSentThisStep += layer.encodedSize;
      this.state.windowState.remainingBytes -= layer.encodedSize;
      this.state.stats.packetsTransmitted += 1;
      this.state.stats.bytesTransmitted += layer.encodedSize;

      this.log(
        'INFO',
        'SENDER',
        `Transmitted ${layer.incidentId} L${layer.layerId} (${layer.encodedSize}B, seq #${layer.sequenceNumber}) via ${this.state.scheduler}. ${result.reason}`
      );
    }

    this.persistPendingDrafts();
    this.emit();
  }

  /**
   * Manually re-transmit a previously sent packet to demonstrate duplicate detection on the receiver.
   */
  retransmitLayerForTest(layerId: string) {
    const layer = this.state.senderQueue.find((l) => l.id === layerId);
    if (!layer || !this.state.sessionId || this.state.connectionStatus !== 'CONNECTED') return;
    this.sendWs({
      type: 'RELAY_PACKET',
      sessionId: this.state.sessionId,
      packetId: layer.id,
      incidentId: layer.incidentId,
      layerId: layer.layerId,
      sequenceNumber: layer.sequenceNumber,
      cborBase64: bytesToBase64(layer.encodedBytes),
    });
    this.state.stats.retriesSent += 1;
    this.log('WARN', 'SENDER', `Re-sent exact packet ${layer.id} (seq #${layer.sequenceNumber}) to verify receiver duplicate handling.`);
    this.emit();
  }

  private startAckWatchdog() {
    this.ackCheckTimer = setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const layer of this.state.senderQueue) {
        if (
          (layer.state === 'ACK_PENDING' || layer.state === 'TRANSMITTING') &&
          layer.lastAttemptAt &&
          now - layer.lastAttemptAt >= ACK_TIMEOUT_MS
        ) {
          if (layer.attempts >= layer.maxRetries) {
            layer.state = 'REJECTED';
            layer.lastError = 'RETRY_EXHAUSTED: No authenticated receiver ACK after max retries.';
            this.log('ERROR', 'SENDER', `${layer.id} exhausted retries without authenticated ACK.`);
          } else {
            layer.state = 'RETRY_PENDING';
            layer.nextRetryAt = now + Math.min(8000, 1000 * 2 ** (layer.attempts - 1));
            layer.lastError = 'ACK_TIMEOUT: Authenticated ACK not received; scheduled for retry.';
            this.log('WARN', 'SENDER', `ACK timeout for ${layer.id} (attempt #${layer.attempts}); moved to RETRY_PENDING.`);
          }
          changed = true;
        }
      }
      if (changed) {
        this.persistPendingDrafts();
        this.emit();
      }
    }, 1500);
  }

  private persistPendingDrafts() {
    try {
      const pending: PersistedPendingDraft[] = this.state.senderQueue
        .filter((l) => l.state !== 'ACKNOWLEDGED' && l.state !== 'REJECTED')
        .map((l) => ({
          id: l.id,
          messageId: l.messageId,
          incidentId: l.incidentId,
          deviceId: l.deviceId,
          senderId: l.senderId,
          category: l.category,
          severity: l.severity,
          urgency: l.urgency,
          importance: l.importance,
          layerId: l.layerId,
          sequenceNumber: l.sequenceNumber,
          createdAt: l.createdAt,
          deadlineAt: l.deadlineAt,
          emergencyOverride: l.emergencyOverride,
          isCritical: l.isCritical,
          usefulValue: l.usefulValue,
          payload: l.payload,
          state: 'RETRY_PENDING',
          attempts: l.attempts,
          maxRetries: l.maxRetries,
        }));
      localStorage.setItem(STORAGE_PENDING_KEY, JSON.stringify(pending));
    } catch {
      // ignore storage quota errors
    }
  }

  getPersistedPendingCount(): number {
    try {
      const raw = localStorage.getItem(STORAGE_PENDING_KEY);
      if (!raw) return 0;
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.length : 0;
    } catch {
      return 0;
    }
  }

  private async handleServerMessage(rawText: string) {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'REGISTERED': {
        this.state.connectedDevicesOnServer = Number(msg.connectedDevices ?? 1);
        this.log('SUCCESS', 'TRANSPORT', `Registered as ${String(msg.deviceId)} (${String(msg.role)}). Active devices on relay: ${this.state.connectedDevicesOnServer}.`);
        this.emit();
        break;
      }

      case 'PAIRING_CREATED': {
        this.state.sessionId = String(msg.sessionId);
        this.state.pairingCode = String(msg.pairingCode);
        this.log('SUCCESS', 'PAIRING', `Pairing session created. Share code ${this.state.pairingCode} with Receiver laptop.`);
        this.emit();
        break;
      }

      case 'PEER_JOINED': {
        this.state.sessionId = String(msg.sessionId);
        this.state.peerDeviceId = String(msg.receiverDeviceId);
        this.state.peerOnline = Boolean(msg.receiverOnline);
        if (this.identity && typeof msg.receiverPublicKey === 'string') {
          try {
            this.cryptoCtx = await deriveSessionKeys({
              sessionId: this.state.sessionId,
              localIdentity: this.identity,
              peerPublicKeyBase64: msg.receiverPublicKey,
            });
            this.state.fingerprint = this.cryptoCtx.fingerprint;
            this.state.fingerprintHex = this.cryptoCtx.fingerprintHex;
            this.log(
              'SUCCESS',
              'PAIRING',
              `Receiver ${this.state.peerDeviceId} joined. Derived ECDH P-256 + HKDF keys. Compare fingerprint: ${this.state.fingerprint}.`
            );
          } catch (err) {
            this.state.lastError = err instanceof Error ? err.message : 'ECDH key agreement failed';
            this.log('ERROR', 'PAIRING', this.state.lastError);
          }
        }
        this.emit();
        break;
      }

      case 'PAIRING_JOINED': {
        this.state.sessionId = String(msg.sessionId);
        this.state.pairingCode = String(msg.pairingCode);
        this.state.peerDeviceId = String(msg.senderDeviceId);
        this.state.peerOnline = Boolean(msg.senderOnline);
        if (this.identity && typeof msg.senderPublicKey === 'string') {
          try {
            this.cryptoCtx = await deriveSessionKeys({
              sessionId: this.state.sessionId,
              localIdentity: this.identity,
              peerPublicKeyBase64: msg.senderPublicKey,
            });
            this.state.fingerprint = this.cryptoCtx.fingerprint;
            this.state.fingerprintHex = this.cryptoCtx.fingerprintHex;
            this.log(
              'SUCCESS',
              'PAIRING',
              `Joined session with Sender ${this.state.peerDeviceId}. Derived ECDH P-256 + HKDF keys. Compare fingerprint: ${this.state.fingerprint}.`
            );
          } catch (err) {
            this.state.lastError = err instanceof Error ? err.message : 'ECDH key agreement failed';
            this.log('ERROR', 'PAIRING', this.state.lastError);
          }
        }
        this.emit();
        break;
      }

      case 'PAIRING_CONFIRMED_STATUS': {
        const isSender = this.state.role === 'SENDER';
        this.state.localConfirmed = isSender
          ? Boolean(msg.senderConfirmed)
          : Boolean(msg.receiverConfirmed);
        this.state.peerConfirmed = isSender
          ? Boolean(msg.receiverConfirmed)
          : Boolean(msg.senderConfirmed);
        this.state.fullyPaired = Boolean(msg.fullyConfirmed);
        if (this.state.fullyPaired) {
          this.log('SUCCESS', 'PAIRING', 'Both devices confirmed safety fingerprint. Encrypted live channel is ready.');
        }
        this.emit();
        break;
      }

      case 'PEER_STATUS': {
        this.state.peerOnline = Boolean(msg.online);
        this.log(
          msg.online ? 'SUCCESS' : 'WARN',
          'TRANSPORT',
          `Paired peer ${String(msg.peerDeviceId)} is now ${msg.online ? 'ONLINE' : 'OFFLINE'}.`
        );
        this.emit();
        break;
      }

      case 'SERVER_RECEIPT': {
        const packetId = String(msg.packetId);
        const layer = this.state.senderQueue.find((l) => l.id === packetId);
        if (layer) {
          layer.serverReceivedAt = Number(msg.serverReceivedAt ?? Date.now());
          if (layer.state !== 'ACKNOWLEDGED') {
            layer.state = 'ACK_PENDING';
          }
          if (msg.buffered) {
            layer.lastError = 'Receiver offline: buffered on relay, awaiting receiver validation & ACK.';
          }
        }
        this.state.stats.serverReceipts += 1;
        this.log(
          msg.buffered ? 'WARN' : 'INFO',
          'SENDER',
          `Server receipt for ${packetId}: ${String(msg.note)}`
        );
        this.emit();
        break;
      }

      case 'INCOMING_PACKET': {
        if (!this.cryptoCtx || !this.state.fullyPaired) {
          this.log('ERROR', 'RECEIVER', 'Rejected incoming packet: pairing fingerprint not confirmed.');
          this.emit();
          return;
        }

        const rawBytes = base64ToBytes(String(msg.cborBase64));
        const res = await this.receiverEngine.processRawPacket(
          rawBytes,
          this.cryptoCtx,
          Date.now()
        );

        const rxStats = this.receiverEngine.getStats();
        this.state.receiverIncidents = this.receiverEngine.getIncidents();
        this.state.receiverLogs = this.receiverEngine.getEventLog();
        this.state.stats.packetsReceived = rxStats.acceptedUniqueCount;
        this.state.stats.duplicatesHandled = rxStats.duplicateCount;
        this.state.stats.replaysRejected = rxStats.replayRejectedCount;
        this.state.stats.validationFailures = rxStats.validationRejectedCount;

        if (res.ack && this.state.sessionId) {
          const ackBytes = encodeAck(res.ack);
          this.sendWs({
            type: 'RELAY_ACK',
            sessionId: this.state.sessionId,
            packetId: String(msg.packetId),
            sequenceNumber: res.ack.seq,
            ackCborBase64: bytesToBase64(ackBytes),
          });
          this.log(
            res.outcome === 'DUPLICATE' ? 'WARN' : 'SUCCESS',
            'RECEIVER',
            `${res.outcome}: ${res.reason}. Sent HMAC-SHA-256 ACK back to sender.`
          );
        } else {
          this.log('ERROR', 'RECEIVER', `REJECTED packet: ${res.reason}`);
        }
        this.emit();
        break;
      }

      case 'INCOMING_ACK': {
        if (!this.cryptoCtx) return;
        try {
          const ackBytes = base64ToBytes(String(msg.ackCborBase64));
          const ack = decodeAck(ackBytes);
          const valid = await verifyAuthenticatedAck(this.cryptoCtx, ack);
          const packetId = String(msg.packetId);
          const layer = this.state.senderQueue.find((l) => l.id === packetId);

          if (!valid) {
            this.log('ERROR', 'SENDER', `Rejected forged/corrupted ACK for ${packetId}: HMAC-SHA-256 verification failed.`);
            if (layer) {
              layer.lastError = 'ACK_AUTH_FAILED: HMAC-SHA-256 mismatch';
            }
            this.emit();
            return;
          }

          if (layer) {
            layer.receiverAcceptedAt = ack.receivedAt;
            layer.ackVerifiedAt = Date.now();
            layer.state = 'ACKNOWLEDGED';
            layer.lastError = undefined;
          }
          this.state.stats.authenticatedAcks += 1;
          this.persistPendingDrafts();
          this.log(
            'SUCCESS',
            'SENDER',
            `Verified HMAC-SHA-256 ACK from ${ack.receiverId} for ${packetId} (status: ${ack.status}). Marked ACKNOWLEDGED.`
          );
          this.emit();
        } catch (err) {
          this.log('ERROR', 'SENDER', `Failed to decode incoming ACK: ${err instanceof Error ? err.message : 'Malformed ACK'}`);
          this.emit();
        }
        break;
      }

      case 'ERROR': {
        const message = `${String(msg.code ?? 'SERVER_ERROR')}: ${String(msg.message ?? 'Unknown error')}`;
        this.state.lastError = message;
        this.log('ERROR', 'TRANSPORT', message);
        this.emit();
        break;
      }
    }
  }

  destroy() {
    this.disconnect();
    if (this.ackCheckTimer) clearInterval(this.ackCheckTimer);
  }
}

export const liveClient = new LiveDeviceClient();
