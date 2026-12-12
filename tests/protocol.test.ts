import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bytesToHex,
  decodeAck,
  decodeCbor,
  decodeWirePacket,
  encodeAck,
  encodeCbor,
  encodeWirePacket,
} from '../src/protocol/cbor.ts';
import {
  createAuthenticatedAck,
  decryptLayerPacket,
  deriveSessionKeys,
  encryptLayerPacket,
  generateEcdhKeyPair,
  nextUniqueNonce,
  verifyAuthenticatedAck,
} from '../src/protocol/crypto.ts';
import { buildThreeLayerMessage } from '../src/protocol/layers.ts';
import { ReceiverEngine, REPLAY_WINDOW_SIZE } from '../src/protocol/receiverEngine.ts';
import { PROTOCOL_VERSION, type Layer1Payload } from '../src/protocol/types.ts';

async function createPairedContexts(sessionId = 'TEST-SESSION-01') {
  const senderId = await generateEcdhKeyPair();
  const receiverId = await generateEcdhKeyPair();
  const senderCtx = await deriveSessionKeys({
    sessionId,
    localIdentity: senderId,
    peerPublicKeyBase64: receiverId.publicKeyBase64,
  });
  const receiverCtx = await deriveSessionKeys({
    sessionId,
    localIdentity: receiverId,
    peerPublicKeyBase64: senderId.publicKeyBase64,
  });
  return { senderCtx, receiverCtx };
}

test('1. CBOR encode/decode correctness', () => {
  const sample = {
    v: 1,
    mid: 'MSG-001',
    iid: 'INC-001',
    severity: 'CRITICAL',
    bytes: new Uint8Array([1, 2, 3, 255]),
  };
  const encoded = encodeCbor(sample);
  assert.ok(encoded instanceof Uint8Array);
  assert.ok(encoded.byteLength > 0);
  const decoded = decodeCbor<typeof sample>(encoded);
  assert.equal(decoded.v, 1);
  assert.equal(decoded.mid, 'MSG-001');
  assert.equal(decoded.severity, 'CRITICAL');
  assert.deepEqual(Array.from(decoded.bytes), [1, 2, 3, 255]);
});

test('2 & 5 & 6. ECDH P-256 key agreement, HKDF key derivation, and AES-GCM encrypt/decrypt', async () => {
  const { senderCtx, receiverCtx } = await createPairedContexts('SES-ECDH-01');
  // Both devices derive identical safety verification fingerprints
  assert.equal(senderCtx.fingerprint, receiverCtx.fingerprint);
  assert.equal(senderCtx.fingerprintHex, receiverCtx.fingerprintHex);

  const payload: Layer1Payload = {
    protocolVersion: PROTOCOL_VERSION,
    messageId: 'MSG-100',
    incidentId: 'INC-100',
    deviceId: 'DEV-A',
    senderId: 'SENDER-A',
    category: 'MEDICAL',
    severity: 'CRITICAL',
    urgency: 0.98,
    sequenceNumber: 1,
    layerId: 1,
    createdAt: 1700000000000,
    simulated: true,
  };

  const { packet, encodedBytes } = await encryptLayerPacket({
    ctx: senderCtx,
    messageId: payload.messageId,
    incidentId: payload.incidentId,
    deviceId: payload.deviceId,
    layerId: 1,
    sequenceNumber: 1,
    payload,
  });

  const decodedWire = decodeWirePacket(encodedBytes);
  assert.equal(decodedWire.mid, packet.mid);
  assert.equal(decodedWire.len, packet.ct.byteLength);

  const decrypted = (await decryptLayerPacket(receiverCtx, decodedWire)) as Layer1Payload;
  assert.equal(decrypted.incidentId, 'INC-100');
  assert.equal(decrypted.category, 'MEDICAL');
  assert.equal(decrypted.severity, 'CRITICAL');
});

