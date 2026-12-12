import {
  buildAckMacInput,
  buildPacketAad,
  bytesToBase64,
  bytesToHex,
  decodeCbor,
  encodeCbor,
  encodeWirePacket,
  base64ToBytes,
} from './cbor.ts';
import {
  PROTOCOL_VERSION,
  type AuthenticatedAck,
  type LayerNumber,
  type LayerPayload,
  type WirePacket,
} from './types.ts';

function getCrypto(): Crypto {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    return globalThis.crypto;
  }
  throw new Error('Web Crypto API is not available in this runtime');
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

export interface SessionCryptoContext {
  sessionId: string;
  aesKey: CryptoKey;
  hmacKey: CryptoKey;
  fingerprint: string;
  fingerprintHex: string;
  noncePrefix: Uint8Array; // 4-byte random prefix per session
  nonceCounter: bigint;    // strictly monotonic 64-bit counter -> zero nonce reuse
}

export interface EphemeralIdentity {
  keyPair: CryptoKeyPair;
  publicKeyBase64: string;
  publicKeyRaw: Uint8Array;
}

/**
 * Generates an ephemeral ECDH P-256 keypair.
 * Private key is non-extractable so it stays strictly in memory.
 */
export async function generateEcdhKeyPair(): Promise<EphemeralIdentity> {
  const crypto = getCrypto();
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  return {
    keyPair,
    publicKeyRaw: rawPub,
    publicKeyBase64: bytesToBase64(rawPub),
  };
}

/**
 * Derives independent AES-GCM-256 and HMAC-SHA-256 session keys via ECDH P-256 + HKDF-SHA-256,
 * plus an out-of-band human-verifiable safety fingerprint.
 */
export async function deriveSessionKeys(params: {
  sessionId: string;
  localIdentity: EphemeralIdentity;
  peerPublicKeyBase64: string;
}): Promise<SessionCryptoContext> {
  const crypto = getCrypto();
  const peerRaw = base64ToBytes(params.peerPublicKeyBase64);
  if (peerRaw.byteLength !== 65 || peerRaw[0] !== 0x04) {
    throw new Error('FAILED_KEY_AGREEMENT: Peer public key is not a valid uncompressed P-256 point');
  }

  const peerKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(peerRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerKey },
    params.localIdentity.keyPair.privateKey,
    256
  );

  const hkdfKey = await crypto.subtle.importKey(
    'raw',
    sharedBits,
    { name: 'HKDF' },
    false,
    ['deriveKey']
  );

  const encoder = new TextEncoder();
  const saltBytes = encoder.encode(`WINDOWWISE-SESSION:${params.sessionId}`);

  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(saltBytes),
      info: toArrayBuffer(encoder.encode('WINDOWWISE-v1-AES-GCM-256-MSG')),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  const hmacKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(saltBytes),
      info: toArrayBuffer(encoder.encode('WINDOWWISE-v1-HMAC-SHA256-ACK')),
    },
    hkdfKey,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify']
  );

  // Order public keys lexicographically so both peers compute the exact same safety fingerprint
  const localHex = bytesToHex(params.localIdentity.publicKeyRaw);
  const peerHex = bytesToHex(peerRaw);
  const ordered = localHex < peerHex
    ? `${params.sessionId}|${localHex}|${peerHex}`
    : `${params.sessionId}|${peerHex}|${localHex}`;

  const fpHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', toArrayBuffer(encoder.encode(ordered)))
  );

  // 4 groups of 4 numeric digits derived from SHA-256 digest for verbal/visual verification
  const groups: string[] = [];
  for (let i = 0; i < 4; i++) {
    const val = ((fpHash[i * 2] << 8) | fpHash[i * 2 + 1]) % 10000;
    groups.push(val.toString().padStart(4, '0'));
  }

  const noncePrefix = new Uint8Array(4);
  crypto.getRandomValues(noncePrefix);

  return {
    sessionId: params.sessionId,
    aesKey,
    hmacKey,
    fingerprint: groups.join(' - '),
    fingerprintHex: bytesToHex(fpHash.slice(0, 8)).toUpperCase(),
    noncePrefix,
    nonceCounter: 1n,
  };
}

/**
 * Generates a mathematically unique 96-bit (12-byte) AES-GCM nonce under a session key:
 * 4-byte CSPRNG prefix + 8-byte strictly monotonic big-endian counter.
 */
export function nextUniqueNonce(ctx: SessionCryptoContext): Uint8Array {
  const nonce = new Uint8Array(12);
  nonce.set(ctx.noncePrefix, 0);
  const view = new DataView(nonce.buffer);
  view.setBigUint64(4, ctx.nonceCounter, false);
  ctx.nonceCounter += 1n;
  return nonce;
}

/**
 * Encrypts a layer payload into a structured CBOR WirePacket using AES-GCM-256 with AAD.
 */
