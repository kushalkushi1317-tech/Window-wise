import { bytesToHex, decodeWirePacket } from './cbor.ts';
import {
  computePacketFingerprint,
  createAuthenticatedAck,
  decryptLayerPacket,
  type SessionCryptoContext,
} from './crypto.ts';
import {
  PROTOCOL_VERSION,
  type AuthenticatedAck,
  type Layer1Payload,
  type Layer2Payload,
  type LayerNumber,
  type ProtocolErrorCode,
  type ReceivedIncident,
  type ReceiverEventLog,
  type WirePacket,
} from './types.ts';

export const REPLAY_WINDOW_SIZE = 64;

export interface DeviceSequenceTracker {
  highestSeq: number;
  acceptedFingerprints: Map<number, string>; // seq -> SHA-256 fingerprint of raw CBOR packet
}

export interface ProcessPacketResult {
  outcome: 'ACCEPTED' | 'DUPLICATE' | 'REJECTED';
  errorCode?: ProtocolErrorCode;
  reason: string;
  ack?: AuthenticatedAck;
  packet?: WirePacket;
  incident?: ReceivedIncident;
}

export class ReceiverEngine {
  readonly receiverId: string;
  readonly simulated: boolean;
  private trackers = new Map<string, DeviceSequenceTracker>();
  private incidents = new Map<string, ReceivedIncident>();
  private eventLog: ReceiverEventLog[] = [];
  private duplicateCount = 0;
  private replayRejectedCount = 0;
  private validationRejectedCount = 0;
  private acceptedUniqueCount = 0;
  private eventSeq = 0;

  constructor(receiverId: string, simulated = false) {
    this.receiverId = receiverId;
    this.simulated = simulated;
  }

  private addLog(entry: Omit<ReceiverEventLog, 'id' | 'simulated'>) {
    this.eventSeq += 1;
    this.eventLog.unshift({
      ...entry,
      id: `rx-${this.eventSeq}`,
      simulated: this.simulated,
    });
    if (this.eventLog.length > 250) {
      this.eventLog.length = 250;
    }
  }

  getIncidents(): ReceivedIncident[] {
    return Array.from(this.incidents.values()).sort(
      (a, b) => b.lastUpdatedAt - a.lastUpdatedAt
    );
  }

  getEventLog(): ReceiverEventLog[] {
    return [...this.eventLog];
  }

  getStats() {
    return {
      acceptedUniqueCount: this.acceptedUniqueCount,
      duplicateCount: this.duplicateCount,
      replayRejectedCount: this.replayRejectedCount,
      validationRejectedCount: this.validationRejectedCount,
      incidentCount: this.incidents.size,
      partialIncidents: Array.from(this.incidents.values()).filter((i) => i.status === 'PARTIAL').length,
      completeIncidents: Array.from(this.incidents.values()).filter((i) => i.status === 'COMPLETE').length,
    };
  }

  reset() {
    this.trackers.clear();
    this.incidents.clear();
    this.eventLog = [];
    this.duplicateCount = 0;
    this.replayRejectedCount = 0;
    this.validationRejectedCount = 0;
    this.acceptedUniqueCount = 0;
    this.eventSeq = 0;
  }