test('3. Tampered ciphertext rejection', async () => {
  const { senderCtx, receiverCtx } = await createPairedContexts('SES-TAMPER-CT');
  const { packet } = await encryptLayerPacket({
    ctx: senderCtx,
    messageId: 'MSG-CT',
    incidentId: 'INC-CT',
    deviceId: 'DEV-1',
    layerId: 1,
    sequenceNumber: 1,
    payload: {
      protocolVersion: 1,
      messageId: 'MSG-CT',
      incidentId: 'INC-CT',
      deviceId: 'DEV-1',
      senderId: 'S1',
      category: 'DANGER',
      severity: 'CRITICAL',
      urgency: 0.9,
      sequenceNumber: 1,
      layerId: 1,
      createdAt: 100,
      simulated: true,
    },
  });

  // Flip one bit inside ciphertext
  const tamperedCt = new Uint8Array(packet.ct);
  tamperedCt[0] ^= 0x01;
  const tamperedPacket = { ...packet, ct: tamperedCt };

  await assert.rejects(
    () => decryptLayerPacket(receiverCtx, tamperedPacket),
    /DECRYPTION_OR_AUTH_FAILED/
  );
});

test('4. AAD metadata tampering rejection', async () => {
  const { senderCtx, receiverCtx } = await createPairedContexts('SES-TAMPER-AAD');
  const { packet } = await encryptLayerPacket({
    ctx: senderCtx,
    messageId: 'MSG-AAD',
    incidentId: 'INC-AAD',
    deviceId: 'DEV-1',
    layerId: 1,
    sequenceNumber: 7,
    payload: {
      protocolVersion: 1,
      messageId: 'MSG-AAD',
      incidentId: 'INC-AAD',
      deviceId: 'DEV-1',
      senderId: 'S1',
      category: 'TRAPPED',
      severity: 'CRITICAL',
      urgency: 0.95,
      sequenceNumber: 7,
      layerId: 1,
      createdAt: 200,
      simulated: true,
    },
  });

  // Tamper with sequence number metadata covered by AAD without touching ciphertext
  const tamperedMeta = { ...packet, seq: 8 };
  const tamperedBytes = encodeWirePacket(tamperedMeta);
  const decoded = decodeWirePacket(tamperedBytes);

  await assert.rejects(
    () => decryptLayerPacket(receiverCtx, decoded),
    /DECRYPTION_OR_AUTH_FAILED/
  );
});

test('7. Unique nonce generation never repeats under same session key', async () => {
  const { senderCtx } = await createPairedContexts('SES-NONCE');
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const nonce = nextUniqueNonce(senderCtx);
    assert.equal(nonce.byteLength, 12);
    const hex = bytesToHex(nonce);
    assert.equal(seen.has(hex), false, `Duplicate nonce detected at iteration ${i}`);
    seen.add(hex);
  }
  assert.equal(seen.size, 200);
});

test('8. ACK authentication via HMAC-SHA-256 detects valid and tampered ACKs', async () => {
  const { senderCtx, receiverCtx } = await createPairedContexts('SES-ACK');
  const ack = await createAuthenticatedAck(receiverCtx, {
    v: PROTOCOL_VERSION,
    mid: 'MSG-55',
    iid: 'INC-55',
    did: 'DEV-1',
    lid: 1,
    seq: 12,
    receiverId: 'RX-1',
    status: 'ACCEPTED',
    receivedAt: 1700000001000,
  });

  const encoded = encodeAck(ack);
  const decoded = decodeAck(encoded);
  assert.equal(await verifyAuthenticatedAck(senderCtx, decoded), true);

  // Tamper status field
  const forged = { ...decoded, status: 'DUPLICATE' as const };
  assert.equal(await verifyAuthenticatedAck(senderCtx, forged), false);
});

