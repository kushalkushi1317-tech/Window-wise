import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import { RelayStore } from './db.ts';

const MAX_FRAME_BYTES = 64 * 1024;

const RegisterSchema = z.object({
  type: z.literal('REGISTER'),
  deviceId: z.string().min(3).max(64).regex(/^[A-Za-z0-9_-]+$/),
  role: z.enum(['SENDER', 'RECEIVER']),
  sessionId: z.string().min(4).max(64).optional(),
});

const CreatePairingSchema = z.object({
  type: z.literal('CREATE_PAIRING'),
  senderPublicKey: z.string().min(40).max(256),
});

const JoinPairingSchema = z.object({
  type: z.literal('JOIN_PAIRING'),
  pairingCode: z.string().trim().min(6).max(12),
  receiverPublicKey: z.string().min(40).max(256),
});

const ConfirmFingerprintSchema = z.object({
  type: z.literal('CONFIRM_FINGERPRINT'),
  sessionId: z.string().min(4).max(64),
});

const RelayPacketSchema = z.object({
  type: z.literal('RELAY_PACKET'),
  sessionId: z.string().min(4).max(64),
  packetId: z.string().min(3).max(128),
  incidentId: z.string().min(2).max(64),
  layerId: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  sequenceNumber: z.number().int().min(1),
  cborBase64: z.string().min(16).max(48000),
});

const RelayAckSchema = z.object({
  type: z.literal('RELAY_ACK'),
  sessionId: z.string().min(4).max(64),
  packetId: z.string().min(3).max(128),
  sequenceNumber: z.number().int().min(1),
  ackCborBase64: z.string().min(16).max(8192),
});

const PingSchema = z.object({
  type: z.literal('PING'),
  ts: z.number().optional(),
});

const ClientFrameSchema = z.discriminatedUnion('type', [
  RegisterSchema,
  CreatePairingSchema,
  JoinPairingSchema,
  ConfirmFingerprintSchema,
  RelayPacketSchema,
  RelayAckSchema,
  PingSchema,
]);

interface ConnectedPeer {
  ws: WebSocket;
  deviceId: string;
  role: 'SENDER' | 'RECEIVER';
  connectedAt: number;
}

function generatePairingCode(): string {
  // Unambiguous Crockford-like alphabet (no 0/O/1/I)
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return code;
}

export function getLocalLanAddresses(): string[] {
  const nets = os.networkInterfaces();
  const addresses: string[] = [];
  for (const iface of Object.values(nets)) {
    if (!iface) continue;
    for (const info of iface) {
      if (info.family === 'IPv4' && !info.internal) {
        addresses.push(info.address);
      }
    }
  }
  return addresses;
}

export class WindowwiseRelay {
  readonly wss: WebSocketServer;
  readonly store: RelayStore;
  private peers = new Map<string, ConnectedPeer>();
  private socketToDevice = new Map<WebSocket, string>();
  private relayedPacketCount = 0;
  private relayedAckCount = 0;

