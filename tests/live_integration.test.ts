import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createWindowwiseServer } from '../server.ts';
import {
  base64ToBytes,
  bytesToBase64,
  decodeAck,
  encodeAck,
} from '../src/protocol/cbor.ts';
import {
  deriveSessionKeys,
  generateEcdhKeyPair,
  verifyAuthenticatedAck,
} from '../src/protocol/crypto.ts';
import { buildThreeLayerMessage } from '../src/protocol/layers.ts';
import { ReceiverEngine } from '../src/protocol/receiverEngine.ts';
import type { Layer1Payload } from '../src/protocol/types.ts';

function waitForMessage(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 5000
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for expected WebSocket message'));
    }, timeoutMs);

    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (predicate(parsed)) {
        cleanup();
        resolve(parsed);
      }
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMsg);
    };

    ws.on('message', onMsg);
  });
}

test('19 & 20. Live WebSocket two-client ECDH pairing, encrypted CBOR packet routing, receiver decryption, and authenticated ACK returned to sender', async () => {
  const srv = await createWindowwiseServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    enableVite: false,
  });

  const wsUrl = `ws://127.0.0.1:${srv.port}/ws`;
  const senderWs = new WebSocket(wsUrl);
  const receiverWs = new WebSocket(wsUrl);

  try {
    await Promise.all([
      new Promise<void>((res, rej) => {
        senderWs.once('open', () => res());
        senderWs.once('error', rej);
      }),
      new Promise<void>((res, rej) => {
        receiverWs.once('open', () => res());
        receiverWs.once('error', rej);
      }),
    ]);

    // 1. Register two independent devices
    const senderRegP = waitForMessage(senderWs, (m) => m.type === 'REGISTERED');
    senderWs.send(JSON.stringify({ type: 'REGISTER', deviceId: 'LAPTOP-SENDER', role: 'SENDER' }));
    await senderRegP;

    const receiverRegP = waitForMessage(receiverWs, (m) => m.type === 'REGISTERED');
    receiverWs.send(JSON.stringify({ type: 'REGISTER', deviceId: 'LAPTOP-RECEIVER', role: 'RECEIVER' }));
    await receiverRegP;

    // 2. Generate ephemeral ECDH P-256 keys independently on both clients
    const senderId = await generateEcdhKeyPair();
    const receiverId = await generateEcdhKeyPair();

    // 3. Sender creates pairing session
    const createdP = waitForMessage(senderWs, (m) => m.type === 'PAIRING_CREATED');
    senderWs.send(
      JSON.stringify({
        type: 'CREATE_PAIRING',
        senderPublicKey: senderId.publicKeyBase64,
      })
    );
    const created = await createdP;
    const pairingCode = String(created.pairingCode);
    const sessionId = String(created.sessionId);

    // 4. Receiver joins with pairing code
    const peerJoinedP = waitForMessage(senderWs, (m) => m.type === 'PEER_JOINED');
    const rxJoinedP = waitForMessage(receiverWs, (m) => m.type === 'PAIRING_JOINED');
    receiverWs.send(
      JSON.stringify({
        type: 'JOIN_PAIRING',
        pairingCode,
        receiverPublicKey: receiverId.publicKeyBase64,
      })
    );
    const [peerJoined, rxJoined] = await Promise.all([peerJoinedP, rxJoinedP]);

    // 5. Both derive session keys independently via HKDF and confirm matching safety fingerprints
    const senderCtx = await deriveSessionKeys({
      sessionId,
      localIdentity: senderId,
      peerPublicKeyBase64: String(peerJoined.receiverPublicKey),
    });
    const receiverCtx = await deriveSessionKeys({
      sessionId,
      localIdentity: receiverId,
      peerPublicKeyBase64: String(rxJoined.senderPublicKey),
    });
    assert.equal(senderCtx.fingerprint, receiverCtx.fingerprint);

    // Confirm fingerprints on both sides
    const bothConfirmedP = waitForMessage(
      senderWs,
      (m) => m.type === 'PAIRING_CONFIRMED_STATUS' && m.fullyConfirmed === true
    );
    senderWs.send(JSON.stringify({ type: 'CONFIRM_FINGERPRINT', sessionId }));
    receiverWs.send(JSON.stringify({ type: 'CONFIRM_FINGERPRINT', sessionId }));
    await bothConfirmedP;

    // 6. Sender encrypts a 3-layer SOS message and transmits Layer 1 over real WebSocket
    const layers = await buildThreeLayerMessage({
      ctx: senderCtx,
      messageId: 'LIVE-MSG-1',
      incidentId: 'LIVE-INC-1',
      deviceId: 'LAPTOP-SENDER',
      senderId: 'LAPTOP-SENDER',
      category: 'TRAPPED',
      severity: 'CRITICAL',
      urgency: 0.99,
      createdAt: Date.now(),
      deadlineTicksOrMs: 60000,
      emergencyOverride: true,
      startSequenceNumber: 1,
      simulated: false,
      layer2Data: { summary: 'Live two-laptop integration test SOS' },
      layer3Data: {
        batteryPercent: 75,
        signalDbm: -90,
        deviceDiagnostics: 'Integration test',
        timestampIso: new Date().toISOString(),
        additionalContext: 'End-to-end encrypted relay verification',
      },
    });

    const layer1 = layers[0];
    const serverReceiptP = waitForMessage(senderWs, (m) => m.type === 'SERVER_RECEIPT');
    const incomingPktP = waitForMessage(receiverWs, (m) => m.type === 'INCOMING_PACKET');

    senderWs.send(
      JSON.stringify({
        type: 'RELAY_PACKET',
        sessionId,
        packetId: layer1.id,
        incidentId: layer1.incidentId,
        layerId: layer1.layerId,
        sequenceNumber: layer1.sequenceNumber,
        cborBase64: bytesToBase64(layer1.encodedBytes),
      })
    );

    const [serverReceipt, incomingPkt] = await Promise.all([serverReceiptP, incomingPktP]);
    assert.equal(serverReceipt.packetId, layer1.id);
    assert.equal(serverReceipt.receiverOnline, true);

    // 7. Receiver validates, decrypts CBOR packet with AES-GCM + AAD, and returns HMAC-SHA-256 ACK
    const rxEngine = new ReceiverEngine('LAPTOP-RECEIVER', false);
    const rxResult = await rxEngine.processRawPacket(
      base64ToBytes(String(incomingPkt.cborBase64)),
      receiverCtx,
      Date.now()
    );
    assert.equal(rxResult.outcome, 'ACCEPTED');
    assert.ok(rxResult.ack);
    const decodedL1 = rxResult.incident?.layers[1]?.payload as Layer1Payload;
    assert.equal(decodedL1.incidentId, 'LIVE-INC-1');
    assert.equal(decodedL1.category, 'TRAPPED');
    assert.equal(rxResult.incident?.status, 'PARTIAL');
    assert.deepEqual(rxResult.incident?.missingLayers, [2, 3]);

    // 8. Receiver relays authenticated ACK back to Sender; Sender verifies HMAC-SHA-256
    const incomingAckP = waitForMessage(senderWs, (m) => m.type === 'INCOMING_ACK');
    receiverWs.send(
      JSON.stringify({
        type: 'RELAY_ACK',
        sessionId,
        packetId: layer1.id,
        sequenceNumber: rxResult.ack.seq,
        ackCborBase64: bytesToBase64(encodeAck(rxResult.ack)),
      })
    );

    const incomingAck = await incomingAckP;
    const ackObj = decodeAck(base64ToBytes(String(incomingAck.ackCborBase64)));
    const verified = await verifyAuthenticatedAck(senderCtx, ackObj);
    assert.equal(verified, true);
    assert.equal(ackObj.status, 'ACCEPTED');
    assert.equal(ackObj.receiverId, 'LAPTOP-RECEIVER');
  } finally {
    senderWs.close();
    receiverWs.close();
    await srv.close();
  }
});
