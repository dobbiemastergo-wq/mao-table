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
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// ---- Table geometry (canonical, shared with the client) ----------------------
// The table is a disc of radius 1000 in canonical units; each client maps it to
// an ellipse on screen, rotated so that its own seat is at the bottom.
const R1 = 690;          // inner edge of a player's area
const R2 = 985;          // outer edge of a player's area
const TABLE_MAX = 925;   // furthest a card centre may lie from the middle
const MAX_PLAYERS = 10;
const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const THEMES = ['classic', 'midnight', 'casino', 'cabin', 'neon'];
// Decorations: table pieces anyone can move, to play house rules with.
//  die:    tap it to roll (the server rolls, so nobody can cheat)
//  portal: drop a single card on it and it pops out of a vent at a random free spot on the table
const DECOR = [['die', 330, -230], ['portal', -330, 230]];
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
function makeDeck(decks) {
  const out = [];
  for (let d = 0; d < decks; d++) for (const s of SUITS) for (const r of RANKS) out.push({ s, r, up: false });
  return shuffleRange(out, 0, out.length);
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
  const room = { code: newCode(), players: [], ents: new Map(), z: 1, emptySince: null, theme: 'classic' };
  rooms.set(room.code, room);
  for (const [type, x, y] of DECOR) {
    const d = { kind: 'd', id: rid(), type, x, y, z: room.z++, held: null, st: type === 'die' ? { v: 1 + crypto.randomInt(6), n: 0 } : { n: 0 } };
    room.ents.set(d.id, d);
  }
  addPile(room, 0, 0, makeDeck(1)); // a face-down deck to start with; Restart deals
  return room;
}
function addPile(room, x, y, cards, id) {
  const p = { kind: 'p', id: id || rid(), x, y, z: room.z++, cards, held: null, shuf: null };
  room.ents.set(p.id, p);
  return p;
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
function stripPoint(n, i, a) { // just inside a seat's area, on the strip towards the centre
  const r = R1 - 88;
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
  if (e.kind === 'd') {
    return { k: 'd', id: e.id, type: e.type, x: Math.round(e.x), y: Math.round(e.y), h: e.held, z: e.z, st: e.st };
  }
  if (e.kind === 'c') {
    const inArea = !!(e.owner && !e.held);
    const visible = e.owner ? e.owner === pid : e.card.up;
    const v = { k: 'c', id: e.id, x: Math.round(inArea ? e.lx : e.x), y: Math.round(inArea ? e.ly : e.y), l: inArea ? 1 : 0, o: e.owner, h: e.held, z: e.z, v: visible ? e.card.r + e.card.s : null };
    if (e.d !== undefined) v.d = e.d;
    return v;
  }
  const top = e.cards[e.cards.length - 1];
  const v = { k: 'p', id: e.id, x: Math.round(e.x), y: Math.round(e.y), n: e.cards.length, h: e.held, s: e.shuf, z: e.z, v: top.up ? top.r + top.s : null };
  if (e.warp) v.wp = e.warp; // it just came through the portal (clients animate it)
  return v;
}

function send(p, msg) { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg)); }
function emit(room, ents, removed) {
  for (const p of room.players) if (p.on) send(p, { t: 'u', e: ents.map((e) => view(e, p.id)), r: removed || [] });
}
function playerList(room) { return room.players.map((p) => ({ id: p.id, name: p.name, color: p.color, on: p.on })); }
function broadcastPlayers(room) { for (const p of room.players) if (p.on) send(p, { t: 'pl', players: playerList(room) }); }
function snap(room, p, extra) {
  send(p, Object.assign({ t: 'snap', you: p.id, room: room.code, theme: room.theme, players: playerList(room), ents: [...room.ents.values()].map((e) => view(e, p.id)) }, extra || {}));
}

function addPlayer(room, name) {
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
function cleanName(n) { return String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20); }

// ---- Actions --------------------------------------------------------------------
function restart(room, by) {
  for (const p of room.players) if (!p.on) releaseAll(room, p);
  room.players = room.players.filter((p) => p.on);
  const n = room.players.length;
  const deck = makeDeck(n <= 5 ? 1 : 2);
  const decor = [...room.ents.values()].filter((e) => e.kind === 'd'); // decorations stay where they are
  room.ents.clear();
  room.z = 1;
  for (const d of decor) { d.held = null; d.z = room.z++; room.ents.set(d.id, d); }
  const sp = Math.min(105, (span(n) * 840 - 130) / 6); // spread the hand as far as the area allows
  let d = 0;
  for (let k = 0; k < 7; k++) {
    for (let i = 0; i < n; i++) {
      const card = deck.pop();
      const e = { kind: 'c', id: rid(), card, owner: room.players[i].id, lx: (k - 3) * sp, ly: 820, held: null, x: 0, y: 0, z: room.z++, d: d++ };
      room.ents.set(e.id, e);
    }
  }
  const top = deck.pop(); top.up = true;
  addPile(room, -70, 0, deck);
  addPile(room, 70, 0, [top]);
  for (const p of room.players) snap(room, p, { deal: { x: -70, y: 0 }, by: by ? by.name : null });
  for (const e of room.ents.values()) delete e.d;
  broadcastPlayers(room);
}