  constructor(store: RelayStore) {
    this.store = store;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private sendError(ws: WebSocket, code: string, message: string) {
    this.sendJson(ws, { type: 'ERROR', code, message, ts: Date.now() });
  }

  getStats() {
    const dbCounts = this.store.getCounts();
    return {
      connectedDevices: this.peers.size,
      activeDeviceIds: Array.from(this.peers.keys()),
      relayedPacketCount: this.relayedPacketCount,
      relayedAckCount: this.relayedAckCount,
      sessionCount: dbCounts.sessionCount,
      bufferedCount: dbCounts.bufferedCount,
    };
  }

  private handleConnection(ws: WebSocket, _req: IncomingMessage) {
    this.sendJson(ws, {
      type: 'WELCOME',
      serverTime: Date.now(),
      protocolVersion: 1,
      note: 'Relay handles opaque encrypted CBOR packets only and never holds private or session keys.',
    });

    ws.on('message', (data) => {
      try {
        const rawText = typeof data === 'string' ? data : data.toString('utf8');
        const parsedJson = JSON.parse(rawText);
        const result = ClientFrameSchema.safeParse(parsedJson);
        if (!result.success) {
          this.sendError(
            ws,
            'INVALID_FRAME',
            `Frame validation failed: ${result.error.issues[0]?.message ?? 'Invalid schema'}`
          );
          return;
        }
        this.handleFrame(ws, result.data);
      } catch {
        this.sendError(ws, 'INVALID_JSON', 'WebSocket payload must be valid JSON.');
      }
    });

    ws.on('close', () => {
      const deviceId = this.socketToDevice.get(ws);
      if (deviceId) {
        const current = this.peers.get(deviceId);
        if (current && current.ws === ws) {
          this.peers.delete(deviceId);
        }
        this.socketToDevice.delete(ws);
      }
    });
  }

  private handleFrame(ws: WebSocket, frame: z.infer<typeof ClientFrameSchema>) {
    if (frame.type === 'PING') {
      this.sendJson(ws, { type: 'PONG', ts: Date.now(), echo: frame.ts ?? null });
      return;
    }

    if (frame.type === 'REGISTER') {
      // Replace stale socket if same device reconnected
      const existing = this.peers.get(frame.deviceId);
      if (existing && existing.ws !== ws) {
        this.socketToDevice.delete(existing.ws);
      }
      this.peers.set(frame.deviceId, {
        ws,
        deviceId: frame.deviceId,
        role: frame.role,
        connectedAt: Date.now(),
      });
      this.socketToDevice.set(ws, frame.deviceId);

      this.sendJson(ws, {
        type: 'REGISTERED',
        deviceId: frame.deviceId,
        role: frame.role,
        connectedDevices: this.peers.size,
        serverTime: Date.now(),
      });

      // Flush any opaque packets/ACKs buffered in SQLite while this device was offline
      const buffered = this.store.popBufferedFrames(frame.deviceId);
      for (const item of buffered) {
        try {
          const parsed = JSON.parse(item.frameJson) as Record<string, unknown>;
          this.sendJson(ws, { ...parsed, deliveredFromBuffer: true });
        } catch {
          // Ignore corrupted buffered entry
        }
      }

      // If client supplied a known sessionId on reconnect, resend session status
      if (frame.sessionId) {
        const session = this.store.getSessionById(frame.sessionId);
        if (
          session &&
          (session.senderDeviceId === frame.deviceId || session.receiverDeviceId === frame.deviceId)
        ) {
          const peerId =
            session.senderDeviceId === frame.deviceId
              ? session.receiverDeviceId
              : session.senderDeviceId;
          this.sendJson(ws, {
            type: 'SESSION_RESTORED',
            session,
            peerOnline: peerId ? this.peers.has(peerId) : false,
          });
          if (peerId) {
            const peerSocket = this.peers.get(peerId);
            if (peerSocket) {
              this.sendJson(peerSocket.ws, {
                type: 'PEER_STATUS',
                sessionId: session.sessionId,
                peerDeviceId: frame.deviceId,
                online: true,
              });
            }
          }
        }
      }
      return;
    }

    const deviceId = this.socketToDevice.get(ws);
    if (!deviceId) {
      this.sendError(ws, 'UNREGISTERED_DEVICE', 'Register deviceId before sending session or relay frames.');
      return;
    }

    if (frame.type === 'CREATE_PAIRING') {
      const sessionId = `SES-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      let pairingCode = generatePairingCode();
      while (this.store.getSessionByCode(pairingCode)) {
        pairingCode = generatePairingCode();
      }
      const session = this.store.createPairingSession({
        sessionId,
        pairingCode,
        senderDeviceId: deviceId,
        senderPublicKey: frame.senderPublicKey,
        createdAt: Date.now(),
      });

      this.sendJson(ws, {
        type: 'PAIRING_CREATED',
        sessionId: session.sessionId,
        pairingCode: session.pairingCode,
        senderDeviceId: session.senderDeviceId,
        createdAt: session.createdAt,
      });
      return;
    }

    if (frame.type === 'JOIN_PAIRING') {
      const code = frame.pairingCode.toUpperCase();
      const session = this.store.getSessionByCode(code);
      if (!session) {
        this.sendError(ws, 'INVALID_PAIRING_CODE', `Pairing code "${code}" was not found or has expired.`);
        return;
      }
      if (session.senderDeviceId === deviceId) {
        this.sendError(ws, 'INVALID_PAIRING_PEER', 'Sender and receiver must be distinct device IDs.');
        return;
      }

      const updated = this.store.attachReceiver({
        sessionId: session.sessionId,
        receiverDeviceId: deviceId,
        receiverPublicKey: frame.receiverPublicKey,
        updatedAt: Date.now(),
      });
      if (!updated) {
        this.sendError(ws, 'PAIRING_ERROR', 'Failed to attach receiver to pairing session.');
        return;
      }

      // Send sender public key to receiver
      this.sendJson(ws, {
        type: 'PAIRING_JOINED',
        sessionId: updated.sessionId,
        pairingCode: updated.pairingCode,
        senderDeviceId: updated.senderDeviceId,
        senderPublicKey: updated.senderPublicKey,
        receiverDeviceId: updated.receiverDeviceId,
        senderOnline: this.peers.has(updated.senderDeviceId),
      });

      // Notify sender with receiver public key
      const senderPeer = this.peers.get(updated.senderDeviceId);
      if (senderPeer) {
        this.sendJson(senderPeer.ws, {
          type: 'PEER_JOINED',
          sessionId: updated.sessionId,
          pairingCode: updated.pairingCode,
          receiverDeviceId: updated.receiverDeviceId,
          receiverPublicKey: updated.receiverPublicKey,
          receiverOnline: true,
        });
      }
      return;
    }

    if (frame.type === 'CONFIRM_FINGERPRINT') {
      const session = this.store.getSessionById(frame.sessionId);
      if (!session) {
        this.sendError(ws, 'SESSION_NOT_FOUND', 'Pairing session does not exist.');
        return;
      }
      const isSender = session.senderDeviceId === deviceId;
      const isReceiver = session.receiverDeviceId === deviceId;
      if (!isSender && !isReceiver) {
        this.sendError(ws, 'UNAUTHORIZED_SESSION', 'Device is not a member of this pairing session.');
        return;
      }

      const updated = this.store.confirmFingerprint({
        sessionId: session.sessionId,
        role: isSender ? 'SENDER' : 'RECEIVER',
        updatedAt: Date.now(),
      });
      if (!updated) return;

      const fullyConfirmed = Boolean(updated.senderConfirmed && updated.receiverConfirmed);
      const statusMsg = {
        type: 'PAIRING_CONFIRMED_STATUS',
        sessionId: updated.sessionId,
        senderConfirmed: Boolean(updated.senderConfirmed),
        receiverConfirmed: Boolean(updated.receiverConfirmed),
        fullyConfirmed,
      };

      this.sendJson(ws, statusMsg);
      const peerId = isSender ? updated.receiverDeviceId : updated.senderDeviceId;
      if (peerId) {
        const peer = this.peers.get(peerId);
        if (peer) this.sendJson(peer.ws, statusMsg);
      }
      return;
    }

    if (frame.type === 'RELAY_PACKET') {
      const session = this.store.getSessionById(frame.sessionId);
      if (!session) {
        this.sendError(ws, 'SESSION_NOT_FOUND', 'Unknown pairing session.');
        return;
      }
      if (session.senderDeviceId !== deviceId || !session.receiverDeviceId) {
        this.sendError(ws, 'UNAUTHORIZED_RELAY', 'Only the paired sender may relay packets on this session.');
        return;
      }
      if (!session.senderConfirmed || !session.receiverConfirmed) {
        this.sendError(
          ws,
          'PAIRING_NOT_CONFIRMED',
          'Both sender and receiver must confirm the safety fingerprint before packets are relayed.'
        );
        return;
      }

      const serverReceivedAt = Date.now();
      const targetDeviceId = session.receiverDeviceId;
      const receiverPeer = this.peers.get(targetDeviceId);

      const outbound = {
        type: 'INCOMING_PACKET',
        sessionId: session.sessionId,
        fromDeviceId: deviceId,
        packetId: frame.packetId,
        incidentId: frame.incidentId,
        layerId: frame.layerId,
        sequenceNumber: frame.sequenceNumber,
        cborBase64: frame.cborBase64,
        relayedAt: serverReceivedAt,
      };

      if (receiverPeer && receiverPeer.ws.readyState === WebSocket.OPEN) {
        this.sendJson(receiverPeer.ws, outbound);
        this.relayedPacketCount += 1;
        // Important: Server receipt is NOT receiver acceptance!
        this.sendJson(ws, {
          type: 'SERVER_RECEIPT',
          sessionId: session.sessionId,
          packetId: frame.packetId,
          sequenceNumber: frame.sequenceNumber,
          serverReceivedAt,
          receiverOnline: true,
          buffered: false,
          note: 'Server forwarded encrypted packet to receiver socket; awaiting authenticated receiver ACK.',
        });
      } else {
        // Receiver temporarily offline: buffer opaque encrypted packet in SQLite & notify sender explicitly
        this.store.bufferFrame({
          sessionId: session.sessionId,
          targetDeviceId,
          dedupeKey: `PKT:${frame.packetId}:seq${frame.sequenceNumber}`,
          frameType: 'PACKET',
          frameJson: JSON.stringify(outbound),
          createdAt: serverReceivedAt,
        });
        this.sendJson(ws, {
          type: 'SERVER_RECEIPT',
          sessionId: session.sessionId,
          packetId: frame.packetId,
          sequenceNumber: frame.sequenceNumber,
          serverReceivedAt,
          receiverOnline: false,
          buffered: true,
          note: 'Receiver is currently offline. Opaque encrypted packet buffered on relay server; NOT delivered or acknowledged yet.',
        });
      }
      return;
    }

    if (frame.type === 'RELAY_ACK') {
      const session = this.store.getSessionById(frame.sessionId);
      if (!session) {
        this.sendError(ws, 'SESSION_NOT_FOUND', 'Unknown pairing session for ACK.');
        return;
      }
      if (session.receiverDeviceId !== deviceId) {
        this.sendError(ws, 'UNAUTHORIZED_ACK', 'Only the paired receiver may send ACKs for this session.');
        return;
      }

      const senderPeer = this.peers.get(session.senderDeviceId);
      const outboundAck = {
        type: 'INCOMING_ACK',
        sessionId: session.sessionId,
        fromDeviceId: deviceId,
        packetId: frame.packetId,
        sequenceNumber: frame.sequenceNumber,
        ackCborBase64: frame.ackCborBase64,
        relayedAt: Date.now(),
      };

      if (senderPeer && senderPeer.ws.readyState === WebSocket.OPEN) {
        this.sendJson(senderPeer.ws, outboundAck);
        this.relayedAckCount += 1;
      } else {
        this.store.bufferFrame({
          sessionId: session.sessionId,
          targetDeviceId: session.senderDeviceId,
          dedupeKey: `ACK:${frame.packetId}:seq${frame.sequenceNumber}`,
          frameType: 'ACK',
          frameJson: JSON.stringify(outboundAck),
          createdAt: Date.now(),
        });
      }
    }
  }

  close() {
    this.wss.close();
  }
}
