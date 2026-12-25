import { accessSync, chmodSync, constants, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';

const filename = resolve(process.env.DB_PATH || 'data/rescue.sqlite');
const databaseDirectory = dirname(filename);
try {
  mkdirSync(databaseDirectory, { recursive: true });
  accessSync(databaseDirectory, constants.W_OK);
} catch {
  throw new Error(`DB_PATH directory is not writable: ${databaseDirectory}`);
}

export const db = new Database(filename);
chmodSync(filename, 0o600);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    ndr_id TEXT NOT NULL,
    data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS timeline_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    type TEXT NOT NULL,
    data_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS timeline_events_conversation
    ON timeline_events(conversation_id, id);
  CREATE TABLE IF NOT EXISTS opt_out_hashes (
    opt_out_hash TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key TEXT PRIMARY KEY,
    ndr_id TEXT NOT NULL,
    action TEXT NOT NULL,
    body_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS conversations_ndr_id
    ON conversations(ndr_id);
`);
const optOutColumns = db.pragma('table_info(opt_out_hashes)');
if (optOutColumns.some(column => column.name === 'phone_hash')
  && !optOutColumns.some(column => column.name === 'opt_out_hash')) {
  db.exec('ALTER TABLE opt_out_hashes RENAME COLUMN phone_hash TO opt_out_hash');
}

const insertConversation = db.prepare(`
  INSERT INTO conversations (id, ndr_id, data_json, updated_at)
  VALUES (@id, @ndr_id, @data_json, @updated_at)
  ON CONFLICT(id) DO UPDATE SET
    ndr_id = excluded.ndr_id,
    data_json = excluded.data_json,
    updated_at = excluded.updated_at
`);
const insertEvent = db.prepare(`
  INSERT INTO timeline_events (conversation_id, at, type, data_json)
  VALUES (@conversation_id, @at, @type, @data_json)
`);
const insertIdempotencyKey = db.prepare(`
  INSERT INTO idempotency_keys (key, ndr_id, action, body_json, status, created_at, updated_at)
  VALUES (@key, @ndr_id, @action, @body_json, 'pending', @now, @now)
  ON CONFLICT(key) DO NOTHING
`);

export function saveConversation(id, ndrId, data) {
  insertConversation.run({
    id,
    ndr_id: String(ndrId),
    data_json: JSON.stringify(data),
    updated_at: new Date().toISOString()
  });
}

export function appendTimelineEvent(conversationId, event) {
  insertEvent.run({
    conversation_id: conversationId,
    at: event.at,
    type: event.type,
    data_json: JSON.stringify(Object.fromEntries(
      Object.entries(event).filter(([key]) => key !== 'at' && key !== 'type')
    ))
  });
}

export function loadConversations() {
  const rows = db.prepare('SELECT id, data_json FROM conversations ORDER BY updated_at').all();
  const events = db.prepare(`
    SELECT conversation_id, at, type, data_json
    FROM timeline_events ORDER BY id
  `).all();
  const timelineByConversation = new Map();
  for (const event of events) {
    const timeline = timelineByConversation.get(event.conversation_id) || [];
    timeline.push({ at: event.at, type: event.type, ...JSON.parse(event.data_json) });
    timelineByConversation.set(event.conversation_id, timeline);
  }
  return rows.map(row => ({
    id: row.id,
    data: JSON.parse(row.data_json),
    timeline: timelineByConversation.get(row.id) || []
  }));
}

export function findConversationIdByNdrId(ndrId) {
  return db.prepare('SELECT id FROM conversations WHERE ndr_id = ?').pluck().get(String(ndrId));
}

export function loadOptOutHashes() {
  return db.prepare('SELECT opt_out_hash FROM opt_out_hashes').pluck().all();
}

export function saveOptOutHash(optOutHash) {
  db.prepare('INSERT OR IGNORE INTO opt_out_hashes (opt_out_hash, created_at) VALUES (?, ?)')
    .run(optOutHash, new Date().toISOString());
}

export function saveIdempotencyKey(key, ndrId, action, body) {
  const now = new Date().toISOString();
  insertIdempotencyKey.run({
    key,
    ndr_id: String(ndrId),
    action,
    body_json: JSON.stringify(body),
    now
  });
}

export function updateIdempotencyStatus(key, status) {
  db.prepare('UPDATE idempotency_keys SET status = ?, updated_at = ? WHERE key = ?')
    .run(status, new Date().toISOString(), key);
}

export function getLastIdempotencyWrite(ndrId) {
  return db.prepare(`
    SELECT action, status, updated_at
    FROM idempotency_keys
    WHERE ndr_id = ?
    ORDER BY updated_at DESC, rowid DESC
    LIMIT 1
  `).get(String(ndrId)) || null;
}