function dropEnt(room, p, e, x, y, onto) {
  const n = room.players.length;
  x = clamp(+x || 0, -1100, 1100); y = clamp(+y || 0, -1100, 1100);
  let tgt = onto && onto !== e.id ? room.ents.get(onto) : null;
  if (tgt && tgt.kind === 'd') {
    const single = e.kind === 'c' || (e.kind === 'p' && e.cards.length === 1);
    if (tgt.type === 'portal' && single && Math.hypot(tgt.x - x, tgt.y - y) < 200) {
      const card = e.kind === 'c' ? e.card : e.cards[0];
      if (e.kind === 'c' && e.owner) card.up = true; // leaves a hand the same way as any card played
      const [vx, vy] = ventSpot(room, tgt);
      room.ents.delete(e.id);
      const out = addPile(room, vx, vy, [card], e.id);
      out.warp = tgt.id;
      emit(room, [out]);
      delete out.warp;
      return;
    }
    tgt = null;
  }
  if (!(tgt && tgt.kind === 'p' && !tgt.held && Math.hypot(tgt.x - x, tgt.y - y) < 260)) tgt = null;
  const reg = areaAt(room, x, y, p.id);
  e.held = null;
  if (e.kind === 'd') { // decorations can go anywhere on the table, hand areas included
    [e.x, e.y] = clampTable(x, y);
    e.z = room.z++;
    emit(room, [e]);
  } else if (e.kind === 'c') {
    if (tgt) {
      if (e.owner) e.card.up = true; // a card from your hand is played face up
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

// Where the portal spits a card out: a random free spot on the open table, away from the portal,
// never in a hand area and never on top of a stack or a decoration.
function ventSpot(room, portal) {
  let best = null, bestGap = -1;
  for (let k = 0; k < 40; k++) {
    const r = 560 * Math.sqrt(crypto.randomInt(1000001) / 1000000), a = crypto.randomInt(1000000) / 1000000 * 2 * Math.PI;
    const x = -r * Math.sin(a), y = r * Math.cos(a);
    if (Math.hypot(x - portal.x, y - portal.y) < 300) continue;
    let gap = Infinity;
    for (const o of room.ents.values()) {
      if (o.kind === 'c' && o.owner && !o.held) continue;
      gap = Math.min(gap, Math.max(Math.abs(o.x - x) / 110, Math.abs(o.y - y) / 150));
    }
    if (gap >= 1) return [Math.round(x), Math.round(y)];
    if (gap > bestGap) { bestGap = gap; best = [Math.round(x), Math.round(y)]; }
  }
  return best || [0, -400];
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

function handle(ws, m) {
  if (!m || typeof m.t !== 'string') return;
  if (m.t === 'hb') return;
  if (m.t === 'create') {
    if (ws.player) return;
    const name = cleanName(m.name) || 'Player';
    const room = newRoom();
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
      e.held = p.id; e.z = room.z++;
      emit(room, [e]);
      break;
    }
    case 'take': { // top card of a stack
      const pile = typeof m.pile === 'string' ? room.ents.get(m.pile) : null;
      if (!pile || pile.kind !== 'p' || pile.held) return send(p, { t: 'deny', tmp: m.tmp });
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
      const x = clamp(Math.round(+m.x || 0), -1200, 1200), y = clamp(Math.round(+m.y || 0), -1200, 1200);
      e.x = x; e.y = y;
      const msg = JSON.stringify({ t: 'mv', id: e.id, x, y });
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
        const top = e.cards.pop();
        const [tx, ty] = freeSpotBeside(room, e, p);
        const side = addPile(room, tx, ty, [top]);
        e.held = p.id; e.shuf = p.id; e.z = room.z++;
        for (const c of e.cards) c.up = false;
        emit(room, [e, side]);
      } else if (e.shuf === p.id) finishShuffle(room, e);
      break;
    }
    case 'restart': restart(room, p); break;
    case 'act': { // tap a decoration
      if (!e || e.kind !== 'd' || (e.held && e.held !== p.id)) return;
      const t = Date.now();
      if (t - (e.actT || 0) < 450) return;
      e.actT = t;
      if (e.type !== 'die') return;
      e.st.v = 1 + crypto.randomInt(6); e.st.n++; e.st.by = p.name;
      emit(room, [e]);
      break;
    }
    case 'theme': {
      if (!THEMES.includes(m.name) || room.theme === m.name) return;
      room.theme = m.name;
      for (const q of room.players) if (q.on) send(q, { t: 'th', theme: room.theme, by: p.name });
      break;
    }
    case 'pt': { // live pointer: where this player's mouse or finger is, relayed to everyone else
      let msg;
      if (m.off) msg = { t: 'pt', id: p.id, off: 1 };
      else {
        const t = Date.now();
        if (t - (p.ptT || 0) < 40) return; // the client sends at most every 80ms; drop floods
        p.ptT = t;
        msg = { t: 'pt', id: p.id, x: clamp(Math.round(+m.x || 0), -1200, 1200), y: clamp(Math.round(+m.y || 0), -1200, 1200) };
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
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (_) { res.writeHead(400); return res.end(); }
  if (pathname === '/health') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('ok'); }
  if (pathname === '/' || /^\/r\/[A-Za-z0-9]{1,8}\/?$/.test(pathname)) pathname = '/index.html';
  const fp = path.normalize(path.join(PUB, pathname));
  if (!fp.startsWith(PUB + path.sep)) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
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
