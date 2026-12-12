import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface PairingSessionRecord {
  sessionId: string;
  pairingCode: string;
  senderDeviceId: string;
  senderPublicKey: string;
  receiverDeviceId: string | null;
  receiverPublicKey: string | null;
  senderConfirmed: number;
  receiverConfirmed: number;
  createdAt: number;
  updatedAt: number;
}

export interface BufferedFrameRecord {
  id: number;
  sessionId: string;
  targetDeviceId: string;
  dedupeKey: string;
  frameType: 'PACKET' | 'ACK';
  frameJson: string;
  createdAt: number;
}

export class RelayStore {
  private db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath = './data/windowwise.sqlite') {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      const resolved = path.resolve(dbPath);
      const dir = path.dirname(resolved);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.db = new DatabaseSync(resolved);
    } else {
      this.db = new DatabaseSync(':memory:');
    }
    this.initSchema();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pairing_sessions (
        session_id TEXT PRIMARY KEY,
        pairing_code TEXT UNIQUE NOT NULL,
        sender_device_id TEXT NOT NULL,
        sender_public_key TEXT NOT NULL,
        receiver_device_id TEXT,
        receiver_public_key TEXT,
        sender_confirmed INTEGER NOT NULL DEFAULT 0,
        receiver_confirmed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS buffered_frames (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        target_device_id TEXT NOT NULL,
        dedupe_key TEXT NOT NULL,
        frame_type TEXT NOT NULL,
        frame_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(session_id, target_device_id, dedupe_key)
      );

      CREATE INDEX IF NOT EXISTS idx_buffered_target
        ON buffered_frames(target_device_id, created_at);
    `);
  }

  createPairingSession(record: {
    sessionId: string;
    pairingCode: string;
    senderDeviceId: string;
    senderPublicKey: string;
    createdAt: number;
  }): PairingSessionRecord {
    const stmt = this.db.prepare(`
      INSERT INTO pairing_sessions (
        session_id, pairing_code, sender_device_id, sender_public_key,
        receiver_device_id, receiver_public_key, sender_confirmed, receiver_confirmed,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, NULL, 0, 0, ?, ?)
    `);
    stmt.run(
      record.sessionId,
      record.pairingCode,
      record.senderDeviceId,
      record.senderPublicKey,
      record.createdAt,
      record.createdAt
    );
    return this.getSessionById(record.sessionId)!;
  }

  getSessionByCode(code: string): PairingSessionRecord | null {
    const stmt = this.db.prepare(`
      SELECT
        session_id AS sessionId,
        pairing_code AS pairingCode,
        sender_device_id AS senderDeviceId,
        sender_public_key AS senderPublicKey,
        receiver_device_id AS receiverDeviceId,
        receiver_public_key AS receiverPublicKey,
        sender_confirmed AS senderConfirmed,
        receiver_confirmed AS receiverConfirmed,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM pairing_sessions
      WHERE pairing_code = ?
    `);
    const row = stmt.get(code) as PairingSessionRecord | undefined;
    return row ?? null;
  }

  getSessionById(sessionId: string): PairingSessionRecord | null {
    const stmt = this.db.prepare(`
      SELECT
        session_id AS sessionId,
        pairing_code AS pairingCode,
        sender_device_id AS senderDeviceId,
        sender_public_key AS senderPublicKey,
        receiver_device_id AS receiverDeviceId,
        receiver_public_key AS receiverPublicKey,
        sender_confirmed AS senderConfirmed,
        receiver_confirmed AS receiverConfirmed,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM pairing_sessions
      WHERE session_id = ?
    `);
    const row = stmt.get(sessionId) as PairingSessionRecord | undefined;
    return row ?? null;
  }

  attachReceiver(params: {
    sessionId: string;
    receiverDeviceId: string;
    receiverPublicKey: string;
    updatedAt: number;
  }): PairingSessionRecord | null {
    const stmt = this.db.prepare(`
      UPDATE pairing_sessions
      SET receiver_device_id = ?, receiver_public_key = ?,
          sender_confirmed = 0, receiver_confirmed = 0, updated_at = ?
      WHERE session_id = ?
    `);
    stmt.run(
      params.receiverDeviceId,
      params.receiverPublicKey,
      params.updatedAt,
      params.sessionId
    );
    return this.getSessionById(params.sessionId);
  }

  confirmFingerprint(params: {
    sessionId: string;
    role: 'SENDER' | 'RECEIVER';
    updatedAt: number;
  }): PairingSessionRecord | null {
    const stmt =
      params.role === 'SENDER'
        ? this.db.prepare(
            `UPDATE pairing_sessions SET sender_confirmed = 1, updated_at = ? WHERE session_id = ?`
          )
        : this.db.prepare(
            `UPDATE pairing_sessions SET receiver_confirmed = 1, updated_at = ? WHERE session_id = ?`
          );
    stmt.run(params.updatedAt, params.sessionId);
    return this.getSessionById(params.sessionId);
  }

  bufferFrame(params: {
    sessionId: string;
    targetDeviceId: string;
    dedupeKey: string;
    frameType: 'PACKET' | 'ACK';
    frameJson: string;
    createdAt: number;
  }): boolean {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO buffered_frames (
        session_id, target_device_id, dedupe_key, frame_type, frame_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    const res = stmt.run(
      params.sessionId,
      params.targetDeviceId,
      params.dedupeKey,
      params.frameType,
      params.frameJson,
      params.createdAt
    );
    return Number(res.changes) > 0;
  }

  popBufferedFrames(targetDeviceId: string): BufferedFrameRecord[] {
    const selectStmt = this.db.prepare(`
      SELECT
        id,
        session_id AS sessionId,
        target_device_id AS targetDeviceId,
        dedupe_key AS dedupeKey,
        frame_type AS frameType,
        frame_json AS frameJson,
        created_at AS createdAt
      FROM buffered_frames
      WHERE target_device_id = ?
      ORDER BY created_at ASC, id ASC
      LIMIT 200
    `);
    const rows = selectStmt.all(targetDeviceId) as unknown as BufferedFrameRecord[];
    if (rows.length > 0) {
      const delStmt = this.db.prepare(`DELETE FROM buffered_frames WHERE id = ?`);
      for (const row of rows) {
        delStmt.run(row.id);
      }
    }
    return rows;
  }

  getCounts() {
    const sessions = this.db
      .prepare(`SELECT COUNT(*) AS count FROM pairing_sessions`)
      .get() as { count: number };
    const buffered = this.db
      .prepare(`SELECT COUNT(*) AS count FROM buffered_frames`)
      .get() as { count: number };
    return {
      sessionCount: Number(sessions?.count ?? 0),
      bufferedCount: Number(buffered?.count ?? 0),
    };
  }

  close() {
    this.db.close();
  }
}
