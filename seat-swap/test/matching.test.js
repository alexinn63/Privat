'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normalizeSeat, normalizeFlight, suggestNeighbors, findMatches } = require('../src/matching');

test('normalizeSeat', () => {
  assert.equal(normalizeSeat(' 23c '), '23C');
  assert.equal(normalizeSeat('05A'), '5A');
  assert.equal(normalizeSeat('23I'), null); // no row letter I
  assert.equal(normalizeSeat('100A'), null);
  assert.equal(normalizeSeat('A23'), null);
});

test('normalizeFlight', () => {
  assert.equal(normalizeFlight('ly 001'), 'LY001');
  assert.equal(normalizeFlight('6H-881'), '6H881');
  assert.equal(normalizeFlight('hello'), null);
});

test('suggestNeighbors skips I and respects edges', () => {
  assert.deepEqual(suggestNeighbors('24A'), ['24B']);
  assert.deepEqual(suggestNeighbors('24H'), ['24G', '24J']);
  assert.deepEqual(suggestNeighbors('24K'), ['24J']);
});

const L = (id, user_id, seat, mode, wanted = []) => ({ id, user_id, seat, mode, wanted });

test('together finds flexible helper sitting next to companion', () => {
  const me = L(1, 1, '12C', 'together', ['25B']);
  const r = findMatches(me, [me, L(2, 2, '25B', 'flexible'), L(3, 3, '30A', 'flexible')]);
  assert.deepEqual(r.map((m) => [m.listing.id, m.type]), [[2, 'helper']]);
});

test('mutual match ranks first; non-mutual "together" is skipped', () => {
  const me = L(1, 1, '12C', 'together', ['25B', '25C']);
  const others = [
    L(2, 2, '25C', 'flexible'),
    L(3, 3, '25B', 'together', ['12C', '12D']),
    L(4, 4, '25B', 'together', ['40A']), // wants something else — not a match
  ];
  const r = findMatches(me, others);
  assert.deepEqual(r.map((m) => [m.listing.id, m.type]), [[3, 'mutual'], [2, 'helper']]);
});

test('flexible sees who needs exactly their seat; own listings excluded', () => {
  const me = L(1, 1, '25B', 'flexible');
  const r = findMatches(me, [L(2, 2, '12C', 'together', ['25B']), L(3, 1, '9A', 'together', ['25B']), L(4, 4, '8A', 'flexible')]);
  assert.deepEqual(r.map((m) => [m.listing.id, m.type]), [[2, 'needs_you']]);
});
