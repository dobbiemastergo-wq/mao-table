// Automated server checks: run with the server on PORT (default 3123).
//   node test/check.js
// Simulates players over WebSockets and inspects every message each one receives.
'use strict';
const WebSocket = require('ws');
const URL = 'ws://localhost:' + (process.env.PORT || 3123) + '/ws';
let fails = 0;
const ok = (c, msg) => { console.log((c ? '  ok   ' : '  FAIL ') + msg); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client(name) {
  const c = { name, msgs: [], ents: new Map(), players: [], ws: new WebSocket(URL) };
  c.ws.on('message', (d) => {
    const m = JSON.parse(d); c.msgs.push(m);
    if (m.t === 'welcome') { c.id = m.you; c.room = m.room; c.token = m.token; }
    if (m.t === 'snap') { c.ents = new Map(m.ents.map((e) => [e.id, e])); c.players = m.players; }
    if (m.t === 'pl') c.players = m.players;
    if (m.t === 'u') { for (const e of m.e) c.ents.set(e.id, e); for (const r of m.r) c.ents.delete(r.id); }
    if (m.t === 'mv') { const e = c.ents.get(m.id); if (e) { e.x = m.x; e.y = m.y; } }
  });
  c.open = new Promise((r) => c.ws.on('open', r));
  c.send = (m) => c.ws.send(JSON.stringify(m));
  c.last = (t) => [...c.msgs].reverse().find((m) => m.t === t);
  return c;
}
// every value a client has ever been told about
function seenValues(c, since = 0) {
  const out = [];
  for (const m of c.msgs.slice(since)) {
    const list = m.t === 'snap' ? m.ents : m.t === 'u' ? m.e : [];
    for (const e of list) if (e.v) out.push(e);
  }
  return out;
}
const mine = (c) => [...c.ents.values()].filter((e) => e.k === 'c' && e.o === c.id);
const piles = (c) => [...c.ents.values()].filter((e) => e.k === 'p');

async function join(code, name) { const c = client(name); await c.open; c.send({ t: 'join', room: code, name }); await sleep(120); return c; }

(async () => {
  console.log('Room + joining');
  const A = client('Ann'); await A.open; A.send({ t: 'create', name: 'Ann' }); await sleep(150);
  ok(/^[A-Z0-9]{5}$/.test(A.room), 'room code ' + A.room);
  const B = await join(A.room, 'Bob'), C = await join(A.room, 'Cas');
  ok(A.players.length === 3, '3 players seated');

  console.log('Live pointers');
  A.send({ t: 'pt', x: 123, y: -45 }); await sleep(80);
  ok(B.last('pt') && B.last('pt').id === A.id && B.last('pt').x === 123 && B.last('pt').y === -45, 'others see where Ann points');
  ok(C.last('pt') && C.last('pt').id === A.id, 'everyone else too');
  ok(!A.last('pt'), 'Ann does not get her own pointer back');
  await sleep(50); A.send({ t: 'pt', x: 99999, y: 'x' }); await sleep(80);
  ok(B.last('pt').x === 1200 && B.last('pt').y === 0, 'pointer coordinates are clamped and cleaned');
  A.send({ t: 'pt', off: 1 }); await sleep(80);
  ok(B.last('pt').off === 1 && B.last('pt').id === A.id, 'pointer can be hidden');
  { const n0 = B.msgs.length; for (let i = 0; i < 20; i++) A.send({ t: 'pt', x: i, y: i }); await sleep(100);
    ok(B.msgs.length - n0 <= 2, 'a flood of pointer messages is dropped, got ' + (B.msgs.length - n0)); }

  console.log('Restart with 3 players (1 deck)');
  let mark = [A, B, C].map((c) => c.msgs.length);
  A.send({ t: 'restart' }); await sleep(200);
  for (const c of [A, B, C]) {
    const vals = seenValues(c, mark[[A, B, C].indexOf(c)]);
    const own = mine(c);
    ok(own.length === 7 && own.every((e) => e.v), `${c.name} sees own 7 cards`);
    const others = [...c.ents.values()].filter((e) => e.k === 'c' && e.o !== c.id);
    ok(others.length === 14 && others.every((e) => e.v === null), `${c.name} sees 14 other hand cards as backs only`);
    ok(vals.length === 8, `${c.name} received exactly 8 values (7 own + discard top), got ${vals.length}`);
  }
  const deck = piles(A).find((p) => p.n > 1), disc = piles(A).find((p) => p.n === 1);
  ok(deck.n === 52 - 21 - 1 && deck.v === null, 'draw stack 30 face down');
  ok(disc && disc.v, 'discard top face up: ' + (disc && disc.v));

  console.log('Draw a face-down card');
  mark = [A, B, C].map((c) => c.msgs.length);
  B.send({ t: 'take', pile: deck.id, tmp: 't1' }); await sleep(100);
  const took = B.last('took');
  ok(took && took.id, 'take confirmed');
  const drawn = B.ents.get(took.id);
  ok(drawn && drawn.v === null, 'card dragged from face-down stack is face down even for the dragger');
  B.send({ t: 'mv', id: took.id, x: 0, y: 300 }); await sleep(60);
  ok(A.ents.get(took.id).y === 300, 'others see live movement');
  // drop into Bob's own area: Bob's seat index 1 of 3 -> canonical = rotate((0,840), 120deg)
  const ang = 2 * Math.PI / 3, bx = -840 * Math.sin(ang), by = 840 * Math.cos(ang);
  B.send({ t: 'drop', id: took.id, x: Math.round(bx), y: Math.round(by) }); await sleep(100);
  ok(B.ents.get(took.id).o === B.id && B.ents.get(took.id).v, 'lands in own area face up for owner');
  ok(A.ents.get(took.id).v === null && C.ents.get(took.id).v === null, 'others still see a back');
  ok(seenValues(A, mark[0]).length === 0 && seenValues(C, mark[2]).length === 0, 'no values leaked to others while drawing');

  console.log('Permissions');
  const annCard = mine(A)[0];
  B.send({ t: 'grab', id: annCard.id }); await sleep(80);
  ok(B.last('deny') && B.last('deny').id === annCard.id, "Bob can't grab Ann's hand card");
  B.send({ t: 'mv', id: annCard.id, x: 0, y: 0 }); B.send({ t: 'drop', id: annCard.id, x: 0, y: 0 }); await sleep(80);
  ok(A.ents.get(annCard.id).o === A.id && A.ents.get(annCard.id).l === 1, "Ann's card unchanged after Bob's attempts");

  console.log('Locks');
  C.send({ t: 'grab', id: deck.id }); await sleep(60);
  B.send({ t: 'grab', id: deck.id }); await sleep(60);
  B.send({ t: 'take', pile: deck.id, tmp: 't2' }); await sleep(60);
  ok(A.ents.get(deck.id).h === C.id, 'first grab wins (Cas holds the stack)');
  ok(B.msgs.filter((m) => m.t === 'deny').length >= 2, 'Bob denied grab and take while locked');

  console.log('Whole-stack move');
  mark = [A, B, C].map((c) => c.msgs.length);
  C.send({ t: 'mv', id: deck.id, x: 200, y: -150 }); await sleep(50);
  ok(A.ents.get(deck.id).x === 200, 'stack moves live for others');
  // try to drop the whole stack into Cas's own area -> must stay on table
  const a2 = 4 * Math.PI / 3;
  C.send({ t: 'drop', id: deck.id, x: Math.round(-840 * Math.sin(a2)), y: Math.round(840 * Math.cos(a2)) }); await sleep(80);
  const dd = A.ents.get(deck.id);
  ok(dd && dd.k === 'p' && Math.hypot(dd.x, dd.y) < 690, 'whole stack cannot be dropped into an area (pushed to strip)');
  ok([A, B, C].every((c, i) => seenValues(c, mark[i]).length === 0), 'no values revealed by moving a face-down stack');

  console.log('Play a card from hand');
  const play = mine(A)[1];
  A.send({ t: 'grab', id: play.id }); await sleep(50);
  ok(B.ents.get(play.id).v === null, 'card held from hand still hidden from others');
  A.send({ t: 'drop', id: play.id, x: 70, y: 0, onto: disc.id }); await sleep(80);
  ok(B.ents.get(disc.id).v === play.v && B.ents.get(disc.id).n === 2, 'played onto discard face up for everyone: ' + play.v);
  ok(!B.ents.has(play.id), 'card merged into stack');

  console.log('Hold-to-shuffle (top card comes off, keeps its facing)');
  mark = [A, B, C].map((c) => c.msgs.length);
  const discN = A.ents.get(disc.id).n, before = new Set(A.ents.keys());
  B.send({ t: 'sh', id: disc.id, on: 1 }); await sleep(80);
  const lifted = [...A.ents.values()].find((e) => e.k === 'p' && !before.has(e.id));
  ok(lifted && lifted.n === 1 && lifted.v === play.v, 'face-up top card lifted off and still face up beside the pile (' + (lifted && lifted.v) + ')');
  ok(lifted && Math.hypot(lifted.x - disc.x, lifted.y - disc.y) > 100, 'lifted card lies next to the pile, not on it');
  ok(A.ents.get(disc.id).v === null && A.ents.get(disc.id).n === discN - 1 && A.ents.get(disc.id).s === B.id, 'rest of the stack turned face down, everyone sees who shuffles');
  A.send({ t: 'take', pile: disc.id, tmp: 'x' }); await sleep(50);
  ok(A.last('deny') && A.last('deny').tmp === 'x', 'stack being shuffled is held by the shuffler');
  B.send({ t: 'sh', id: disc.id, on: 0 }); await sleep(60);
  ok(A.ents.get(disc.id).s === null && A.ents.get(disc.id).v === null, 'shuffle end: shuffled stack still face down');
  ok([A, B, C].every((c, i) => seenValues(c, mark[i]).every((e) => e.v === play.v)), 'only the already-visible top card value appears in messages');
  // a face-down top card stays face down
  mark = [A, B, C].map((c) => c.msgs.length);
  const deckN = A.ents.get(deck.id).n, before2 = new Set(A.ents.keys());
  C.send({ t: 'sh', id: deck.id, on: 1 }); await sleep(80);
  const lifted2 = [...A.ents.values()].find((e) => e.k === 'p' && !before2.has(e.id));
  ok(lifted2 && lifted2.v === null && A.ents.get(deck.id).n === deckN - 1, 'face-down top card lifted off and stays face down');
  C.send({ t: 'sh', id: deck.id, on: 0 }); await sleep(60);
  ok([A, B, C].every((c, i) => seenValues(c, mark[i]).length === 0), 'no values in any message when shuffling a face-down stack');

  console.log('Spread the top cards of a stack');
  {
    const top2 = mine(A)[0];
    A.send({ t: 'grab', id: top2.id }); await sleep(40);
    A.send({ t: 'drop', id: top2.id, x: lifted.x, y: lifted.y, onto: lifted.id }); await sleep(80);
    mark = [A, B, C].map((c) => c.msgs.length);
    B.send({ t: 'spr', id: lifted.id }); await sleep(80);
    const L = A.ents.get(lifted.id);
    ok(L.n === 2 && L.v === top2.v && Array.isArray(L.sp) && L.sp.length === 1 && L.sp[0] === play.v, 'everyone sees the card under the top of a face-up stack (' + (L.sp && L.sp.join()) + ')');
    ok(C.ents.get(lifted.id).sp && C.ents.get(lifted.id).sp[0] === play.v, 'the spread is the same for everyone');
    B.send({ t: 'spr', id: deck.id }); await sleep(80);
    const D = A.ents.get(deck.id);
    ok(D.sp && D.sp.length === 2 && D.sp.every((v) => v === null), 'a face-down stack spreads as backs only: no hidden values sent');
    B.send({ t: 'take', pile: deck.id, tmp: 'sp1' }); await sleep(80);
    ok(!A.ents.get(deck.id).sp, 'taking a card squares the stack up again');
    const tk = B.last('took');
    B.send({ t: 'drop', id: tk.id, x: deck.x, y: deck.y, onto: deck.id }); await sleep(80);
    B.send({ t: 'spr', id: lifted.id }); await sleep(80);
    ok(!A.ents.get(lifted.id).sp, 'double-clicking again squares it up');
    C.send({ t: 'grab', id: deck.id }); await sleep(50); B.send({ t: 'spr', id: deck.id }); await sleep(60);
    ok(!A.ents.get(deck.id).sp, "a stack someone is holding can't be spread");
    C.send({ t: 'drop', id: deck.id, x: deck.x, y: deck.y }); await sleep(60);
    ok(A.msgs.find((m) => m.t === 'snap').spreadN === 3, 'a spread shows 3 cards to start with');
    C.send({ t: 'spreadn', n: 5 }); await sleep(60);
    ok([A, B, C].every((c) => c.last('sn') && c.last('sn').n === 5 && c.last('sn').by === 'Cas'), 'anyone can change the spread size, and everyone is told');
    B.send({ t: 'spr', id: deck.id }); await sleep(60);
    ok(A.ents.get(deck.id).sp.length === 4 && C.ents.get(deck.id).sp.length === 4, 'now a spread shows the top 5 cards, for everyone');
    B.send({ t: 'spr', id: deck.id }); await sleep(40);
    const nSn = A.msgs.filter((m) => m.t === 'sn').length;
    for (const bad of [1, 7, 'x', null, 3.7e9]) C.send({ t: 'spreadn', n: bad });
    C.send({ t: 'spreadn', n: 5 }); await sleep(80);
    ok(A.msgs.filter((m) => m.t === 'sn').length === nSn, 'sizes outside 2-6, nonsense and no-change are ignored');
    C.send({ t: 'spreadn', n: 2 }); await sleep(40); B.send({ t: 'spr', id: deck.id }); await sleep(60);
    ok(A.ents.get(deck.id).sp.length === 1, 'size 2 shows just the card under the top');
    B.send({ t: 'spr', id: deck.id }); C.send({ t: 'spreadn', n: 3 }); await sleep(60);
  }

  console.log('Tidy a hand');
  {
    const hand = mine(B), n = hand.length;
    mark = [A, B, C].map((c) => c.msgs.length);
    const items = hand.map((e, k) => [e.id, Math.round((k - (n - 1) / 2) * 40), 830]).reverse();
    B.send({ t: 'tidy', c: items }); await sleep(100);
    const got = mine(B);
    ok(items.every(([id, x, y]) => { const e = B.ents.get(id); return Math.abs(e.x - x) < 2 && Math.abs(e.y - y) < 2; }), 'Bob\'s cards moved to the new places');
    ok(items.every(([id], i) => i === 0 || B.ents.get(id).z > B.ents.get(items[i - 1][0]).z), 'stacked in the order given');
    ok(got.length === n && [...A.ents.values()].filter((e) => e.o === B.id).every((e) => e.v === null), 'still hidden from the others');
    ok(seenValues(A, mark[0]).length === 0 && seenValues(C, mark[2]).length === 0, 'no values leaked by tidying');
    const ann = mine(A)[0], ax = ann.x;
    B.send({ t: 'tidy', c: [[ann.id, 0, 830]] }); await sleep(80);
    ok(A.ents.get(ann.id).x === ax && A.ents.get(ann.id).o === A.id, "Bob can't rearrange Ann's hand");
    B.send({ t: 'tidy', c: [[hand[0].id, 99999, -5]] }); await sleep(80);
    const h0 = B.ents.get(hand[0].id), r0 = Math.hypot(h0.x, h0.y);
    ok(r0 >= 760 && r0 <= 890 && h0.l === 1, 'wild positions are kept inside the area (r=' + Math.round(r0) + ')');
    B.send({ t: 'tidy', c: 'x' }); B.send({ t: 'tidy', c: [[1, 2], null, ['nope', 0, 0]] }); await sleep(60);
    ok(A.ws.readyState === 1 && B.ws.readyState === 1, 'bad tidy messages are ignored');
  }

  console.log('Thrown cards');
  {
    A.send({ t: 'take', pile: deck.id, tmp: 'fl' }); await sleep(60);
    const tk = A.last('took');
    A.send({ t: 'mv', id: tk.id, x: 100, y: 50, f: 1 }); await sleep(50);
    ok(B.last('mv').f === 1 && B.last('mv').x === 100, 'others are told the card is flying (for the trail)');
    A.send({ t: 'mv', id: tk.id, x: 120, y: 60 }); await sleep(50);
    ok(B.last('mv').f === undefined, 'a normal drag is not a throw');
    A.send({ t: 'drop', id: tk.id, x: 120, y: 60 }); await sleep(60);
    ok(B.ents.get(tk.id) && B.ents.get(tk.id).h === null, 'the thrown card lands');
    A.send({ t: 'grab', id: tk.id }); await sleep(40);
    A.send({ t: 'mv', id: tk.id, x: 1200, y: -1200 }); await sleep(50);
    ok(Math.hypot(B.last('mv').x, B.last('mv').y) <= 881, 'a card dragged past the edge stays on the table for everyone');
    A.send({ t: 'drop', id: tk.id, x: -1100, y: 30 }); await sleep(60);
    const off = B.ents.get(tk.id);
    ok(off && Math.hypot(off.x, off.y) <= 881, 'and is put down on the felt, not off the table (r=' + Math.round(Math.hypot(off.x, off.y)) + ')');
  }

  console.log('Table theme');
  A.send({ t: 'theme', name: 'neon' }); await sleep(80);
  ok(B.last('th') && B.last('th').theme === 'neon' && B.last('th').by === 'Ann' && C.last('th').theme === 'neon', 'a theme change reaches everyone');
  A.send({ t: 'theme', name: '<img>' }); await sleep(60);
  ok(B.msgs.filter((m) => m.t === 'th').length === 1, 'unknown themes are ignored');

  console.log('Leave and rejoin');
  const bTok = B.token, bCards = mine(B).map((e) => e.id).sort().join();
  B.ws.close(); await sleep(150);
  ok(A.players.find((p) => p.id === B.id).on === false, 'Bob shown away');
  ok(mine(B).length === 8 && [...A.ents.values()].filter((e) => e.o === B.id).length === 8, "Bob's cards stay in his seat");
  const B2 = client('Bob'); await B2.open; B2.send({ t: 'join', room: A.room, token: bTok }); await sleep(150);
  ok(B2.msgs.find((m) => m.t === 'snap').theme === 'neon', 'someone rejoining gets the table theme');
  ok(B2.msgs.find((m) => m.t === 'snap').spreadN === 3, 'and the spread size');
  ok(B2.id === B.id && mine(B2).map((e) => e.id).sort().join() === bCards && mine(B2).every((e) => e.v), 'Bob rejoins same seat with his cards');

  console.log('Restart removes away players, deck counts');
  C.ws.close(); await sleep(120);
  A.send({ t: 'restart' }); await sleep(200);
  ok(A.players.length === 2, 'away player removed on restart (2 left)');
  const total = [...A.ents.values()].reduce((s, e) => s + (e.k === 'p' ? e.n : e.k === 'c' ? 1 : 0), 0);
  ok(total === 52, '2 players -> 52 cards');
  const all = [A, B2];
  for (const [n, want] of [[5, 52], [6, 104], [10, 104]]) {
    while (all.length < n) all.push(await join(A.room, 'P' + all.length));
    await sleep(100);
    A.send({ t: 'restart' }); await sleep(250);
    const tot = [...A.ents.values()].reduce((s, e) => s + (e.k === 'p' ? e.n : e.k === 'c' ? 1 : 0), 0);
    const hands = [...A.ents.values()].filter((e) => e.k === 'c').length;
    ok(A.players.length === n && tot === want && hands === 7 * n, `${n} players -> ${tot} cards, ${hands} dealt`);
  }
  console.log('A 20-card hand (10 players)');
  {
    const others = all.slice(1).filter((c) => c.ws.readyState === 1);
    const marks = others.map((c) => c.msgs.length);
    const deck2 = piles(A).sort((a, b) => b.n - a.n)[0];
    for (let k = 0; k < 13; k++) {
      A.send({ t: 'take', pile: deck2.id, tmp: 'big' + k }); await sleep(30);
      const tk = A.msgs.filter((m) => m.t === 'took' && m.tmp === 'big' + k)[0];
      A.send({ t: 'drop', id: tk.id, x: -200 + k * 33, y: k % 2 ? 760 : 860 }); await sleep(30);
    }
    await sleep(150);
    ok(mine(A).length === 20 && mine(A).every((e) => e.v), 'Ann holds 20 cards, all visible to her');
    ok(others.every((c) => [...c.ents.values()].filter((e) => e.o === A.id && e.k === 'c').length === 20), 'everyone else sees 20 separate cards in her area');
    ok(others.every((c, i) => seenValues(c, marks[i]).length === 0), 'no card value of the 20-card hand reached anyone else');
  }
  console.log('Same names, deal settings, jokers, giving seats away, leaving, the public lobby');
  {
    const http = require('http');
    const lobby = () => new Promise((res) => http.get(URL.replace('ws://', 'http://').replace('/ws', '/api/lobby'), (r) => { let b = ''; r.on('data', (d) => b += d); r.on('end', () => res(JSON.parse(b))); }));
    const H = client('Host'); await H.open; H.send({ t: 'create', name: 'Sofie' }); await sleep(120);
    const code = H.room;
    const S2 = await join(code, 'sofie'), S3 = await join(code, 'Sofie');
    const names = S3.players.map((p) => p.name);
    ok(names.join() === 'Sofie,sofie 2,Sofie 3', 'a repeated name gets a number: ' + names.join(', '));
    ok(!(await lobby()).some((t) => t.code === code), 'a new table is private: not in the lobby');
    H.send({ t: 'cfg', key: 'pub', value: true }); await sleep(80);
    const lb = (await lobby()).find((t) => t.code === code);
    ok(lb && lb.host === 'Sofie' && lb.online === 3 && lb.max === 10, 'made public, it shows in the lobby with its host and 3 players');
    ok(S2.last('cfg') && S2.last('cfg').cfg.pub === true && S2.last('cfg').byId === H.id, 'everyone hears it was made public, and by whom');
    H.send({ t: 'cfg', key: 'hand', value: 99 }); H.send({ t: 'cfg', key: 'decks', value: 7 }); H.send({ t: 'cfg', key: 'jokers', value: 'yes' }); await sleep(80);
    ok(S2.last('cfg').cfg.hand === 7 && S2.last('cfg').cfg.decks === 'auto' && S2.last('cfg').cfg.jokers === false, 'nonsense settings are ignored');
    H.send({ t: 'cfg', key: 'hand', value: 10 }); H.send({ t: 'cfg', key: 'decks', value: 1 }); H.send({ t: 'cfg', key: 'jokers', value: true }); await sleep(80);
    const markS2 = S2.msgs.length;
    H.send({ t: 'restart' }); await sleep(200);
    const snapS2 = S2.last('snap');
    const cards = [...S2.ents.values()].filter((e) => e.k === 'c'), total = cards.length + piles(S2).reduce((a, p) => a + p.n, 0);
    ok(snapS2.deal.hand === 10 && cards.length === 30 && total === 54, `10 cards each from 1 deck with 2 jokers: ${cards.length} dealt, ${total} cards in all`);
    const jokersSeen = [H, S2, S3].flatMap((c) => mine(c).map((e) => e.v)).filter((v) => v && v.startsWith('JK')).length;
    const jokersAll = [H, S2, S3].reduce((a, c) => a + mine(c).filter((e) => e.v && e.v.startsWith('JK')).length, 0);
    ok(jokersSeen === jokersAll, 'jokers in hands are seen only by their owners, like any card');
    ok(seenValues(S2, markS2).every((e) => e.o === S2.id || !e.o), 'still no one else\'s hand values reach a player');
    H.send({ t: 'cfg', key: 'hand', value: 15 }); H.send({ t: 'cfg', key: 'jokers', value: false }); await sleep(60);
    H.send({ t: 'restart' }); await sleep(200);
    ok(S2.last('snap').deal.hand === 15 && S2.last('snap').deal.asked === 15, '15 each still fits one deck for 3 players');
    const extra = []; for (const nm of ['P4', 'P5', 'P6']) extra.push(await join(code, nm));
    H.send({ t: 'cfg', key: 'decks', value: 1 }); await sleep(60);
    H.send({ t: 'restart' }); await sleep(200);
    ok(S2.last('snap').deal.hand === 8 && S2.last('snap').deal.asked === 15, 'too few cards (6 players, 15 each, 1 deck): everyone gets 8 instead');
    // giving an away seat away
    const gonePid = S3.id, heldBefore = mine(S3).length;
    S3.ws.close(); await sleep(150);
    const deckBefore = piles(H).sort((a, b) => b.n - a.n)[0];
    H.send({ t: 'kick', pid: S2.id }); await sleep(80);
    ok(H.players.length === 6, 'a seat that is not away can\'t be given away');
    H.send({ t: 'kick', pid: gonePid }); await sleep(150);
    const deckAfter = H.ents.get(deckBefore.id);
    ok(H.players.length === 5 && !H.players.some((p) => p.id === gonePid), 'the away player\'s seat is gone');
    ok(deckAfter && deckAfter.n === deckBefore.n + heldBefore && ![...H.ents.values()].some((e) => e.o === gonePid), `their ${heldBefore} cards went under the biggest stack (${deckBefore.n} -> ${deckAfter && deckAfter.n})`);
    ok(S2.last('gone') && S2.last('gone').byId === H.id, 'everyone is told who gave the seat away');
    // leaving
    const P6 = extra[2], p6Cards = mine(P6).length, deck2 = piles(H).sort((a, b) => b.n - a.n)[0];
    P6.send({ t: 'leave' }); await sleep(150);
    ok(P6.last('left') && H.players.length === 4 && H.ents.get(deck2.id).n === deck2.n + p6Cards, 'leaving: the leaver is told, their seat goes and their cards join the stack');
    ok(S2.last('gone') && S2.last('gone').name === 'P6' && !S2.last('gone').by, 'everyone else sees that P6 left');
    const PB = client('Back'); await PB.open; PB.send({ t: 'join', room: code, token: P6.token, name: 'P6' }); await sleep(120);
    ok(PB.id && PB.id !== P6.id && PB.players.length === 5, 'coming back with the old link joins as a new player');
    H.send({ t: 'cfg', key: 'pub', value: false }); await sleep(60);
    ok(!(await lobby()).some((t) => t.code === code), 'made private again: gone from the lobby');
    for (const c of [H, S2, PB, ...extra]) try { c.ws.close(); } catch (_) {}
  }
  console.log('Table names, changing your name and colour');
  {
    const http = require('http');
    const getText = (path) => new Promise((res) => http.get(URL.replace('ws://', 'http://').replace('/ws', path), (r) => { let b = ''; r.on('data', (d) => b += d); r.on('end', () => res(b)); }));
    const N1 = client('N1'); await N1.open; N1.send({ t: 'create', name: 'Iris', pub: true, tname: '  Friday   <b>Mao</b>  ' }); await sleep(120);
    const code = N1.room, N2 = await join(code, 'Jens');
    ok(N1.last('snap').cfg.name === 'Friday bMao/b' && Array.isArray(N1.last('snap').colors) && N1.last('snap').colors.length === 10, 'a table name is cleaned up when the table is made; players get the colour list');
    let lb = JSON.parse(await getText('/api/lobby')).find((t) => t.code === code);
    ok(lb && lb.name === 'Friday bMao/b' && lb.host === 'Iris', 'the lobby shows the table name and the host');
    N2.send({ t: 'cfg', key: 'name', value: 'Friday "Mao" & co' }); await sleep(80);
    ok(N1.last('cfg').cfg.name === 'Friday "Mao" & co' && N1.last('cfg').key === 'name' && N1.last('cfg').byId === N2.id, 'anyone can rename the table, and everyone hears it');
    const page = await getText('/r/' + code);
    ok(page.includes('content="Come sit at Friday &quot;Mao&quot; &amp; co (' + code + ')"'), 'the invite preview uses the table name, safely escaped');
    N2.send({ t: 'cfg', key: 'name', value: 42 }); await sleep(60);
    ok(N1.last('cfg').cfg.name === 'Friday "Mao" & co', 'a table name that is not text is ignored');
    N2.send({ t: 'cfg', key: 'name', value: 'x'.repeat(50) }); await sleep(60);
    ok(N1.last('cfg').cfg.name.length === 30, 'table names stop at 30 characters');
    // your own name
    N2.send({ t: 'me', name: 'Jens Peter' }); await sleep(80);
    ok(N1.players.find((p) => p.id === N2.id).name === 'Jens Peter' && N1.last('renamed') && N1.last('renamed').from === 'Jens' && N1.last('renamed').to === 'Jens Peter', 'renaming yourself updates everyone and tells them the old and new name');
    ok(!N2.last('renamed'), 'the one who renamed is not told about it as news');
    N2.send({ t: 'me', name: 'iris' }); await sleep(80);
    ok(N1.players.find((p) => p.id === N2.id).name === 'iris 2', 'taking a name someone already has adds a number');
    N1.send({ t: 'me', name: 'Iris' }); await sleep(80);
    ok(N1.players.find((p) => p.id === N1.id).name === 'Iris', 'keeping your own name (different capitals only) is not a clash with yourself');
    N2.send({ t: 'me', name: '   ' }); await sleep(80);
    ok(N1.players.find((p) => p.id === N2.id).name === 'iris 2', 'an empty name is ignored');
    // your colour
    const c1 = N1.players.find((p) => p.id === N1.id).color, colors = N1.last('snap').colors;
    const free = colors.find((c) => !N1.players.some((p) => p.color === c));
    N2.send({ t: 'me', color: c1 }); await sleep(80);
    ok(N1.players.find((p) => p.id === N2.id).color !== c1, "you can't take a colour someone else has");
    N2.send({ t: 'me', color: '#123456' }); await sleep(80);
    ok(colors.includes(N1.players.find((p) => p.id === N2.id).color), 'only colours from the list are allowed');
    N2.send({ t: 'me', color: free }); await sleep(80);
    ok(N1.players.find((p) => p.id === N2.id).color === free, 'a free colour can be taken, and everyone sees it');
    N2.ws.close(); await sleep(120);
    N1.send({ t: 'me', color: free }); await sleep(80);
    ok(N1.players.find((p) => p.id === N1.id).color === c1, "an away player's colour stays theirs too");
    for (const c of [N1]) try { c.ws.close(); } catch (_) {}
  }
  console.log('Missing room');
  const Z = client('Zed'); await Z.open; Z.send({ t: 'join', room: 'QQQQQ', name: 'Zed' }); await sleep(80);
  ok(Z.last('err') && Z.last('err').code === 'noroom', 'unknown room -> noroom');

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
