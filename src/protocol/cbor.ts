import { encode as cborEncode, decode as cborDecode } from 'cborg';
import {
  PROTOCOL_VERSION,
  type AuthenticatedAck,
  type LayerNumber,
  type WirePacket,
} from './types.ts';

export function encodeCbor(value: unknown): Uint8Array {
  return cborEncode(value);
}

export function decodeCbor<T = unknown>(bytes: Uint8Array): T {
  return cborDecode(bytes) as T;
}

/**
 * Canonical AAD bytes authenticated by AES-GCM.
 * Tampering with any metadata field changes AAD and breaks decryption.
 */
export function buildPacketAad(meta: {
  v: number;
  mid: string;
  iid: string;
  did: string;
  lid: LayerNumber;
  seq: number;
  len: number;
  nonce: Uint8Array;
}): Uint8Array {
  return cborEncode([
    meta.v,
    meta.mid,
    meta.iid,
    meta.did,
    meta.lid,
    meta.seq,
    meta.len,
    meta.nonce,
  ]);
}

export function encodeWirePacket(packet: WirePacket): Uint8Array {
  return cborEncode({
    v: packet.v,
    mid: packet.mid,
    iid: packet.iid,
    did: packet.did,
    lid: packet.lid,
    seq: packet.seq,
    len: packet.len,
    nonce: packet.nonce,
    ct: packet.ct,
    tag: packet.tag,
  });
}

export function decodeWirePacket(bytes: Uint8Array): WirePacket {
  const raw = cborDecode(bytes) as Record<string, unknown>;
  if (!raw || typeof raw !== 'object') {
    throw new Error('INVALID_PACKET_FORMAT: Decoded CBOR is not an object');
  }

  const v = raw.v;
  const mid = raw.mid;
  const iid = raw.iid;
  const did = raw.did;
  const lid = raw.lid;
  const seq = raw.seq;
  const len = raw.len;
  const nonce = raw.nonce;
  const ct = raw.ct;
  const tag = raw.tag;

  if (
    typeof v !== 'number' ||
    typeof mid !== 'string' ||
    typeof iid !== 'string' ||
    typeof did !== 'string' ||
    (lid !== 1 && lid !== 2 && lid !== 3) ||
    typeof seq !== 'number' ||
    !Number.isInteger(seq) ||
    seq < 1 ||
    typeof len !== 'number' ||
    !(nonce instanceof Uint8Array) ||
    !(ct instanceof Uint8Array) ||
    !(tag instanceof Uint8Array)
  ) {
    throw new Error('INVALID_PACKET_FORMAT: Missing or malformed wire packet fields');
  }

  if (v !== PROTOCOL_VERSION) {
    throw new Error(`UNSUPPORTED_PROTOCOL_VERSION: Expected v${PROTOCOL_VERSION}, received v${v}`);
  }

  if (nonce.byteLength !== 12) {
    throw new Error('INVALID_PACKET_FORMAT: Nonce must be 12 bytes');
  }

  if (tag.byteLength !== 16) {
    throw new Error('INVALID_PACKET_FORMAT: AES-GCM authentication tag must be 16 bytes');
  }

  if (len !== ct.byteLength) {
    throw new Error('PAYLOAD_LENGTH_MISMATCH: Declared length does not match ciphertext length');
  }

  return { v, mid, iid, did, lid, seq, len, nonce, ct, tag };
}

export function buildAckMacInput(ack: Omit<AuthenticatedAck, 'mac'>): Uint8Array {
  return cborEncode([
    ack.v,
    ack.mid,
    ack.iid,
    ack.did,
    ack.lid,
    ack.seq,
    ack.receiverId,
    ack.status,
    ack.receivedAt,
  ]);
}

export function encodeAck(ack: AuthenticatedAck): Uint8Array {
  return cborEncode({
    v: ack.v,
    mid: ack.mid,
    iid: ack.iid,
    did: ack.did,
    lid: ack.lid,
    seq: ack.seq,
    receiverId: ack.receiverId,
    status: ack.status,
    receivedAt: ack.receivedAt,
    mac: ack.mac,
  });
}

export function decodeAck(bytes: Uint8Array): AuthenticatedAck {
  const raw = cborDecode(bytes) as Record<string, unknown>;
  if (
    !raw ||
    typeof raw.v !== 'number' ||
    typeof raw.mid !== 'string' ||
    typeof raw.iid !== 'string' ||
    typeof raw.did !== 'string' ||
    (raw.lid !== 1 && raw.lid !== 2 && raw.lid !== 3) ||
    typeof raw.seq !== 'number' ||
    typeof raw.receiverId !== 'string' ||
    (raw.status !== 'ACCEPTED' && raw.status !== 'DUPLICATE') ||
    typeof raw.receivedAt !== 'number' ||
    !(raw.mac instanceof Uint8Array) ||
    raw.mac.byteLength !== 32
  ) {
    throw new Error('INVALID_ACK_FORMAT: Malformed authenticated ACK packet');
  }
  return {
    v: raw.v,
    mid: raw.mid,
    iid: raw.iid,
    did: raw.did,
    lid: raw.lid,
    seq: raw.seq,
    receiverId: raw.receiverId,
    status: raw.status,
    receivedAt: raw.receivedAt,
    mac: raw.mac,
  };
}

export function bytesToHex(bytes: Uint8Array, spaced = false): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  if (!spaced) return hex.join('');
  return hex.join(' ');
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
