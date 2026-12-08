'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeSeat, normalizeFlight, suggestNeighbors, findMatches } = require('./matching');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const LANGS = ['en', 'he', 'ru'];

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

// ---------- server-side message texts (sent by email / WhatsApp) ----------
const MSG = {
  offer: {
    en: (a) => `Seat Swap: ${a.name} on flight ${a.flight} (${a.date}) asks to swap seats: your ${a.yourSeat} for their ${a.theirSeat}, so they can sit with their companion. Open the app to accept or decline.`,
    he: (a) => `Seat Swap: ${a.name} בטיסה ${a.flight} (${a.date}) מבקש/ת להחליף מקומות: המקום שלך ${a.yourSeat} תמורת ${a.theirSeat}, כדי לשבת ליד בן/בת הלוויה. היכנסו לאפליקציה כדי לאשר או לדחות.`,
    ru: (a) => `Seat Swap: ${a.name}, рейс ${a.flight} (${a.date}), просит поменяться местами: ваше ${a.yourSeat} на ${a.theirSeat}, чтобы сесть рядом со своим спутником. Откройте приложение, чтобы согласиться или отказаться.`,
  },
  accepted: {
    en: (a) => `Seat Swap: agreed! Flight ${a.flight} (${a.date}). You (${a.yourSeat}) and ${a.name} (${a.theirSeat}) swap seats. After boarding, tell the cabin crew and change seats.`,
    he: (a) => `Seat Swap: סוכם! טיסה ${a.flight} (${a.date}). את/ה (${a.yourSeat}) ו-${a.name} (${a.theirSeat}) מחליפים מקומות. לאחר העלייה למטוס עדכנו את צוות הדיילים והחליפו מקומות.`,
    ru: (a) => `Seat Swap: договорились! Рейс ${a.flight} (${a.date}). Вы (${a.yourSeat}) и ${a.name} (${a.theirSeat}) меняетесь местами. После посадки предупредите бортпроводников и пересядьте.`,
  },
  declined: {
    en: (a) => `Seat Swap: ${a.name} declined the swap on flight ${a.flight}. Check the app for other options.`,
    he: (a) => `Seat Swap: ${a.name} דחה/תה את ההחלפה בטיסה ${a.flight}. בדקו באפליקציה אפשרויות נוספות.`,
    ru: (a) => `Seat Swap: ${a.name} отказался(-ась) от обмена на рейсе ${a.flight}. Посмотрите другие варианты в приложении.`,
  },
};
const SUBJECT = { offer: 'Seat swap request', accepted: 'Seat swap agreed', declined: 'Seat swap declined' };

function msg(kind, user, args) {
  const lang = LANGS.includes(user.lang) ? user.lang : 'en';
  return { subject: SUBJECT[kind], text: MSG[kind][lang](args) };
}

// ---------- helpers ----------
function normalizeContact(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s.includes('@')) {
    const e = s.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? { contact: e, type: 'email' } : null;
  }
  let digits = s.replace(/[^\d+]/g, '');
  if (/^0\d{8,9}$/.test(digits)) digits = '+972' + digits.slice(1); // Israeli local format
  if (/^00\d+$/.test(digits)) digits = '+' + digits.slice(2);
  if (!digits.startsWith('+')) digits = '+' + digits;
  return /^\+\d{8,15}$/.test(digits) ? { contact: digits, type: 'phone' } : null;
}

function isValidFutureDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  const today = new Date().toISOString().slice(0, 10);
  const max = new Date(Date.now() + 366 * 864e5).toISOString().slice(0, 10);
  return s >= today && s <= max;
}

function firstName(name) {
  return (name || '').trim().split(/\s+/)[0] || '—';
}