test('9 & 10 & 11 & 12. Duplicate recognition, replay rejection, layer association, and missing-layer detection', async () => {
  const { senderCtx, receiverCtx } = await createPairedContexts('SES-RX-ENGINE');
  const rx = new ReceiverEngine('RX-UNIT', true);

  const layers = await buildThreeLayerMessage({
    ctx: senderCtx,
    messageId: 'MSG-INC-1',
    incidentId: 'INC-ALPHA',
    deviceId: 'DEV-ALPHA',
    senderId: 'USER-ALPHA',
    category: 'MEDICAL',
    severity: 'CRITICAL',
    urgency: 0.98,
    createdAt: 10,
    deadlineTicksOrMs: 100,
    emergencyOverride: true,
    startSequenceNumber: 1,
    simulated: true,
    layer2Data: { summary: 'Severe injury at sector 4', heartRateBpm: 135 },
    layer3Data: {
      batteryPercent: 40,
      signalDbm: -110,
      deviceDiagnostics: 'OK',
      timestampIso: '2026-12-12T07:00:00Z',
      additionalContext: 'Simulated',
    },
  });

  // Deliver Layer 1 only -> incident must be PARTIAL with missing [2, 3]
  const resL1 = await rx.processRawPacket(layers[0].encodedBytes, receiverCtx, 11);
  assert.equal(resL1.outcome, 'ACCEPTED');
  assert.ok(resL1.ack);
  assert.equal(resL1.incident?.status, 'PARTIAL');
  assert.deepEqual(resL1.incident?.missingLayers, [2, 3]);

  // Re-deliver exact same Layer 1 packet -> DUPLICATE (no second incident, re-issues ACK)
  const dupRes = await rx.processRawPacket(layers[0].encodedBytes, receiverCtx, 12);
  assert.equal(dupRes.outcome, 'DUPLICATE');
  assert.ok(dupRes.ack);
  assert.equal(dupRes.ack?.status, 'DUPLICATE');
  assert.equal(rx.getIncidents().length, 1);
  assert.equal(rx.getStats().duplicateCount, 1);

  // Deliver Layer 2 -> still PARTIAL with missing [3]
  const resL2 = await rx.processRawPacket(layers[1].encodedBytes, receiverCtx, 13);
  assert.equal(resL2.outcome, 'ACCEPTED');
  assert.equal(resL2.incident?.status, 'PARTIAL');
  assert.deepEqual(resL2.incident?.missingLayers, [3]);

  // Deliver Layer 3 -> now COMPLETE with missing []
  const resL3 = await rx.processRawPacket(layers[2].encodedBytes, receiverCtx, 14);
  assert.equal(resL3.outcome, 'ACCEPTED');
  assert.equal(resL3.incident?.status, 'COMPLETE');
  assert.deepEqual(resL3.incident?.missingLayers, []);

  // Advance sequence number far ahead (> REPLAY_WINDOW_SIZE)
  const highSeq = REPLAY_WINDOW_SIZE + 20;
  const highPacket = await encryptLayerPacket({
    ctx: senderCtx,
    messageId: 'MSG-HIGH',
    incidentId: 'INC-HIGH',
    deviceId: 'DEV-ALPHA',
    layerId: 1,
    sequenceNumber: highSeq,
    payload: {
      protocolVersion: 1,
      messageId: 'MSG-HIGH',
      incidentId: 'INC-HIGH',
      deviceId: 'DEV-ALPHA',
      senderId: 'USER-ALPHA',
      category: 'SYSTEM_STATUS',
      severity: 'LOW',
      urgency: 0.2,
      sequenceNumber: highSeq,
      layerId: 1,
      createdAt: 50,
      simulated: true,
    },
  });
  const highRes = await rx.processRawPacket(highPacket.encodedBytes, receiverCtx, 51);
  assert.equal(highRes.outcome, 'ACCEPTED');

  // Now send an unseen old sequence #5 outside the replay window -> REPLAY_REJECTED
  const oldReplay = await encryptLayerPacket({
    ctx: senderCtx,
    messageId: 'MSG-OLD',
    incidentId: 'INC-OLD',
    deviceId: 'DEV-ALPHA',
    layerId: 1,
    sequenceNumber: 5,
    payload: {
      protocolVersion: 1,
      messageId: 'MSG-OLD',
      incidentId: 'INC-OLD',
      deviceId: 'DEV-ALPHA',
      senderId: 'USER-ALPHA',
      category: 'DANGER',
      severity: 'HIGH',
      urgency: 0.8,
      sequenceNumber: 5,
      layerId: 1,
      createdAt: 5,
      simulated: true,
    },
  });
  const replayRes = await rx.processRawPacket(oldReplay.encodedBytes, receiverCtx, 52);
  assert.equal(replayRes.outcome, 'REJECTED');
  assert.equal(replayRes.errorCode, 'REPLAY_PACKET_REJECTED');
  assert.equal(rx.getStats().replayRejectedCount, 1);
});
