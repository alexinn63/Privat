'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      contact TEXT NOT NULL UNIQUE,
      contact_type TEXT NOT NULL CHECK (contact_type IN ('email','phone')),
      name TEXT NOT NULL DEFAULT '',
      lang TEXT NOT NULL DEFAULT 'en',
      notify_channel TEXT NOT NULL DEFAULT 'email' CHECK (notify_channel IN ('email','whatsapp')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS login_codes (
      contact TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- One listing = one seat of one passenger on one flight.
    CREATE TABLE IF NOT EXISTS listings (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      flight_no TEXT NOT NULL,
      flight_date TEXT NOT NULL,
      seat TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('together','flexible')),
      companion_seat TEXT,
      wanted TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','matched','closed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_listings_flight ON listings(flight_no, flight_date, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_listings_seat_active
      ON listings(flight_no, flight_date, seat) WHERE status = 'active';

    CREATE TABLE IF NOT EXISTS offers (
      id INTEGER PRIMARY KEY,
      from_listing INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      to_listing INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','cancelled')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- In-app inbox + log of everything sent by email/WhatsApp/SMS.
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      delivered INTEGER NOT NULL DEFAULT 0,
      read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}

module.exports = { openDb };
