// Storage: built-in node:sqlite. One file under demo/var/ (or :memory: in tests).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, channel TEXT NOT NULL,
  started_at INTEGER NOT NULL, ended_at INTEGER, status TEXT NOT NULL DEFAULT 'awaiting_consent',
  life_safety INTEGER NOT NULL DEFAULT 0, summary TEXT, llm_messages TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS consents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, business_id TEXT NOT NULL,
  channel TEXT NOT NULL, decision TEXT NOT NULL, method TEXT NOT NULL, notice_text TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS transcript (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, role TEXT NOT NULL,
  text TEXT NOT NULL, source TEXT, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, business_id TEXT NOT NULL, conversation_id TEXT,
  name TEXT NOT NULL, callback_phone TEXT NOT NULL, service_address TEXT NOT NULL,
  job_type TEXT NOT NULL, description TEXT NOT NULL, preferred_window TEXT,
  slot_start INTEGER NOT NULL, slot_end INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'booked',
  created_at INTEGER NOT NULL, estimate_sent_at INTEGER
);
CREATE TABLE IF NOT EXISTS busy_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, business_id TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, label TEXT
);
CREATE TABLE IF NOT EXISTS messages_for_person (
  id INTEGER PRIMARY KEY AUTOINCREMENT, business_id TEXT NOT NULL, conversation_id TEXT,
  kind TEXT NOT NULL, name TEXT, callback_phone TEXT, body TEXT NOT NULL, urgent INTEGER NOT NULL DEFAULT 0,
  ai_processed INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open', at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, business_id TEXT NOT NULL, job_id INTEGER, to_phone TEXT NOT NULL,
  kind TEXT NOT NULL, body TEXT NOT NULL, original_body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL, approved_by TEXT, approved_at INTEGER, edited INTEGER NOT NULL DEFAULT 0, result TEXT
);
CREATE TABLE IF NOT EXISTS outbound (
  id INTEGER PRIMARY KEY AUTOINCREMENT, business_id TEXT NOT NULL, to_phone TEXT NOT NULL, kind TEXT NOT NULL,
  body TEXT NOT NULL, job_id INTEGER, draft_id INTEGER, conversation_id TEXT, approved_by TEXT, status TEXT NOT NULL,
  reason TEXT, created_at INTEGER NOT NULL, release_at INTEGER
);
CREATE TABLE IF NOT EXISTS sms (
  id INTEGER PRIMARY KEY AUTOINCREMENT, business_id TEXT NOT NULL, phone TEXT NOT NULL, direction TEXT NOT NULL,
  body TEXT NOT NULL, audit_id INTEGER, outbound_id INTEGER, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS opt_outs (
  business_id TEXT NOT NULL, phone TEXT NOT NULL, at INTEGER NOT NULL, keyword TEXT, PRIMARY KEY (business_id, phone)
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, business_id TEXT, actor TEXT NOT NULL,
  action TEXT NOT NULL, decision TEXT, reason TEXT, phone TEXT, ref TEXT, detail TEXT
);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  const addColumn = (table, col, type) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  };
  addColumn('outbound', 'conversation_id', 'TEXT');
  addColumn('conversations', 'caller_phone', 'TEXT');
  addColumn('conversations', 'lang', 'TEXT');
  for (const [c, t] of [['party_size', 'INTEGER'], ['requested_time', 'TEXT'], ['lang', 'TEXT'], ['responded_by', 'TEXT'], ['response_result', 'TEXT']]) addColumn('messages_for_person', c, t);
  return db;
}

export function all(db, sql, ...args) { return db.prepare(sql).all(...args).map((r) => ({ ...r })); }
export function get(db, sql, ...args) { const r = db.prepare(sql).get(...args); return r ? { ...r } : null; }
export function run(db, sql, ...args) { return db.prepare(sql).run(...args); }
