'use strict';
/*
 * Mao card table server.
 * A virtual card table: it knows nothing about Mao rules. It is authoritative over
 * where every card is, who may touch it, which way up it is and who is holding it.
 * Every client only ever receives the values of cards it is allowed to see.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const PUB = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// ---- Table geometry (canonical, shared with the client) ----------------------
// The table is a disc of radius 1000 in canonical units; each client maps it to
// an ellipse on screen, rotated so that its own seat is at the bottom.
const R1 = 690;          // inner edge of a player's area
const R2 = 985;          // outer edge of a player's area
const TABLE_MAX = 880;   // furthest a card centre may lie from the middle: the whole card stays on the felt
const MAX_PLAYERS = 10;
const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const THEMES = ['classic', 'midnight', 'casino', 'cabin', 'neon'];
const SPREAD_MIN = 2, SPREAD_MAX = 6; // how many top cards a spread stack shows: a table setting, 3 to start with
const SPREAD_MS = 8000;   // and squares itself up again after 8 seconds
const DECK_CHOICES = ['auto', 1, 2, 3]; // 'auto': 1 deck up to 5 players, 2 from 6
const HAND_MIN = 1, HAND_MAX = 15;
const COLORS = ['#e8553f', '#3d8fe0', '#f2c230', '#3fbf6e', '#a66ee0', '#f08a2c', '#2ec4b6', '#ff77b7', '#9bd94a', '#d9d4c7'];

const span = (n) => Math.min((2 * Math.PI / n) * 0.86, 1.4);
const phi = (i, n) => (2 * Math.PI * i) / n;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function rot(x, y, a) { const c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; }

const rid = () => crypto.randomBytes(6).toString('base64url');
function shuffleRange(a, from, to) { // crypto Fisher-Yates over a[from..to)
  for (let i = to - 1; i > from; i--) {
    const j = from + crypto.randomInt(i - from + 1);
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function makeDeck(decks, jokers) {
  const out = [];
  for (let d = 0; d < decks; d++) {
    for (const s of SUITS) for (const r of RANKS) out.push({ s, r, up: false });
    if (jokers) { out.push({ s: 'R', r: 'JK', up: false }); out.push({ s: 'B', r: 'JK', up: false }); }
  }
  return shuffleRange(out, 0, out.length);
}
// What the next deal uses: the table's settings, with the hand size cut down if there aren't enough cards.
function dealPlan(room, n) {
  const decks = room.cfg.decks === 'auto' ? (n <= 5 ? 1 : 2) : room.cfg.decks;
  const total = decks * (52 + (room.cfg.jokers ? 2 : 0));
  const hand = Math.max(0, Math.min(room.cfg.hand, Math.floor((total - 2) / Math.max(1, n))));
  return { decks, total, hand };
}

// ---- Rooms --------------------------------------------------------------------
const rooms = new Map();
function newCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let c;
  do { c = ''; for (let i = 0; i < 5; i++) c += A[crypto.randomInt(A.length)]; } while (rooms.has(c));
  return c;
}
function newRoom() {
  const room = { code: newCode(), players: [], ents: new Map(), z: 1, emptySince: null, theme: 'classic', spreadN: 3,
    cfg: { decks: 'auto', hand: 7, jokers: false, pub: false, name: '' } }; // table settings for the next deal, and the public lobby
  rooms.set(room.code, room);
  addPile(room, 0, 0, makeDeck(1)); // a face-down deck to start with; Restart deals
  return room;
}
function addPile(room, x, y, cards, id) {
  const p = { kind: 'p', id: id || rid(), x, y, z: room.z++, cards, held: null, shuf: null };
  room.ents.set(p.id, p);
  return p;
}
function gather(e) { // a spread stack squares itself up again
  if (e && e.kind === 'p' && e.spread) { e.spread = false; clearTimeout(e.spT); }
}
function seatIndex(room, pid) { return room.players.findIndex((p) => p.id === pid); }
function areaAt(room, x, y, forPid) {
  const n = room.players.length, half = span(n) / 2;
  for (let i = 0; i < n; i++) {
    const [lx, ly] = rot(x, y, -phi(i, n));
    const r = Math.hypot(lx, ly);
    // dropping into your own area is a little forgiving at the edges (crowded hands)
    const own = forPid && room.players[i].id === forPid;
    if (r < R1 - (own ? 30 : 0)) continue;
    const a = Math.atan2(-lx, ly);
    const tol = own ? Math.min(60 / Math.max(r, 1), ((2 * Math.PI / n) - span(n)) / 2) : 0;
    if (Math.abs(a) <= half + tol) return { i, p: room.players[i], r, a };
  }
  return null;
}
function clampArea(n, r, a) {
  const half = span(n) / 2;
  r = clamp(r, R1 + 75, R2 - 100);
  const m = 56 / r;
  a = clamp(a, -half + m, half - m);
  return [-r * Math.sin(a), r * Math.cos(a)];
}
function stripPoint(n, i, a) { // on the felt right in front of a seat's area (clear of it even on a narrow phone)
  const r = R1 - 115;
  return rot(-r * Math.sin(a), r * Math.cos(a), phi(i, n));
}
function clampTable(x, y) {
  const r = Math.hypot(x, y);
  return r > TABLE_MAX ? [x * TABLE_MAX / r, y * TABLE_MAX / r] : [x, y];
}
function areaToCanon(room, e) {
  return rot(e.lx, e.ly, phi(seatIndex(room, e.owner), room.players.length));
}

// What a given player may know about an entity.
function view(e, pid) {
  if (e.kind === 'c') {
    const inArea = !!(e.owner && !e.held);
    const visible = e.owner ? e.owner === pid : e.card.up;
    const v = { k: 'c', id: e.id, x: Math.round(inArea ? e.lx : e.x), y: Math.round(inArea ? e.ly : e.y), l: inArea ? 1 : 0, o: e.owner, h: e.held, z: e.z, v: visible ? e.card.r + e.card.s : null };
    if (e.d !== undefined) v.d = e.d;
    return v;
  }
  const top = e.cards[e.cards.length - 1];
  const v = { k: 'p', id: e.id, x: Math.round(e.x), y: Math.round(e.y), n: e.cards.length, h: e.held, s: e.shuf, z: e.z, v: top.up ? top.r + top.s : null };
  // spread out: the few cards right under the top one slide out, face-down ones stay face down
  if (e.spread) v.sp = e.cards.slice(-e.spread, -1).reverse().map((c) => (c.up ? c.r + c.s : null));
  return v;
}

function send(p, msg) { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg)); }
function emit(room, ents, removed) {
  for (const p of room.players) if (p.on) send(p, { t: 'u', e: ents.map((e) => view(e, p.id)), r: removed || [] });
}
function playerList(room) { return room.players.map((p) => ({ id: p.id, name: p.name, color: p.color, on: p.on })); }
function broadcastPlayers(room) { for (const p of room.players) if (p.on) send(p, { t: 'pl', players: playerList(room) }); }
function snap(room, p, extra) {
  send(p, Object.assign({ t: 'snap', you: p.id, room: room.code, theme: room.theme, spreadN: room.spreadN, cfg: room.cfg, colors: COLORS, players: playerList(room), ents: [...room.ents.values()].map((e) => view(e, p.id)) }, extra || {}));
}

// Two players with the same name would be confusing: the second Sofie becomes "Sofie 2".
function uniqueName(room, name, self) {
  const taken = new Set(room.players.filter((p) => p !== self).map((p) => p.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let k = 2; ; k++) {
    const suffix = ' ' + k, cand = name.slice(0, 20 - suffix.length).trimEnd() + suffix;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
}
function addPlayer(room, name) {
  name = uniqueName(room, name);
  const used = new Set(room.players.map((p) => p.color));
  const p = { id: rid(), token: crypto.randomBytes(16).toString('hex'), name, color: COLORS.find((c) => !used.has(c)) || COLORS[0], ws: null, on: false };
  room.players.push(p);
  return p;
}
// When the number of seats changes, squeeze/spread every hand so it stays inside its (resized) area.
function refitHands(room, oldN) {
  const n = room.players.length;
  if (!oldN || oldN === n) return;
  const f = span(n) / span(oldN), changed = [];
  for (const e of room.ents.values()) {
    if (e.kind !== 'c' || !e.owner) continue;
    const fit = (lx, ly) => { const r = Math.hypot(lx, ly), a = Math.atan2(-lx, ly) * f; return clampArea(n, r, a); };
    if (e.from) [e.from.lx, e.from.ly] = fit(e.from.lx, e.from.ly);
    if (!e.held) { [e.lx, e.ly] = fit(e.lx, e.ly); changed.push(e); }
  }
  if (changed.length) emit(room, changed);
}
function attach(ws, room, p) {
  if (p.ws && p.ws !== ws) { const old = p.ws; old.player = null; send(p, { t: 'err', code: 'replaced' }); try { old.close(); } catch (_) {} }
  ws.room = room; ws.player = p; p.ws = ws; p.on = true; room.emptySince = null;
  send(p, { t: 'welcome', room: room.code, token: p.token, you: p.id });
  snap(room, p);
  broadcastPlayers(room);
}
function cleanName(n, max = 20) { return String(n || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max).trim(); }
const TABLE_NAME_MAX = 30;

// ---- Actions --------------------------------------------------------------------
// Where the cards of a hand go: rows that follow the curve of the hand area (back row first, each left to right).
// Straight rows would stick out past the curve at the ends and get pushed onto the other row.
function handSlots(n, m) {
  const half = span(n) / 2, out = [];
  if (!m) return out;
  // Rows from the back of the area to the front. Where the area curves a lot (few players), back rows are shorter
  // and sit in the middle, so on a phone they don't end up hidden behind the front row; where it is nearly flat
  // (many players), every row uses the full width because the room is needed.
  const layouts = [[830], [788, 882], [768, 826, 884], [766, 805, 845, 884]];
  const shrink = [[1], [0.45, 1], [0.32, 0.62, 1], [0.3, 0.5, 0.75, 1]];
  const curve = Math.min(1, Math.max(0, (half - 0.3) / 0.4));
  let rs, counts, usable;
  for (let li = 0; li < layouts.length; li++) {
    const L = layouts[li];
    rs = L; // arc length each row can use, clear of the area's sides
    usable = L.map((r, j) => 2 * (half - 62 / r) * r * (1 - (1 - shrink[li][j]) * curve));
    const tot = usable.reduce((a, b) => a + b, 0);
    let cum = 0, prev = 0; counts = usable.map((u) => { cum += u; const c = Math.round((m * cum) / tot) - prev; prev += c; return c; });
    const gap = Math.min(...usable.map((u, j) => (counts[j] > 1 ? u / (counts[j] - 1) : 1e9)));
    if (gap >= [40, 36, 30, 0][li]) break; // enough of each card's corner shows; a 4th row only for very big hands
  }
  rs.forEach((r, j) => {
    const c = counts[j]; if (!c) return;
    const step = c > 1 ? Math.min(96, usable[j] / (c - 1)) / r : 0;
    for (let k = 0; k < c; k++) { const a = (k - (c - 1) / 2) * step; out.push([Math.round(r * Math.sin(a)), Math.round(r * Math.cos(a))]); }
  });
  return out;
}
function restart(room, by) {
  for (const p of room.players) if (!p.on) releaseAll(room, p);
  room.players = room.players.filter((p) => p.on);
  const n = room.players.length;
  const plan = dealPlan(room, n);
  const deck = makeDeck(plan.decks, room.cfg.jokers);
  room.ents.clear();
  room.z = 1;
  const H = plan.hand, slots = handSlots(n, H); // a big hand gets more rows
  for (let k = 0; k < H; k++) {
    const [lx, ly] = slots[k];
    for (let i = 0; i < n; i++) {
      const card = deck.pop();
      const e = { kind: 'c', id: rid(), card, owner: room.players[i].id, lx, ly, held: null, x: 0, y: 0, z: room.z++, d: k * n + i };
      room.ents.set(e.id, e);
    }
  }
  const top = deck.pop(); top.up = true;
  // far enough apart that the two stacks don't overlap even on a narrow phone
  addPile(room, -100, 0, deck);
  addPile(room, 100, 0, [top]);
  const info = { x: -100, y: 0, hand: H, asked: room.cfg.hand, decks: plan.decks, jokers: room.cfg.jokers };
  for (const p of room.players) snap(room, p, { deal: info, by: by ? by.name : null, byId: by ? by.id : null });
  for (const e of room.ents.values()) delete e.d;
  broadcastPlayers(room);
}

function dropEnt(room, p, e, x, y, onto) {
  const n = room.players.length;
  x = clamp(+x || 0, -1100, 1100); y = clamp(+y || 0, -1100, 1100);
  let tgt = onto && onto !== e.id ? room.ents.get(onto) : null;
  if (!(tgt && tgt.kind === 'p' && !tgt.held && Math.hypot(tgt.x - x, tgt.y - y) < 260)) tgt = null;
  const reg = areaAt(room, x, y, p.id);
  e.held = null;
  if (e.kind === 'c') {
    if (tgt) {
      if (e.owner) e.card.up = true; // a card from your hand is played face up
      gather(tgt);
      tgt.cards.push(e.card); tgt.z = room.z++;
      room.ents.delete(e.id);
      emit(room, [tgt], [{ id: e.id, into: tgt.id }]);
    } else if (reg && reg.p.id === p.id) {
      e.owner = p.id; e.from = null;
      [e.lx, e.ly] = clampArea(n, reg.r, reg.a);
      e.z = room.z++;
      emit(room, [e]);
    } else {
      const [tx, ty] = reg ? stripPoint(n, reg.i, reg.a) : clampTable(x, y);
      if (e.owner) e.card.up = true;
      room.ents.delete(e.id);
      emit(room, [addPile(room, tx, ty, [e.card], e.id)]);
    }
  } else {
    if (tgt) {
      gather(tgt);
      for (const c of e.cards) tgt.cards.push(c);
      tgt.z = room.z++;
      room.ents.delete(e.id);
      emit(room, [tgt], [{ id: e.id, into: tgt.id }]);
    } else if (reg && reg.p.id === p.id && e.cards.length === 1) {
      const [lx, ly] = clampArea(n, reg.r, reg.a);
      const c = { kind: 'c', id: e.id, card: e.cards[0], owner: p.id, lx, ly, held: null, x: 0, y: 0, z: room.z++ };
      room.ents.set(c.id, c);
      emit(room, [c]);
    } else {
      [e.x, e.y] = reg ? stripPoint(n, reg.i, reg.a) : clampTable(x, y);
      e.z = room.z++;
      emit(room, [e]);
    }
  }
}

// A free spot right next to a stack for the card lifted off it: to the shuffler's right,
// left, towards them or away from them, whichever doesn't cover another stack or a hand area.
function freeSpotBeside(room, pile, p) {
  const a = phi(seatIndex(room, p.id), room.players.length);
  let fallback = null;
  for (const dist of [135, 250]) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1.25], [0, -1.25], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const [ox, oy] = rot(dx * dist, dy * dist * 0.85, a);
      const [x, y] = clampTable(pile.x + ox, pile.y + oy);
      if (areaAt(room, x, y)) continue;
      if (!fallback) fallback = [x, y];
      let free = true;
      for (const o of room.ents.values()) {
        if (o === pile || o.kind !== 'p') continue;
        if (Math.abs(o.x - x) < 105 && Math.abs(o.y - y) < 140) { free = false; break; }
      }
      if (free) return [x, y];
    }
  }
  return fallback || clampTable(pile.x + 135, pile.y);
}

function finishShuffle(room, e) {
  shuffleRange(e.cards, 0, e.cards.length); // the top card was already taken off when the shuffle started
  e.held = null; e.shuf = null;
  emit(room, [e]);
}

function releaseAll(room, p) {
  for (const e of [...room.ents.values()]) {
    if (e.held !== p.id) continue;
    if (e.kind === 'p') {
      if (e.shuf === p.id) { finishShuffle(room, e); continue; }
      e.held = null; emit(room, [e]);
    } else if (e.owner === p.id && e.from) {
      e.lx = e.from.lx; e.ly = e.from.ly; e.from = null; e.held = null; emit(room, [e]);
    } else {
      dropEnt(room, p, e, e.x, e.y, null);
    }
  }
}

// A player leaves the table for good: their hand goes face down under the biggest stack (or becomes a
// stack in the middle), their seat disappears and the other hands are fitted to the new seats.
function removePlayer(room, p, by) {
  releaseAll(room, p);
  const hand = [...room.ents.values()].filter((e) => e.kind === 'c' && e.owner === p.id);
  const removed = [], changed = [];
  if (hand.length) {
    const cards = hand.map((e) => { room.ents.delete(e.id); removed.push({ id: e.id }); e.card.up = false; return e.card; });
    shuffleRange(cards, 0, cards.length);
    const piles = [...room.ents.values()].filter((e) => e.kind === 'p' && !e.held);
    const under = piles.sort((a, b) => b.cards.length - a.cards.length)[0];
    if (under) { gather(under); under.cards.unshift(...cards); changed.push(under); }
    else changed.push(addPile(room, 0, 0, cards));
  }
  const oldN = room.players.length;
  room.players = room.players.filter((q) => q !== p);
  if (p.ws) { const w = p.ws; p.ws = null; w.player = null; w.room = null; }
  p.on = false;
  if (changed.length || removed.length) emit(room, changed, removed);
  broadcastPlayers(room);
  refitHands(room, oldN);
  for (const q of room.players) if (q.on) send(q, { t: 'gone', name: p.name, by: by && by !== p ? by.name : null, byId: by && by !== p ? by.id : null, cards: hand.length });
  if (!room.players.some((q) => q.on)) room.emptySince = Date.now();
}

function handle(ws, m) {
  if (!m || typeof m.t !== 'string') return;
  if (m.t === 'hb') return;
  if (m.t === 'create') {
    if (ws.player) return;
    const name = cleanName(m.name) || 'Player';
    const room = newRoom();
    room.cfg.pub = !!m.pub;
    room.cfg.name = cleanName(m.tname, TABLE_NAME_MAX);
    attach(ws, room, addPlayer(room, name));
    return;
  }
  if (m.t === 'join') {
    if (ws.player) return;
    const room = rooms.get(String(m.room || '').toUpperCase());
    if (!room) return ws.send(JSON.stringify({ t: 'err', code: 'noroom' }));
    const byTok = m.token && room.players.find((p) => p.token === m.token);
    if (byTok) return attach(ws, room, byTok);
    const name = cleanName(m.name);
    if (!name) return ws.send(JSON.stringify({ t: 'err', code: 'needname' }));
    if (room.players.length >= MAX_PLAYERS) return ws.send(JSON.stringify({ t: 'err', code: 'full' }));
    const oldN = room.players.length;
    const np = addPlayer(room, name);
    attach(ws, room, np);
    refitHands(room, oldN);
    return;
  }
  const p = ws.player, room = ws.room;
  if (!p || !room) return;
  const e = typeof m.id === 'string' ? room.ents.get(m.id) : null;
  switch (m.t) {
    case 'grab': { // whole entity: own hand card, single table card, or whole stack
      if (!e || e.held || (e.kind === 'c' && e.owner !== p.id)) return send(p, { t: 'deny', id: m.id });
      if (e.kind === 'c') { [e.x, e.y] = areaToCanon(room, e); e.from = { lx: e.lx, ly: e.ly }; }
      gather(e);
      e.held = p.id; e.z = room.z++;
      emit(room, [e]);
      break;
    }
    case 'take': { // top card of a stack
      const pile = typeof m.pile === 'string' ? room.ents.get(m.pile) : null;
      if (!pile || pile.kind !== 'p' || pile.held) return send(p, { t: 'deny', tmp: m.tmp });
      gather(pile);
      if (pile.cards.length === 1) {
        pile.held = p.id; pile.z = room.z++;
        send(p, { t: 'took', tmp: m.tmp, id: pile.id, k: 'p' });
        emit(room, [pile]);
      } else {
        const c = { kind: 'c', id: rid(), card: pile.cards.pop(), owner: null, held: p.id, x: pile.x, y: pile.y, z: room.z++ };
        room.ents.set(c.id, c);
        send(p, { t: 'took', tmp: m.tmp, id: c.id, k: 'c' });
        emit(room, [pile, c]);
      }
      break;
    }
    case 'mv': {
      if (!e || e.held !== p.id) return;
      const [x, y] = clampTable(clamp(Math.round(+m.x || 0), -1200, 1200), clamp(Math.round(+m.y || 0), -1200, 1200)).map(Math.round);
      e.x = x; e.y = y;
      const msg = JSON.stringify(m.f ? { t: 'mv', id: e.id, x, y, f: 1 } : { t: 'mv', id: e.id, x, y }); // f: it was thrown and is sliding
      for (const q of room.players) if (q !== p && q.on && q.ws && q.ws.readyState === 1) q.ws.send(msg);
      break;
    }
    case 'drop': {
      if (!e || e.held !== p.id || e.shuf) return;
      dropEnt(room, p, e, m.x, m.y, typeof m.onto === 'string' ? m.onto : null);
      break;
    }
    case 'sh': {
      if (!e || e.kind !== 'p') return send(p, { t: 'deny', id: m.id });
      if (m.on) {
        if (e.held || e.cards.length < 2) return send(p, { t: 'deny', id: m.id });
        // The top card comes off the pile, keeps the way it is facing, and is laid beside it
        // (to the shuffler's right). Everything under it turns face down and gets shuffled.
        gather(e);
        const top = e.cards.pop();
        const [tx, ty] = freeSpotBeside(room, e, p);
        const side = addPile(room, tx, ty, [top]);
        e.held = p.id; e.shuf = p.id; e.z = room.z++;
        for (const c of e.cards) c.up = false;
        emit(room, [e, side]);
      } else if (e.shuf === p.id) finishShuffle(room, e);
      break;
    }
    case 'spr': { // spread the top cards of a stack out a little so everyone can see them, or square it up
      if (!e || e.kind !== 'p' || e.held || e.cards.length < 2) return;
      if (e.spread) gather(e);
      else {
        e.spread = room.spreadN; // the number of top cards shown, everyone sees the same spread
        e.spT = setTimeout(() => { if (room.ents.get(e.id) === e && e.spread) { gather(e); emit(room, [e]); } }, SPREAD_MS);
      }
      emit(room, [e]);
      break;
    }
    case 'tidy': { // rearrange several cards of your own hand at once (sorting it); the order given is the new stacking order
      if (!Array.isArray(m.c) || m.c.length > 120) return;
      const n = room.players.length, changed = [];
      for (const it of m.c) {
        if (!Array.isArray(it)) continue;
        const c = room.ents.get(it[0]);
        if (!c || c.kind !== 'c' || c.owner !== p.id || c.held || changed.includes(c)) continue;
        const lx = clamp(+it[1] || 0, -1100, 1100), ly = clamp(+it[2] || 0, -1100, 1100);
        [c.lx, c.ly] = clampArea(n, Math.hypot(lx, ly), Math.atan2(-lx, ly));
        c.z = room.z++;
        changed.push(c);
      }
      if (changed.length) emit(room, changed);
      break;
    }
    case 'restart': restart(room, p); break;
    case 'theme': {
      if (!THEMES.includes(m.name) || room.theme === m.name) return;
      room.theme = m.name;
      for (const q of room.players) if (q.on) send(q, { t: 'th', theme: room.theme, by: p.name, byId: p.id });
      break;
    }
    case 'spreadn': { // table setting: how many top cards a spread shows (for everyone, like the theme)
      const n = Math.round(+m.n);
      if (!(n >= SPREAD_MIN && n <= SPREAD_MAX) || n === room.spreadN) return;
      room.spreadN = n;
      for (const q of room.players) if (q.on) send(q, { t: 'sn', n, by: p.name, byId: p.id });
      break;
    }
    case 'cfg': { // table settings: decks, cards each, jokers (used from the next deal) and the public lobby
      const k = m.key; let v = m.value;
      if (k === 'decks') { if (!DECK_CHOICES.includes(v)) return; }
      else if (k === 'hand') { v = Math.round(+v); if (!(v >= HAND_MIN && v <= HAND_MAX)) return; }
      else if (k === 'jokers' || k === 'pub') { if (typeof v !== 'boolean') return; }
      else if (k === 'name') { if (typeof v !== 'string') return; v = cleanName(v, TABLE_NAME_MAX); }
      else return;
      if (room.cfg[k] === v) return;
      room.cfg[k] = v;
      for (const q of room.players) if (q.on) send(q, { t: 'cfg', cfg: room.cfg, key: k, by: p.name, byId: p.id });
      break;
    }
    case 'me': { // change your own name and/or colour while seated
      let changed = false;
      if (m.name !== undefined) {
        const nm = cleanName(m.name);
        if (nm && nm !== p.name) { const was = p.name; p.name = uniqueName(room, nm, p); if (p.name !== was) { changed = true; for (const q of room.players) if (q.on && q !== p) send(q, { t: 'renamed', id: p.id, from: was, to: p.name }); } }
      }
      if (m.color !== undefined) {
        const free = COLORS.includes(m.color) && !room.players.some((q) => q !== p && q.color === m.color); // someone else's colour stays theirs
        if (free && m.color !== p.color) { p.color = m.color; changed = true; }
      }
      if (changed) broadcastPlayers(room);
      else send(p, { t: 'pl', players: playerList(room) }); // put the form back to what the table has
      break;
    }
    case 'kick': { // take an away player's seat away (only while they are away)
      const q = room.players.find((x) => x.id === m.pid);
      if (!q || q.on || q === p) return;
      removePlayer(room, q, p);
      break;
    }
    case 'leave': { // leave the table for good
      removePlayer(room, p, p);
      try { ws.send(JSON.stringify({ t: 'left' })); } catch (_) {} // the seat is gone, so tell this socket directly
      break;
    }
    case 'pt': { // live pointer: where this player's mouse or finger is, relayed to everyone else
      let msg;
      if (m.off) msg = { t: 'pt', id: p.id, off: 1 };
      else {
        const t = Date.now();
        if (t - (p.ptT || 0) < 20) return; // the client sends at most every 33ms; drop floods
        p.ptT = t;
        msg = { t: 'pt', id: p.id, x: clamp(Math.round(+m.x || 0), -1200, 1200), y: clamp(Math.round(+m.y || 0), -1200, 1200) };
        if (Number.isFinite(+m.k)) msg.k = Math.round(+m.k) % 1e9; // the sender's own clock, so others can replay the movement evenly
      }
      const out = JSON.stringify(msg);
      for (const q of room.players) if (q !== p && q.on && q.ws && q.ws.readyState === 1) q.ws.send(out);
      break;
    }
  }
}

function onClose(ws) {
  const p = ws.player, room = ws.room;
  if (!p || !room || p.ws !== ws) return;
  p.ws = null; p.on = false;
  releaseAll(room, p);
  broadcastPlayers(room);
  if (!room.players.some((q) => q.on)) room.emptySince = Date.now();
}

// ---- HTTP + WebSocket --------------------------------------------------------------
// Link previews need full addresses, so the page gets this site's own address filled in (whichever
// domain it was opened on). An invite link's preview names the table.
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function pagePreview(data, req, code) {
  const host = /^[A-Za-z0-9.:-]{1,253}$/.test(req.headers.host || '') ? req.headers.host : 'localhost';
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? 'https' : 'http';
  const origin = proto + '://' + host;
  let html = data.toString('utf8').split('__ORIGIN__').join(origin);
  if (code) {
    const room = rooms.get(code), tn = room && room.cfg.name ? esc(room.cfg.name) : '';
    html = html
      .replace('<meta property="og:title" content="Mao table">', `<meta property="og:title" content="${tn ? `Come sit at ${tn} (${code})` : `Come sit at my Mao table (${code})`}">`)
      .replace('<meta property="og:description" content="A shared card table for playing Mao with friends.">',
        '<meta property="og:description" content="Tap to take a seat. A shared card table: no rules, no buttons.">')
      .replace('<meta property="og:url" content="' + origin + '/">', `<meta property="og:url" content="${origin}/r/${code}">`);
  }
  return Buffer.from(html, 'utf8');
}
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (_) { res.writeHead(400); return res.end(); }
  if (pathname === '/health') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('ok'); }
  if (pathname === '/api/lobby') { // public tables with someone at them, fullest first
    const list = [];
    for (const room of rooms.values()) {
      if (!room.cfg.pub) continue;
      const online = room.players.filter((p) => p.on);
      if (!online.length) continue;
      list.push({ code: room.code, name: room.cfg.name, host: online[0].name, players: room.players.length, online: online.length, max: MAX_PLAYERS });
    }
    list.sort((a, b) => b.online - a.online);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(list.slice(0, 30)));
  }
  const invite = /^\/r\/([A-Za-z0-9]{1,8})\/?$/.exec(pathname);
  if (pathname === '/' || invite) pathname = '/index.html';
  const fp = path.normalize(path.join(PUB, pathname));
  if (!fp.startsWith(PUB + path.sep)) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    if (pathname === '/index.html') data = pagePreview(data, req, invite && invite[1].toUpperCase());
    res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8192 });
wss.on('connection', (ws) => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (buf) => {
    ws.alive = true;
    let m; try { m = JSON.parse(buf); } catch (_) { return; }
    try { handle(ws, m); } catch (err) { console.error('handle error', err); }
  });
  ws.on('close', () => onClose(ws));
  ws.on('error', () => {});
});

setInterval(() => { // drop dead connections so their seats show as "away"
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 20000);
setInterval(() => { // forget tables nobody has been at for 6 hours
  const now = Date.now();
  for (const [code, room] of rooms) if (room.emptySince && now - room.emptySince > 6 * 3600 * 1000) rooms.delete(code);
}, 10 * 60 * 1000);

server.listen(PORT, () => console.log(`Mao table listening on http://localhost:${PORT}`));
