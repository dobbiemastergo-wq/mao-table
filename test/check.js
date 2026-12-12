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

  console.log('Decorations: die and portal');
  const deco = [...A.ents.values()].filter((e) => e.k === 'd');
  const die = deco.find((d) => d.type === 'die'), portal = deco.find((d) => d.type === 'portal');
  ok(deco.length === 2 && die && portal, 'a die and a portal on the table');
  {
    const rolls = [];
    for (let i = 0; i < 6; i++) { B.send({ t: 'act', id: die.id }); await sleep(470); rolls.push(A.ents.get(die.id).st.v); }
    const d2 = A.ents.get(die.id);
    ok(d2.st.n === 6 && d2.st.by === 'Bob' && C.ents.get(die.id).st.n === 6, 'everyone sees Bob roll it 6 times');
    ok(rolls.every((v) => Number.isInteger(v) && v >= 1 && v <= 6), 'rolls are 1-6: ' + rolls.join(','));
    B.send({ t: 'act', id: die.id }); B.send({ t: 'act', id: die.id }); B.send({ t: 'act', id: die.id }); await sleep(100);
    ok(A.ents.get(die.id).st.n === 7, 'tapping it in a frenzy rolls once');
    A.send({ t: 'act', id: portal.id }); await sleep(60);
    ok(A.ents.get(portal.id).st.n === 0, 'tapping the portal changes nothing on the server');
    A.send({ t: 'grab', id: die.id }); await sleep(60); A.send({ t: 'drop', id: die.id, x: 0, y: 860 }); await sleep(80);
    ok(B.ents.get(die.id).k === 'd' && B.ents.get(die.id).x === 0 && B.ents.get(die.id).y === 860, 'decorations can go anywhere, even into a hand area');

    const dk = piles(A).sort((a, b) => b.n - a.n)[0];
    const mk = [A, B, C].map((c) => c.msgs.length);
    C.send({ t: 'take', pile: dk.id, tmp: 'pt1' }); await sleep(80);
    const tk = C.last('took');
    C.send({ t: 'drop', id: tk.id, x: portal.x, y: portal.y, onto: portal.id }); await sleep(100);
    const out = A.ents.get(tk.id);
    ok(out && out.k === 'p' && out.n === 1 && !out.h, 'the card comes out as a single card on the table');
    ok(Math.hypot(out.x - portal.x, out.y - portal.y) >= 300 && Math.hypot(out.x, out.y) <= 561, `it pops out away from the portal, on the open table (${out.x},${out.y})`);
    ok(A.msgs.slice(mk[0]).some((m) => m.t === 'u' && m.e.some((e) => e.id === tk.id && e.wp === portal.id)), 'everyone is told it went through the portal');
    ok([A, B, C].every((c, i) => seenValues(c, mk[i]).length === 0), 'a face-down card stays face down through the portal');
    const spots = [];
    for (let i = 0; i < 4; i++) {
      C.send({ t: 'take', pile: dk.id, tmp: 'pq' + i }); await sleep(60);
      const k2 = C.msgs.filter((m) => m.t === 'took' && m.tmp === 'pq' + i)[0];
      C.send({ t: 'drop', id: k2.id, x: portal.x, y: portal.y, onto: portal.id }); await sleep(80);
      spots.push(A.ents.get(k2.id));
    }
    const all5 = [out, ...spots];
    ok(all5.every((a, i) => all5.every((b, j) => i === j || Math.abs(a.x - b.x) >= 110 || Math.abs(a.y - b.y) >= 150)), 'cards from the portal never land on each other');
    const hc = mine(A)[0];
    A.send({ t: 'grab', id: hc.id }); await sleep(60); A.send({ t: 'drop', id: hc.id, x: portal.x, y: portal.y, onto: portal.id }); await sleep(100);
    ok(B.ents.get(hc.id) && B.ents.get(hc.id).k === 'p' && B.ents.get(hc.id).v, 'a card from a hand comes out face up, like any card played');
    B.send({ t: 'grab', id: dk.id }); await sleep(60); B.send({ t: 'drop', id: dk.id, x: portal.x + 10, y: portal.y, onto: portal.id }); await sleep(100);
    const dk2 = A.ents.get(dk.id);
    ok(dk2 && dk2.n > 1 && dk2.x === portal.x + 10, 'a whole stack does not go through, it just lands there');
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
    const dz = [...A.ents.values()].filter((e) => e.k === 'd');
    ok(dz.length === 2 && dz.find((d) => d.type === 'die').y === 860, 'restart keeps the decorations where they were');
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
  console.log('Missing room');
  const Z = client('Zed'); await Z.open; Z.send({ t: 'join', room: 'QQQQQ', name: 'Zed' }); await sleep(80);
  ok(Z.last('err') && Z.last('err').code === 'noroom', 'unknown room -> noroom');

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