function rowToListing(r) {
  return { ...r, wanted: JSON.parse(r.wanted) };
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 32 * 1024) throw new HttpError(413, 'too_large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'bad_json'); }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.normalize(path.join(PUBLIC_DIR, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403).end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, 'index.html');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

// ---------- app ----------
function createApp(db, notifier, { devCodes = true } = {}) {
  const q = {
    userByContact: db.prepare('SELECT * FROM users WHERE contact = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    insertUser: db.prepare('INSERT INTO users (contact, contact_type, name, lang, notify_channel) VALUES (?, ?, ?, ?, ?)'),
    upsertCode: db.prepare(`INSERT INTO login_codes (contact, code, expires_at, attempts) VALUES (?, ?, ?, 0)
      ON CONFLICT(contact) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at, attempts = 0`),
    getCode: db.prepare('SELECT * FROM login_codes WHERE contact = ?'),
    bumpAttempts: db.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE contact = ?'),
    delCode: db.prepare('DELETE FROM login_codes WHERE contact = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)'),
    session: db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'),
    delSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    listing: db.prepare('SELECT * FROM listings WHERE id = ?'),
    myListings: db.prepare("SELECT * FROM listings WHERE user_id = ? AND status != 'closed' ORDER BY flight_date, id"),
    flightListings: db.prepare("SELECT * FROM listings WHERE flight_no = ? AND flight_date = ? AND status = 'active'"),
    insertListing: db.prepare(`INSERT INTO listings (user_id, flight_no, flight_date, seat, mode, companion_seat, wanted, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    setListingStatus: db.prepare('UPDATE listings SET status = ? WHERE id = ?'),
    offer: db.prepare('SELECT * FROM offers WHERE id = ?'),
    pendingBetween: db.prepare(`SELECT * FROM offers WHERE status = 'pending' AND
      ((from_listing = ? AND to_listing = ?) OR (from_listing = ? AND to_listing = ?))`),
    insertOffer: db.prepare('INSERT INTO offers (from_listing, to_listing) VALUES (?, ?)'),
    setOfferStatus: db.prepare("UPDATE offers SET status = ?, updated_at = datetime('now') WHERE id = ?"),
    cancelOffersFor: db.prepare(`UPDATE offers SET status = 'cancelled', updated_at = datetime('now')
      WHERE status = 'pending' AND id != ? AND (from_listing IN (?, ?) OR to_listing IN (?, ?))`),
    myOffers: db.prepare(`SELECT o.*,
        fl.user_id AS from_user, fl.seat AS from_seat, fl.flight_no, fl.flight_date, fl.note AS from_note,
        tl.user_id AS to_user, tl.seat AS to_seat, tl.note AS to_note,
        fu.name AS from_name, tu.name AS to_name
      FROM offers o
      JOIN listings fl ON fl.id = o.from_listing JOIN listings tl ON tl.id = o.to_listing
      JOIN users fu ON fu.id = fl.user_id JOIN users tu ON tu.id = tl.user_id
      WHERE fl.user_id = ? OR tl.user_id = ?
      ORDER BY o.updated_at DESC, o.id DESC LIMIT 100`),
    inbox: db.prepare("SELECT id, kind, payload, read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50"),
    markRead: db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?'),
    updateUser: db.prepare('UPDATE users SET name = ?, lang = ?, notify_channel = ? WHERE id = ?'),
  };

  function auth(req) {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    const user = token && q.session.get(token);
    if (!user) throw new HttpError(401, 'unauthorized');
    return { user, token };
  }

  function publicUser(u) {
    return { id: u.id, contact: u.contact, contact_type: u.contact_type, name: u.name, lang: u.lang, notify_channel: u.notify_channel };
  }

  function matchesFor(listing) {
    const others = q.flightListings.all(listing.flight_no, listing.flight_date).map(rowToListing);
    return findMatches(listing, others);
  }

  function ownListing(user, id) {
    const row = q.listing.get(Number(id));
    if (!row || row.user_id !== user.id) throw new HttpError(404, 'not_found');
    return rowToListing(row);
  }

  const routes = {
    'GET /api/config': () => ({ providers: notifier.providers, devCodes }),

    'POST /api/auth/request': async (req, body) => {
      const c = normalizeContact(body.contact);
      if (!c) throw new HttpError(400, 'bad_contact');
      const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      q.upsertCode.run(c.contact, code, Date.now() + CODE_TTL_MS);
      const sent = await notifier.sendLoginCode(c.contact, c.type, code);
      const res = { contact: c.contact, isNew: !q.userByContact.get(c.contact) };
      // Prototype only: without a configured provider show the code on screen.
      if (!sent && devCodes) res.devCode = code;
      return res;
    },

    'POST /api/auth/verify': (req, body) => {
      const c = normalizeContact(body.contact);
      if (!c) throw new HttpError(400, 'bad_contact');
      const row = q.getCode.get(c.contact);
      if (!row || row.expires_at < Date.now() || row.attempts >= MAX_CODE_ATTEMPTS) throw new HttpError(400, 'code_expired');
      if (String(body.code || '').trim() !== row.code) { q.bumpAttempts.run(c.contact); throw new HttpError(400, 'bad_code'); }
      q.delCode.run(c.contact);
      let user = q.userByContact.get(c.contact);
      if (!user) {
        const name = String(body.name || '').trim().slice(0, 60);
        if (!name) throw new HttpError(400, 'name_required');
        const lang = LANGS.includes(body.lang) ? body.lang : 'en';
        q.insertUser.run(c.contact, c.type, name, lang, c.type === 'phone' ? 'whatsapp' : 'email');
        user = q.userByContact.get(c.contact);
      }
      const token = crypto.randomBytes(24).toString('hex');
      q.insertSession.run(token, user.id);
      return { token, user: publicUser(user) };
    },

    'POST /api/auth/logout': (req) => { const { token } = auth(req); q.delSession.run(token); return { ok: true }; },

    'GET /api/me': (req) => publicUser(auth(req).user),

    'PATCH /api/me': (req, body) => {
      const { user } = auth(req);
      const name = body.name !== undefined ? String(body.name).trim().slice(0, 60) : user.name;
      const lang = LANGS.includes(body.lang) ? body.lang : user.lang;
      let ch = ['email', 'whatsapp'].includes(body.notify_channel) ? body.notify_channel : user.notify_channel;
      if (ch === 'whatsapp' && user.contact_type !== 'phone') ch = 'email';
      if (!name) throw new HttpError(400, 'name_required');
      q.updateUser.run(name, lang, ch, user.id);
      return publicUser(q.userById.get(user.id));
    },

    'GET /api/suggest': (req, body, url) => {
      const seat = normalizeSeat(url.searchParams.get('companion') || '');
      return { wanted: seat ? suggestNeighbors(seat) : [] };
    },

    'GET /api/listings': (req) => {
      const { user } = auth(req);
      return q.myListings.all(user.id).map(rowToListing).map((l) => ({
        ...l, matchCount: l.status === 'active' ? matchesFor(l).length : 0,
      }));
    },

    'POST /api/listings': (req, body) => {
      const { user } = auth(req);
      const flight = normalizeFlight(body.flight_no);
      if (!flight) throw new HttpError(400, 'bad_flight');
      if (!isValidFutureDate(body.flight_date)) throw new HttpError(400, 'bad_date');
      const seat = normalizeSeat(body.seat);
      if (!seat) throw new HttpError(400, 'bad_seat');
      const mode = body.mode === 'flexible' ? 'flexible' : 'together';
      let companion = null;
      let wanted = [];
      if (mode === 'together') {
        companion = normalizeSeat(body.companion_seat);
        if (!companion || companion === seat) throw new HttpError(400, 'bad_companion');
        const list = Array.isArray(body.wanted) && body.wanted.length ? body.wanted : suggestNeighbors(companion);
        wanted = [...new Set(list.map(normalizeSeat).filter(Boolean))].filter((s) => s !== seat && s !== companion).slice(0, 6);
        if (!wanted.length) throw new HttpError(400, 'bad_wanted');
      }
      const note = String(body.note || '').trim().slice(0, 200);
      try {
        const r = q.insertListing.run(user.id, flight, body.flight_date, seat, mode, companion, JSON.stringify(wanted), note);
        const listing = rowToListing(q.listing.get(Number(r.lastInsertRowid)));
        return { ...listing, matchCount: matchesFor(listing).length };
      } catch (e) {
        if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'seat_taken');
        throw e;
      }
    },

    'DELETE /api/listings/:id': (req, body, url, params) => {
      const { user } = auth(req);
      const l = ownListing(user, params.id);
      q.setListingStatus.run('closed', l.id);
      db.prepare(`UPDATE offers SET status = 'cancelled', updated_at = datetime('now')
        WHERE status = 'pending' AND (from_listing = ? OR to_listing = ?)`).run(l.id, l.id);
      return { ok: true };
    },

    'GET /api/listings/:id/matches': (req, body, url, params) => {
      const { user } = auth(req);
      const l = ownListing(user, params.id);
      if (l.status !== 'active') return [];
      return matchesFor(l).map(({ listing: o, type }) => {
        const pending = q.pendingBetween.get(l.id, o.id, o.id, l.id);
        return {
          listing_id: o.id, type, seat: o.seat, mode: o.mode, note: o.note,
          name: firstName(q.userById.get(o.user_id).name),
          pendingOffer: pending ? { id: pending.id, outgoing: pending.from_listing === l.id } : null,
        };
      });
    },

    'POST /api/offers': async (req, body) => {
      const { user } = auth(req);
      const from = ownListing(user, body.from_listing);
      if (from.status !== 'active') throw new HttpError(409, 'listing_not_active');
      const match = matchesFor(from).find((m) => m.listing.id === Number(body.to_listing));
      if (!match) throw new HttpError(409, 'not_a_match');
      if (q.pendingBetween.get(from.id, match.listing.id, match.listing.id, from.id)) throw new HttpError(409, 'offer_exists');
      const r = q.insertOffer.run(from.id, match.listing.id);
      const target = q.userById.get(match.listing.user_id);
      await notifier.toUser(target, 'offer', {
        ...msg('offer', target, { name: firstName(user.name), flight: from.flight_no, date: from.flight_date, yourSeat: match.listing.seat, theirSeat: from.seat }),
        data: { offer_id: Number(r.lastInsertRowid) },
      });
      return { id: Number(r.lastInsertRowid), status: 'pending' };
    },

    'GET /api/offers': (req) => {
      const { user } = auth(req);
      return q.myOffers.all(user.id, user.id).map((o) => {
        const incoming = o.to_user === user.id;
        return {
          id: o.id, status: o.status, incoming, flight_no: o.flight_no, flight_date: o.flight_date,
          my_seat: incoming ? o.to_seat : o.from_seat,
          their_seat: incoming ? o.from_seat : o.to_seat,
          their_name: firstName(incoming ? o.from_name : o.to_name),
          their_note: incoming ? o.from_note : o.to_note,
          created_at: o.created_at, updated_at: o.updated_at,
        };
      });
    },

    'POST /api/offers/:id/:action': async (req, body, url, params) => {
      const { user } = auth(req);
      const o = q.offer.get(Number(params.id));
      if (!o) throw new HttpError(404, 'not_found');
      const from = rowToListing(q.listing.get(o.from_listing));
      const to = rowToListing(q.listing.get(o.to_listing));
      const isRecipient = to.user_id === user.id;
      const isSender = from.user_id === user.id;
      if (!isRecipient && !isSender) throw new HttpError(404, 'not_found');
      if (o.status !== 'pending') throw new HttpError(409, 'offer_closed');
      const action = params.action;

      if (action === 'cancel' && isSender) {
        q.setOfferStatus.run('cancelled', o.id);
        return { status: 'cancelled' };
      }
      if (action === 'decline' && isRecipient) {
        q.setOfferStatus.run('declined', o.id);
        const sender = q.userById.get(from.user_id);
        await notifier.toUser(sender, 'declined', msg('declined', sender, { name: firstName(user.name), flight: from.flight_no }));
        return { status: 'declined' };
      }
      if (action === 'accept' && isRecipient) {
        if (from.status !== 'active' || to.status !== 'active') throw new HttpError(409, 'listing_not_active');
        db.exec('BEGIN');
        try {
          q.setOfferStatus.run('accepted', o.id);
          q.setListingStatus.run('matched', from.id);
          q.setListingStatus.run('matched', to.id);
          q.cancelOffersFor.run(o.id, from.id, to.id, from.id, to.id);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); throw e; }
        const sender = q.userById.get(from.user_id);
        const base = { flight: from.flight_no, date: from.flight_date };
        await notifier.toUser(sender, 'accepted', msg('accepted', sender, { ...base, name: firstName(user.name), yourSeat: from.seat, theirSeat: to.seat }));
        await notifier.toUser(user, 'accepted', msg('accepted', user, { ...base, name: firstName(sender.name), yourSeat: to.seat, theirSeat: from.seat }));
        return { status: 'accepted' };
      }
      throw new HttpError(403, 'forbidden');
    },

    'GET /api/inbox': (req) => {
      const { user } = auth(req);
      const items = q.inbox.all(user.id).map((n) => ({ ...n, payload: JSON.parse(n.payload) }));
      q.markRead.run(user.id);
      return items;
    },
  };

  // Compile "METHOD /path/:param" into matchers.
  const table = Object.entries(routes).map(([key, fn]) => {
    const [method, pattern] = key.split(' ');
    const names = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$');
    return { method, re, names, fn };
  });

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) { if (req.method === 'GET') return serveStatic(req, res); res.writeHead(405).end(); return; }
    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    try {
      for (const r of table) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.names.map((n, i) => [n, m[i + 1]]));
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJson(req) : {};
        return send(200, await r.fn(req, body, url, params));
      }
      throw new HttpError(404, 'not_found');
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.code });
      console.error(e);
      return send(500, { error: 'server_error' });
    }
  };
}

module.exports = { createApp, normalizeContact };
