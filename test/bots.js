// Fill a room with bot players for testing:  node test/bots.js ROOMCODE COUNT [animate]
// With "animate", the first bot keeps rearranging a card in its own area so you can watch live movement.
'use strict';
const WebSocket = require('ws');
const [code, count = '3', anim, drawN] = process.argv.slice(2);
// "draw" mode: the first bot draws cards from the biggest stack until it holds drawN cards
const URL = 'ws://localhost:' + (process.env.PORT || 3123) + '/ws';
const NAMES = ['Bram', 'Sofie', 'Daan', 'Lotte', 'Jesse', 'Noor', 'Thijs', 'Emma', 'Sem'];
for (let i = 0; i < Number(count); i++) {
  const ws = new WebSocket(URL);
  const st = { ents: new Map(), id: null, players: [] };
  ws.on('open', () => ws.send(JSON.stringify({ t: 'join', room: code, name: NAMES[i] })));
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'welcome') st.id = m.you;
    if (m.t === 'snap') st.ents = new Map(m.ents.map((e) => [e.id, e]));
    if (m.t === 'pl') st.players = m.players;
    if (m.t === 'u') { for (const e of m.e) st.ents.set(e.id, e); for (const r of m.r) st.ents.delete(r.id); }
  });
  if (anim === 'draw' && i === 0) {
    const want = Number(drawN || 20);
    const iv = setInterval(() => {
      const mine = [...st.ents.values()].filter((e) => e.k === 'c' && e.o === st.id);
      const pile = [...st.ents.values()].filter((e) => e.k === 'p').sort((a, b) => b.n - a.n)[0];
      if (!st.players.length || !pile) return;
      if (mine.length >= want) { clearInterval(iv); console.log('bot holds', mine.length); return; }
      const n = st.players.length, idx = st.players.findIndex((p) => p.id === st.id), a = 2 * Math.PI * idx / n;
      const half = Math.min(2 * Math.PI / n * 0.86, 1.4) / 2 * 0.8, k = mine.length;
      const ang = -half + (2 * half * k) / Math.max(1, want - 1), r = 820;
      const lx = -r * Math.sin(ang), ly = r * Math.cos(ang);
      const x = lx * Math.cos(a) - ly * Math.sin(a), y = lx * Math.sin(a) + ly * Math.cos(a);
      const tmp = 'b' + k;
      const onTook = (d) => { const m = JSON.parse(d); if (m.t === 'took' && m.tmp === tmp) { ws.off('message', onTook); ws.send(JSON.stringify({ t: 'drop', id: m.id, x: Math.round(x), y: Math.round(y) })); } };
      ws.on('message', onTook);
      ws.send(JSON.stringify({ t: 'take', pile: pile.id, tmp }));
    }, 250);
  } else if (anim && i === 0) {
    let t = 0;
    setInterval(() => {
      const mine = [...st.ents.values()].filter((e) => e.k === 'c' && e.o === st.id && e.l);
      if (!mine.length) return;
      const c = mine[0];
      const n = st.players.length, idx = st.players.findIndex((p) => p.id === st.id), a = 2 * Math.PI * idx / n;
      ws.send(JSON.stringify({ t: 'grab', id: c.id }));
      let k = 0;
      const iv = setInterval(() => {
        k++; t += 0.15;
        const lx = Math.sin(t) * 120, ly = 840 - Math.abs(Math.sin(t * 2)) * 60;
        const x = lx * Math.cos(a) - ly * Math.sin(a), y = lx * Math.sin(a) + ly * Math.cos(a);
        ws.send(JSON.stringify({ t: k < 40 ? 'mv' : 'drop', id: c.id, x: Math.round(x), y: Math.round(y) }));
        if (k >= 40) clearInterval(iv);
      }, 40);
    }, 3000);
  }
}
console.log(`${count} bots joining ${code}`);
