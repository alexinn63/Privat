'use strict';

// Seat letters in cabin order. Most airlines skip "I" (looks like "1").
const LETTERS = 'ABCDEFGHJK';

function normalizeSeat(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toUpperCase().replace(/\s+/g, '');
  const m = /^(\d{1,2})([A-HJK])$/.exec(s);
  if (!m) return null;
  const row = Number(m[1]);
  if (row < 1 || row > 99) return null;
  return `${row}${m[2]}`;
}

function parseSeat(seat) {
  const m = /^(\d{1,2})([A-HJK])$/.exec(seat);
  return m ? { row: Number(m[1]), letter: m[2] } : null;
}

function normalizeFlight(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
  // IATA airline code (2 chars, letters/digits) + 1-4 digit number, optional suffix letter.
  return /^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.test(s) ? s : null;
}

/**
 * Seats directly next to the companion in the same row.
 * We don't know the aircraft layout (where the aisles are), so this is a
 * suggestion only — the user can edit the list.
 */
function suggestNeighbors(companionSeat) {
  const p = parseSeat(companionSeat);
  if (!p) return [];
  const i = LETTERS.indexOf(p.letter);
  const out = [];
  if (i > 0) out.push(`${p.row}${LETTERS[i - 1]}`);
  if (i < LETTERS.length - 1) out.push(`${p.row}${LETTERS[i + 1]}`);
  return out;
}

/**
 * Find swap partners for `listing` among `others` (active listings on the
 * same flight). Listing shape:
 *   { id, user_id, seat, mode: 'together'|'flexible', wanted: string[] }
 *
 * Match types:
 *   mutual    — both want to sit with someone, and each holds the seat the other wants
 *   helper    — the other person is flexible and sits where I want to be
 *   needs_you — (for a flexible listing) someone wants exactly my seat
 */
function findMatches(listing, others) {
  const results = [];
  for (const o of others) {
    if (o.id === listing.id || o.user_id === listing.user_id) continue;
    if (listing.mode === 'together') {
      if (!listing.wanted.includes(o.seat)) continue;
      if (o.mode === 'flexible') {
        results.push({ listing: o, type: 'helper' });
      } else if (o.mode === 'together' && o.wanted.includes(listing.seat)) {
        results.push({ listing: o, type: 'mutual' });
      }
    } else if (listing.mode === 'flexible') {
      if (o.mode === 'together' && o.wanted.includes(listing.seat)) {
        results.push({ listing: o, type: 'needs_you' });
      }
    }
  }
  const rank = { mutual: 0, needs_you: 1, helper: 2 };
  results.sort((a, b) => rank[a.type] - rank[b.type] || a.listing.id - b.listing.id);
  return results;
}

module.exports = { normalizeSeat, normalizeFlight, suggestNeighbors, findMatches, parseSeat };