  async processRawPacket(
    rawBytes: Uint8Array,
    ctx: SessionCryptoContext,
    nowTimestamp: number
  ): Promise<ProcessPacketResult> {
    let packet: WirePacket;
    try {
      packet = decodeWirePacket(rawBytes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Malformed packet';
      const errorCode: ProtocolErrorCode = msg.startsWith('UNSUPPORTED_PROTOCOL_VERSION')
        ? 'UNSUPPORTED_PROTOCOL_VERSION'
        : msg.startsWith('PAYLOAD_LENGTH_MISMATCH')
          ? 'PAYLOAD_LENGTH_MISMATCH'
          : 'INVALID_PACKET_FORMAT';
      this.validationRejectedCount += 1;
      this.addLog({
        timestamp: nowTimestamp,
        type: 'VALIDATION_REJECTED',
        detail: msg,
        errorCode,
      });
      return { outcome: 'REJECTED', errorCode, reason: msg };
    }

    this.addLog({
      timestamp: nowTimestamp,
      type: 'PACKET_RECEIVED',
      incidentId: packet.iid,
      messageId: packet.mid,
      layerId: packet.lid,
      sequenceNumber: packet.seq,
      detail: `Received ${rawBytes.byteLength}B CBOR packet for ${packet.iid} Layer ${packet.lid} (seq #${packet.seq})`,
    });

    const fingerprint = await computePacketFingerprint(rawBytes);
    let tracker = this.trackers.get(packet.did);
    if (!tracker) {
      tracker = { highestSeq: 0, acceptedFingerprints: new Map() };
      this.trackers.set(packet.did, tracker);
    }

    // 1. Check exact duplicate (previously accepted packet whose ACK may have been lost)
    const existingFp = tracker.acceptedFingerprints.get(packet.seq);
    if (existingFp !== undefined) {
      if (existingFp === fingerprint) {
        this.duplicateCount += 1;
        const ack = await createAuthenticatedAck(ctx, {
          v: PROTOCOL_VERSION,
          mid: packet.mid,
          iid: packet.iid,
          did: packet.did,
          lid: packet.lid,
          seq: packet.seq,
          receiverId: this.receiverId,
          status: 'DUPLICATE',
          receivedAt: nowTimestamp,
        });
        this.addLog({
          timestamp: nowTimestamp,
          type: 'DUPLICATE_PACKET',
          incidentId: packet.iid,
          messageId: packet.mid,
          layerId: packet.lid,
          sequenceNumber: packet.seq,
          detail: `Duplicate packet seq #${packet.seq} recognized; re-sending authenticated ACK without creating a second incident.`,
          errorCode: 'DUPLICATE_PACKET_DETECTED',
        });
        return {
          outcome: 'DUPLICATE',
          errorCode: 'DUPLICATE_PACKET_DETECTED',
          reason: 'Duplicate packet recognized; authenticated ACK re-issued',
          ack,
          packet,
          incident: this.incidents.get(packet.iid),
        };
      } else {
        // Same sequence number but different payload -> replay/spoofing attempt
        this.replayRejectedCount += 1;
        this.addLog({
          timestamp: nowTimestamp,
          type: 'REPLAY_REJECTED',
          incidentId: packet.iid,
          messageId: packet.mid,
          layerId: packet.lid,
          sequenceNumber: packet.seq,
          detail: `Rejected conflicting replay packet for already-accepted seq #${packet.seq}.`,
          errorCode: 'REPLAY_PACKET_REJECTED',
        });
        return {
          outcome: 'REJECTED',
          errorCode: 'REPLAY_PACKET_REJECTED',
          reason: `Sequence #${packet.seq} already accepted with different payload`,
          packet,
        };
      }
    }

    // 2. Check replay window for old previously unseen packets
    const minPermittedSeq = tracker.highestSeq - REPLAY_WINDOW_SIZE + 1;
    if (tracker.highestSeq > 0 && packet.seq < minPermittedSeq) {
      this.replayRejectedCount += 1;
      const reason = `Replay rejected: seq #${packet.seq} is outside permitted replay window [${minPermittedSeq}..${tracker.highestSeq}]`;
      this.addLog({
        timestamp: nowTimestamp,
        type: 'REPLAY_REJECTED',
        incidentId: packet.iid,
        messageId: packet.mid,
        layerId: packet.lid,
        sequenceNumber: packet.seq,
        detail: reason,
        errorCode: 'REPLAY_PACKET_REJECTED',
      });
      return {
        outcome: 'REJECTED',
        errorCode: 'REPLAY_PACKET_REJECTED',
        reason,
        packet,
      };
    }

    // 3. Decrypt and verify AES-GCM + AAD
    let decryptedPayload;
    try {
      decryptedPayload = await decryptLayerPacket(ctx, packet);
    } catch (err) {
      this.validationRejectedCount += 1;
      const reason =
        err instanceof Error
          ? err.message
          : 'AES-GCM authentication or AAD verification failed';
      this.addLog({
        timestamp: nowTimestamp,
        type: 'VALIDATION_REJECTED',
        incidentId: packet.iid,
        messageId: packet.mid,
        layerId: packet.lid,
        sequenceNumber: packet.seq,
        detail: reason,
        errorCode: 'DECRYPTION_OR_AUTH_FAILED',
      });
      return {
        outcome: 'REJECTED',
        errorCode: 'DECRYPTION_OR_AUTH_FAILED',
        reason,
        packet,
      };
    }

    // 4. Record sequence number & fingerprint (prune very old entries beyond 4x window)
    if (packet.seq > tracker.highestSeq) {
      tracker.highestSeq = packet.seq;
    }
    tracker.acceptedFingerprints.set(packet.seq, fingerprint);
    const pruneThreshold = tracker.highestSeq - REPLAY_WINDOW_SIZE * 4;
    if (pruneThreshold > 0) {
      for (const oldSeq of tracker.acceptedFingerprints.keys()) {
        if (oldSeq < pruneThreshold) {
          tracker.acceptedFingerprints.delete(oldSeq);
        }
      }
    }

    this.acceptedUniqueCount += 1;

    // 5. Associate layer with incident & calculate PARTIAL vs COMPLETE
    let incident = this.incidents.get(packet.iid);
    if (!incident) {
      incident = {
        incidentId: packet.iid,
        deviceId: packet.did,
        status: 'PARTIAL',
        layers: {},
        missingLayers: [1, 2, 3],
        firstReceivedAt: nowTimestamp,
        lastUpdatedAt: nowTimestamp,
        simulated: this.simulated,
      };
      this.incidents.set(packet.iid, incident);
    }

    incident.layers[packet.lid] = {
      layerId: packet.lid,
      messageId: packet.mid,
      sequenceNumber: packet.seq,
      receivedAt: nowTimestamp,
      encodedSize: rawBytes.byteLength,
      nonceHex: bytesToHex(packet.nonce),
      aadVerified: true,
      decrypted: true,
      payload: decryptedPayload,
      ackStatus: 'SENT',
    };

    if (packet.lid === 1) {
      const l1 = decryptedPayload as Layer1Payload;
      incident.senderId = l1.senderId;
      incident.category = l1.category;
      incident.severity = l1.severity;
    } else if (packet.lid === 2 && !incident.category) {
      const l2 = decryptedPayload as Layer2Payload;
      incident.category = l2.category;
    }

    const missing: LayerNumber[] = ([1, 2, 3] as LayerNumber[]).filter(
      (n) => !incident!.layers[n]
    );
    incident.missingLayers = missing;
    incident.status = missing.length === 0 ? 'COMPLETE' : 'PARTIAL';
    incident.lastUpdatedAt = nowTimestamp;

    this.addLog({
      timestamp: nowTimestamp,
      type: 'DECRYPTED_VALID',
      incidentId: packet.iid,
      messageId: packet.mid,
      layerId: packet.lid,
      sequenceNumber: packet.seq,
      detail: `AES-GCM + AAD verified for ${packet.iid} Layer ${packet.lid}. Incident status: ${incident.status}${missing.length ? ` (missing L${missing.join(', L')})` : ''}.`,
    });

    // 6. Generate HMAC-SHA-256 authenticated ACK
    const ack = await createAuthenticatedAck(ctx, {
      v: PROTOCOL_VERSION,
      mid: packet.mid,
      iid: packet.iid,
      did: packet.did,
      lid: packet.lid,
      seq: packet.seq,
      receiverId: this.receiverId,
      status: 'ACCEPTED',
      receivedAt: nowTimestamp,
    });

    this.addLog({
      timestamp: nowTimestamp,
      type: 'ACK_SENT',
      incidentId: packet.iid,
      messageId: packet.mid,
      layerId: packet.lid,
      sequenceNumber: packet.seq,
      detail: `Generated HMAC-SHA-256 authenticated ACK for seq #${packet.seq} (${packet.iid} L${packet.lid}).`,
    });

    return {
      outcome: 'ACCEPTED',
      reason: 'Layer decrypted, validated, associated with incident, and ACK signed',
      ack,
      packet,
      incident,
    };
  }
}