export async function encryptLayerPacket(params: {
  ctx: SessionCryptoContext;
  messageId: string;
  incidentId: string;
  deviceId: string;
  layerId: LayerNumber;
  sequenceNumber: number;
  payload: LayerPayload;
}): Promise<{ packet: WirePacket; encodedBytes: Uint8Array }> {
  const crypto = getCrypto();
  const plaintext = encodeCbor(params.payload);
  const nonce = nextUniqueNonce(params.ctx);

  // AES-GCM ciphertext length equals plaintext length; tag is 16 bytes
  const expectedCtLen = plaintext.byteLength;
  const aad = buildPacketAad({
    v: PROTOCOL_VERSION,
    mid: params.messageId,
    iid: params.incidentId,
    did: params.deviceId,
    lid: params.layerId,
    seq: params.sequenceNumber,
    len: expectedCtLen,
    nonce,
  });

  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(nonce),
        additionalData: toArrayBuffer(aad),
        tagLength: 128,
      },
      params.ctx.aesKey,
      toArrayBuffer(plaintext)
    )
  );

  const ct = sealed.slice(0, sealed.byteLength - 16);
  const tag = sealed.slice(sealed.byteLength - 16);

  const packet: WirePacket = {
    v: PROTOCOL_VERSION,
    mid: params.messageId,
    iid: params.incidentId,
    did: params.deviceId,
    lid: params.layerId,
    seq: params.sequenceNumber,
    len: ct.byteLength,
    nonce,
    ct,
    tag,
  };

  return {
    packet,
    encodedBytes: encodeWirePacket(packet),
  };
}

/**
 * Validates AAD and decrypts a WirePacket using AES-GCM-256.
 * Throws if ciphertext, tag, nonce, or any AAD metadata field was altered.
 */
export async function decryptLayerPacket(
  ctx: SessionCryptoContext,
  packet: WirePacket
): Promise<LayerPayload> {
  const crypto = getCrypto();
  const aad = buildPacketAad({
    v: packet.v,
    mid: packet.mid,
    iid: packet.iid,
    did: packet.did,
    lid: packet.lid,
    seq: packet.seq,
    len: packet.len,
    nonce: packet.nonce,
  });

  const combined = new Uint8Array(packet.ct.byteLength + packet.tag.byteLength);
  combined.set(packet.ct, 0);
  combined.set(packet.tag, packet.ct.byteLength);

  try {
    const plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(packet.nonce),
          additionalData: toArrayBuffer(aad),
          tagLength: 128,
        },
        ctx.aesKey,
        toArrayBuffer(combined)
      )
    );
    return decodeCbor<LayerPayload>(plaintext);
  } catch {
    throw new Error('DECRYPTION_OR_AUTH_FAILED: AES-GCM authentication tag or AAD verification failed');
  }
}

/**
 * Signs an ACK message with HMAC-SHA-256 derived via HKDF.
 */
export async function createAuthenticatedAck(
  ctx: SessionCryptoContext,
  ackBase: Omit<AuthenticatedAck, 'mac'>
): Promise<AuthenticatedAck> {
  const crypto = getCrypto();
  const input = buildAckMacInput(ackBase);
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', ctx.hmacKey, toArrayBuffer(input))
  );
  return { ...ackBase, mac: sig };
}

/**
 * Verifies an incoming ACK's HMAC-SHA-256 signature.
 */
export async function verifyAuthenticatedAck(
  ctx: SessionCryptoContext,
  ack: AuthenticatedAck
): Promise<boolean> {
  const crypto = getCrypto();
  const input = buildAckMacInput({
    v: ack.v,
    mid: ack.mid,
    iid: ack.iid,
    did: ack.did,
    lid: ack.lid,
    seq: ack.seq,
    receiverId: ack.receiverId,
    status: ack.status,
    receivedAt: ack.receivedAt,
  });
  return crypto.subtle.verify(
    'HMAC',
    ctx.hmacKey,
    toArrayBuffer(ack.mac),
    toArrayBuffer(input)
  );
}

/**
 * Computes a SHA-256 packet fingerprint for exact duplicate recognition.
 */
export async function computePacketFingerprint(rawBytes: Uint8Array): Promise<string> {
  const crypto = getCrypto();
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', toArrayBuffer(rawBytes))
  );
  return bytesToHex(digest);
}

/**
 * Synchronous deterministic simulator packet key context (derives real AES-GCM + HMAC keys
 * from a fixed simulation session seed so Simulation Mode uses genuine CBOR + AES-GCM packets).
 */
export async function createDeterministicSimCrypto(seed: number): Promise<SessionCryptoContext> {
  const crypto = getCrypto();
  const encoder = new TextEncoder();
  const seedBytes = encoder.encode(`WINDOWWISE-SIM-SEED-${seed}`);
  const sharedHash = await crypto.subtle.digest('SHA-256', toArrayBuffer(seedBytes));
  const hkdfKey = await crypto.subtle.importKey('raw', sharedHash, { name: 'HKDF' }, false, ['deriveKey']);

  const salt = encoder.encode(`WINDOWWISE-SIM-SALT-${seed}`);
  const aesKey = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: toArrayBuffer(salt), info: toArrayBuffer(encoder.encode('WINDOWWISE-v1-AES-GCM-256-MSG')) },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  const hmacKey = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: toArrayBuffer(salt), info: toArrayBuffer(encoder.encode('WINDOWWISE-v1-HMAC-SHA256-ACK')) },
    hkdfKey,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify']
  );

  // Deterministic 4-byte prefix derived from seed so simulation packets are 100% reproducible
  const prefixDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(encoder.encode(`NONCE-PREFIX-${seed}`))));
  return {
    sessionId: `SIM-${seed}`,
    aesKey,
    hmacKey,
    fingerprint: 'SIMULATED - SESSION - KEY',
    fingerprintHex: bytesToHex(prefixDigest.slice(0, 8)).toUpperCase(),
    noncePrefix: prefixDigest.slice(0, 4),
    nonceCounter: 1n,
  };
}
