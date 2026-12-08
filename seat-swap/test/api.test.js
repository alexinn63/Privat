'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { openDb } = require('../src/db');
const { createApp, normalizeContact } = require('../src/app');

function setup() {
  const db = openDb(':memory:');
  const sent = [];
  const notifier = {
    providers: { email: false, whatsapp: false, sms: false },
    async sendLoginCode() { return false; },
    async toUser(user, kind, m) {
      sent.push({ to: user.contact, kind, text: m.text });
      db.prepare('INSERT INTO notifications (user_id, channel, kind, payload) VALUES (?,?,?,?)').run(user.id, 'test', kind, JSON.stringify(m));
    },
  };
  const server = http.createServer(createApp(db, notifier));
  return new Promise((res) => server.listen(0, () => res({ server, sent, base: `http://127.0.0.1:${server.address().port}` })));
}

async function call(base, method, path, body, token) {
  const r = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json() };
}

async function login(base, contact, name, lang = 'en') {
  const a = await call(base, 'POST', '/api/auth/request', { contact });
  assert.equal(a.status, 200);
  const b = await call(base, 'POST', '/api/auth/verify', { contact, code: a.data.devCode, name, lang });
  assert.equal(b.status, 200);
  return b.data.token;
}

const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);

test('normalizeContact', () => {
  assert.deepEqual(normalizeContact('050-123-4567'), { contact: '+972501234567', type: 'phone' });
  assert.deepEqual(normalizeContact(' Ann@Mail.COM '), { contact: 'ann@mail.com', type: 'email' });
  assert.equal(normalizeContact('nope'), null);
});

test('full flow: two passengers find each other and agree', async () => {
  const { server, sent, base } = await setup();
  try {
    // wrong code is rejected
    await call(base, 'POST', '/api/auth/request', { contact: 'x@y.com' });
    assert.equal((await call(base, 'POST', '/api/auth/verify', { contact: 'x@y.com', code: '000000x', name: 'X' })).status, 400);

    const dana = await login(base, 'dana@example.com', 'Dana Cohen', 'he');
    const igor = await login(base, '052-111-2233', 'Igor', 'ru');
    assert.equal((await call(base, 'GET', '/api/listings')).status, 401);

    // Dana sits 12C, her son is in 25A, she wants 25B (auto-suggested)
    const d = await call(base, 'POST', '/api/listings', { flight_no: 'ly 5', flight_date: tomorrow, seat: '12c', mode: 'together', companion_seat: '25A' }, dana);
    assert.equal(d.status, 200, JSON.stringify(d.data));
    assert.deepEqual(d.data.wanted, ['25B']);
    assert.equal(d.data.matchCount, 0);

    // validation
    assert.equal((await call(base, 'POST', '/api/listings', { flight_no: 'LY5', flight_date: '2001-01-01', seat: '1A', mode: 'flexible' }, igor)).data.error, 'bad_date');
    assert.equal((await call(base, 'POST', '/api/listings', { flight_no: 'LY5', flight_date: tomorrow, seat: '12C', mode: 'flexible' }, igor)).data.error, 'seat_taken');

    // Igor sits in 25B and is flexible
    const i = await call(base, 'POST', '/api/listings', { flight_no: 'LY5', flight_date: tomorrow, seat: '25B', mode: 'flexible' }, igor);
    assert.equal(i.data.matchCount, 1);

    const m = await call(base, 'GET', `/api/listings/${d.data.id}/matches`, null, dana);
    assert.equal(m.data.length, 1);
    assert.equal(m.data[0].type, 'helper');
    assert.equal(m.data[0].name, 'Igor');
    assert.equal(m.data[0].contact, undefined); // contacts never exposed

    // Igor cannot see Dana's matches
    assert.equal((await call(base, 'GET', `/api/listings/${d.data.id}/matches`, null, igor)).status, 404);

    // Dana proposes; duplicate rejected; Igor is notified in Russian
    const o = await call(base, 'POST', '/api/offers', { from_listing: d.data.id, to_listing: i.data.id }, dana);
    assert.equal(o.status, 200);
    assert.equal((await call(base, 'POST', '/api/offers', { from_listing: d.data.id, to_listing: i.data.id }, dana)).data.error, 'offer_exists');
    assert.match(sent.at(-1).text, /просит поменяться/);
    assert.equal(sent.at(-1).to, '+972521112233');

    // Dana cannot accept her own offer
    assert.equal((await call(base, 'POST', `/api/offers/${o.data.id}/accept`, null, dana)).status, 403);

    const offers = await call(base, 'GET', '/api/offers', null, igor);
    assert.equal(offers.data[0].incoming, true);
    assert.equal(offers.data[0].their_name, 'Dana');

    assert.equal((await call(base, 'POST', `/api/offers/${o.data.id}/accept`, null, igor)).data.status, 'accepted');
    assert.equal(sent.filter((s) => s.kind === 'accepted').length, 2);
    assert.match(sent.find((s) => s.to === 'dana@example.com' && s.kind === 'accepted').text, /סוכם/);

    const after = await call(base, 'GET', '/api/listings', null, dana);
    assert.equal(after.data[0].status, 'matched');
    assert.equal((await call(base, 'POST', `/api/offers/${o.data.id}/decline`, null, igor)).data.error, 'offer_closed');

    const inbox = await call(base, 'GET', '/api/inbox', null, igor);
    assert.equal(inbox.data.length, 2);
  } finally {
    server.close();
  }
});
