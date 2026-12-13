/* Mao table client: a shared virtual card table. No game rules live here. */
(() => {
  'use strict';

  // ---------- geometry (must match server.js) ----------
  const R_RIM = 1075, R_FELT = 1000, R1 = 690, R2 = 985;
  const TABLE_MAX = 880; // furthest a card's centre may be from the middle: the whole card stays on the felt on every screen shape (matches server.js)
  const span = (n) => Math.min((2 * Math.PI / n) * 0.86, 1.4);
  const phi = (i, n) => (2 * Math.PI * i) / n;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function rot(x, y, a) { const c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; }
  function angDiff(a, b) { let d = (b - a) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return d; }
  const SUIT = { S: '♠︎', H: '♥︎', D: '♦︎', C: '♣︎' };
  const $ = (id) => document.getElementById(id);
  const now = () => performance.now();

  // ---------- storage (a ?p=2 suffix gives a separate identity, handy for testing in one browser) ----------
  const qs = new URLSearchParams(location.search);
  const NS = 'mao' + (qs.get('p') ? '.' + qs.get('p') : '');
  const store = {
    get(k) { try { return localStorage.getItem(NS + '.' + k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(NS + '.' + k, v); } catch (_) {} },
    del(k) { try { localStorage.removeItem(NS + '.' + k); } catch (_) {} },
  };

  // ---------- state ----------
  let me = null, roomCode = null, players = [], ents = new Map();
  const seatAng = new Map(); // player id -> {cur, tgt}
  let vr = 0;                // view rotation (my seat angle, animated)
  const V = { W: 0, H: 0, cx: 0, cy: 0, sx: 1, sy: 1, base: 1, small: false, zoom: 1, panX: 0, panY: 0 };
  let areasDirty = true;
  const stage = $('stage'), world = $('world'), entsEl = $('ents'), labelsEl = $('labels'), areasSvg = $('areas');

  // ---------- screens ----------
  const pathMatch = location.pathname.match(/^\/r\/([A-Za-z0-9]{1,8})\/?$/);
  const linkCode = pathMatch ? pathMatch[1].toUpperCase() : null;
  function show(id) { for (const s of ['landing', 'msg', 'game']) $(s).hidden = s !== id; }
  function message(title, text, btnText, btnAction, spin) {
    $('msgTitle').textContent = title; $('msgText').textContent = text || '';
    $('msgSpin').hidden = !spin;
    const b = $('msgBtn'); b.hidden = !btnText; b.textContent = btnText || ''; b.onclick = btnAction || null;
    show('msg');
  }
  function toast(t) {
    const box = $('toasts');
    const el = document.createElement('div'); el.className = 'toast'; el.textContent = t;
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 2600);
  }

  // ---------- sound: everything is synthesised, no audio files to download ----------
  const snd = (() => {
    let ctx = null, out = null, noise = null, rifTimer = null, lastDeal = 0;
    let vol = store.get('vol') !== null ? clamp(+store.get('vol') || 0, 0, 1) : (store.get('mute') === '1' ? 0 : 0.8);
    function unlock() {
      if (ctx) { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return; }
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      try { ctx = new AC(); } catch (_) { return; }
      out = ctx.createGain(); out.gain.value = 1.15 * vol; out.connect(ctx.destination);
      noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.6), ctx.sampleRate);
      const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const ready = () => ctx && vol > 0 && ctx.state === 'running';
    function burst(t, dur, type, freq, q, vol) { // a short shaped puff of filtered noise: paper on felt
      const src = ctx.createBufferSource(); src.buffer = noise;
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(out);
      src.start(t, Math.random() * 0.45, dur + 0.03);
    }
    function thump(t, vol) { // the soft knock of a card landing on the table
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(55, t + 0.07);
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.1);
    }
    function riffle() {
      if (!ready()) return;
      const t0 = ctx.currentTime + 0.18;
      for (let i = 0; i < 18; i++) burst(t0 + i * 0.014 + Math.random() * 0.005, 0.014, 'bandpass', 2400 + Math.random() * 2600, 2.2, 0.035 + 0.05 * i / 18);
      burst(t0 + 0.3, 0.12, 'bandpass', 1300, 0.7, 0.07); // the halves bridge back together
    }
    return {
      unlock,
      riffleOnce: riffle,
      get muted() { return vol <= 0; },
      get volume() { return vol; },
      setVolume(v) { vol = clamp(v, 0, 1); store.set('vol', String(vol)); if (out) out.gain.value = 1.15 * vol; },
      pick(v = 1) { if (ready()) burst(ctx.currentTime, 0.035, 'bandpass', 3300, 1.1, 0.09 * v); },
      place(v = 1) {
        if (!ready()) return;
        const t = ctx.currentTime;
        burst(t, 0.075, 'lowpass', 2100, 0.8, 0.4 * v); burst(t, 0.03, 'highpass', 3800, 0.7, 0.1 * v); thump(t, 0.22 * v);
      },
      deal() {
        if (!ready() || ctx.currentTime - lastDeal < 0.035) return;
        lastDeal = ctx.currentTime; burst(lastDeal, 0.05, 'bandpass', 2700, 0.9, 0.2);
      },
      whoosh(v = 1) { // a card skimming across the felt
        if (!ready()) return;
        const t = ctx.currentTime, src = ctx.createBufferSource(); src.buffer = noise;
        const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.4;
        f.frequency.setValueAtTime(2600, t); f.frequency.exponentialRampToValueAtTime(650, t + 0.32);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16 * v, t + 0.04); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
        src.connect(f); f.connect(g); g.connect(out); src.start(t, Math.random() * 0.2, 0.36);
      },
      bounce(v = 1) { // glancing off the edge of a hand area
        if (!ready()) return;
        const t = ctx.currentTime;
        burst(t, 0.03, 'bandpass', 1800, 1.2, 0.22 * v); thump(t, 0.16 * v);
      },
      ripple(n) { // a hand being squared up: quick little card taps
        if (!ready()) return;
        const t = ctx.currentTime;
        for (let i = 0; i < Math.min(n, 12); i++) burst(t + i * 0.035, 0.03, 'bandpass', 2600 + Math.random() * 900, 1, 0.12);
      },
      shuffling(on) {
        if (on && !rifTimer) { riffle(); rifTimer = setInterval(riffle, 640); } // in step with the riffle animation
        else if (!on && rifTimer) { clearInterval(rifTimer); rifTimer = null; }
      },
    };
  })();
  document.addEventListener('pointerdown', snd.unlock, true);
  document.addEventListener('keydown', snd.unlock, true);
  function syncShuffleSound() {
    let any = false;
    for (const e of ents.values()) if (e.s.s || e.shufLocal) { any = true; break; }
    snd.shuffling(any);
  }

  // ---------- networking ----------
  let ws = null, intent = null, joined = false, backoff = 400, stopped = false, wakeTimer = null, retryTimer = null;
  function wsUrl() { return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'; }
  function sendMsg(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function connect() {
    clearTimeout(retryTimer);
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    if (!joined) {
      clearTimeout(wakeTimer);
      wakeTimer = setTimeout(() => message('Waking up the table…', 'The server naps when nobody is playing. This can take up to a minute.', null, null, true), 700);
      fetch('/health', { cache: 'no-store' }).catch(() => {});
    }
    const sock = new WebSocket(wsUrl());
    ws = sock;
    sock.onopen = () => {
      backoff = 400;
      const tok = intent.room ? store.get('tok.' + intent.room) : null;
      if (intent.create && !intent.room) sendMsg({ t: 'create', name: intent.name, pub: !!intent.pub, tname: intent.tname || '' });
      else sendMsg({ t: 'join', room: intent.room, token: tok, name: intent.name });
    };
    sock.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch (_) { return; } onMsg(m); };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      if (stopped) return;
      if (joined) $('banner').hidden = false;
      retryTimer = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 1.6, 4000);
    };
  }
  function stop() { stopped = true; clearTimeout(wakeTimer); clearTimeout(retryTimer); try { ws && ws.close(); } catch (_) {} }

  setInterval(() => sendMsg({ t: 'hb' }), 30000);                                         // keeps the WebSocket busy
  setInterval(() => { if (joined) fetch('/health', { cache: 'no-store' }).catch(() => {}); }, 4 * 60000); // keeps Render awake
  document.addEventListener('visibilitychange', () => { if (!document.hidden && intent && !stopped && !ws) connect(); });
  window.addEventListener('online', () => { if (intent && !stopped && !ws) connect(); });

  function onMsg(m) {
    kick();
    switch (m.t) {
      case 'welcome':
        clearTimeout(wakeTimer);
        roomCode = m.room; me = m.you; joined = true;
        intent.room = m.room; intent.create = false;
        store.set('tok.' + m.room, m.token); store.set('name', intent.name || '');
        if (location.pathname !== '/r/' + m.room) history.replaceState(null, '', '/r/' + m.room + location.search);
        $('roomCode').textContent = m.room; $('banner').hidden = true;
        show('game'); resize();
        if (!store.get('seenHelp')) showHelp(true);
        stopLobby();
        break;
      case 'snap': onSnap(m); break;
      case 'pl': setPlayers(m.players); break;
      case 'u': onUpdate(m); break;
      case 'mv': {
        const e = ents.get(m.id);
        if (e && !e.local) {
          e.s.x = m.x; e.s.y = m.y; e.rest = -1;
          if (m.f) { if (!(e.flyUntil > now())) snd.whoosh(0.7); e.flyUntil = now() + 170; } // thrown: it leaves a trail
        }
        break;
      }
      case 'took': onTook(m); break;
      case 'pt': onPointer(m); break;
      case 'th':
        applyTheme(m.theme);
        toast(`${m.byId === me ? 'You' : m.by} changed the table to ${THEMES[m.theme] || m.theme}`);
        break;
      case 'sn':
        applySpreadN(m.n);
        toast(`${m.byId === me ? 'You' : m.by} set spreads to the top ${m.n} cards`);
        break;
      case 'deny': onDeny(m); break;
      case 'cfg': {
        applyCfg(m.cfg);
        const who = m.byId === me ? 'You' : m.by, c = m.cfg;
        const what = {
          decks: () => `the next deal to use ${c.decks === 'auto' ? 'decks automatically (1 up to 5 players, 2 from 6)' : c.decks + (c.decks === 1 ? ' deck' : ' decks')}`,
          hand: () => `the next deal to give ${c.hand} ${c.hand === 1 ? 'card' : 'cards'} each`,
          jokers: () => `jokers ${c.jokers ? 'on' : 'off'} for the next deal`,
          pub: () => null,
          name: () => null,
        }[m.key]();
        if (m.key === 'name') toast(c.name ? `${who} named the table “${c.name}”` : `${who} removed the table's name`);
        else if (m.key === 'pub') toast(`${who} made this table ${c.pub ? 'public: anyone on the site can join it' : 'private again'}`);
        else toast(`${who} set ${what}`);
        break;
      }
      case 'renamed': toast(`${m.from} is now called ${m.to}`); break;
      case 'gone':
        toast(m.by ? `${m.byId === me ? 'You' : m.by} gave ${m.name}'s seat away` : `${m.name} left the table`);
        break;
      case 'left':
        stop(); joined = false;
        if (roomCode) store.del('tok.' + roomCode);
        location.href = '/' + location.search;
        break;
      case 'err':
        clearTimeout(wakeTimer);
        if (m.code === 'noroom') {
          const wasHere = !!(intent && intent.room && store.get('tok.' + intent.room));
          if (intent && intent.room) store.del('tok.' + intent.room);
          stop();
          if (wasHere || joined) message('This table no longer exists', 'Tables close when nobody has been at them for a while, or when the site is updated. Start a new one and send your friends the new link.', 'Create a new table', () => { location.href = '/' + location.search; });
          else message(`There's no table ${intent.room}`, 'Check the code or link and try again. Codes are 5 letters and numbers, like K7MPX.', 'Back', () => { location.href = '/' + location.search; });
        } else if (m.code === 'needname') {
          stop(); landing(intent.room);
        } else if (m.code === 'full') {
          stop();
          message('This table is full', 'A table seats at most 10 players.', 'Back', () => { location.href = '/' + location.search; });
        } else if (m.code === 'replaced') {
          stop(); joined = false;
          message('Opened somewhere else', 'You joined this table from another tab or window.', 'Use this tab', () => location.reload());
        }
        break;
    }
  }

  // ---------- landing ----------
  function landing(code) {
    show('landing');
    $('nameIn').value = store.get('name') || '';
    $('createBox').hidden = !!code; $('joinBox').hidden = !code;
    if (code) $('joinRoomBtn').textContent = 'Join table ' + code;
    setTimeout(() => { if (!$('nameIn').value) $('nameIn').focus(); }, 50);
  }
  function getName() {
    const n = $('nameIn').value.trim();
    if (!n) { $('landErr').textContent = 'Please enter your name first.'; $('nameIn').focus(); return null; }
    $('landErr').textContent = ''; return n;
  }
  $('createBtn').onclick = () => { const name = getName(); if (!name) return; intent = { create: true, name, pub: $('pubIn').checked, tname: $('pubIn').checked ? $('tnameIn').value.trim() : '' }; stopped = false; connect(); };
  function joinCode(code) { const name = getName(); if (!name) return; intent = { room: code, name }; stopped = false; connect(); }
  $('joinBtn').onclick = () => {
    const raw = $('codeIn').value.trim(); const mm = raw.match(/([A-Za-z0-9]{5})\/?(\?.*)?$/);
    if (!mm) { $('landErr').textContent = 'That doesn’t look like a room code.'; return; }
    joinCode(mm[1].toUpperCase());
  };
  $('codeIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinBtn').click(); });
  $('pubIn').onchange = () => { $('tnameIn').hidden = !$('pubIn').checked; if ($('pubIn').checked) $('tnameIn').focus(); };
  $('tnameIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('createBtn').click(); });
  $('nameIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') (linkCode ? $('joinRoomBtn') : $('createBtn')).click(); });
  $('joinRoomBtn').onclick = () => joinCode(linkCode);

  // ---------- public lobby: tables anyone on the site can join ----------
  let lobbyTimer = null;
  function stopLobby() { clearTimeout(lobbyTimer); lobbyTimer = null; }
  async function pollLobby() {
    stopLobby();
    if ($('landing').hidden || !$('createBox') || $('createBox').hidden) return;
    if (!document.hidden) {
      try {
        const list = await (await fetch('/api/lobby', { cache: 'no-store' })).json();
        renderLobby(list);
      } catch (_) {}
    }
    lobbyTimer = setTimeout(pollLobby, 5000);
  }
  function renderLobby(list) {
    $('lobby').hidden = false;
    const ul = $('lobbyList');
    ul.textContent = '';
    $('lobbyEmpty').hidden = list.length > 0;
    for (const t of list) {
      const li = document.createElement('li');
      const who = document.createElement('div'); who.className = 'who';
      const b = document.createElement('b'); b.textContent = t.name || `${t.host}'s table`;
      const sp = document.createElement('span');
      if (t.name) { const hi = document.createElement('i'); hi.textContent = t.host + ' · '; sp.appendChild(hi); }
      sp.append(`${t.online} playing` + (t.players > t.online ? `, ${t.players - t.online} away` : '') + (t.players >= t.max ? ' · full' : ''));
      who.append(b, sp);
      const btn = document.createElement('button'); btn.className = 'btn'; btn.textContent = 'Join';
      btn.disabled = t.players >= t.max;
      btn.onclick = () => joinCode(t.code);
      li.append(who, btn); ul.appendChild(li);
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && lobbyTimer) pollLobby(); });

  if (linkCode && store.get('tok.' + linkCode)) { intent = { room: linkCode, name: store.get('name') || '' }; connect(); }
  else { landing(linkCode); if (!linkCode) pollLobby(); }

  // ---------- HUD ----------
  $('copyBtn').onclick = async () => {
    const url = location.origin + '/r/' + roomCode;
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { // phones: straight to WhatsApp and friends
      try { await navigator.share({ title: 'Mao table', text: 'Come sit at my Mao table', url }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; } // closed the share menu: nothing to do
    }
    try { await navigator.clipboard.writeText(url); toast('Invite link copied'); }
    catch (_) { window.prompt('Share this link with your friends:', url); }
  };
  $('restartBtn').onclick = () => { $('confirm').hidden = false; };
  // table themes: one for the whole table, anyone can change it
  const THEMES = { classic: 'Classic', midnight: 'Midnight', casino: 'Casino', cabin: 'Cabin', neon: 'Neon' };
  let theme = 'classic';
  function applyTheme(t) {
    if (!THEMES[t]) t = 'classic';
    theme = t; $('game').dataset.theme = t;
    for (const b of document.querySelectorAll('#themes [data-theme]')) b.classList.toggle('cur', b.dataset.theme === t);
  }
  // table setting: how many top cards a spread stack shows (everyone, like the theme)
  let spreadN = 3;
  function applySpreadN(n) {
    spreadN = n || 3;
    for (const b of document.querySelectorAll('#themes [data-n]')) b.classList.toggle('cur', +b.dataset.n === spreadN);
  }
  for (const b of document.querySelectorAll('#themes [data-n]')) b.onclick = () => { if (+b.dataset.n !== spreadN) sendMsg({ t: 'spreadn', n: +b.dataset.n }); };
  function showThemes(on) { $('themes').hidden = !on; $('themeBtn').classList.toggle('on', on); if (on && $('mine')) { $('mine').hidden = true; $('soundBtn').classList.remove('on'); } }
  $('themeBtn').onclick = () => showThemes($('themes').hidden);
  for (const b of document.querySelectorAll('#themes [data-theme]')) b.onclick = () => { if (b.dataset.theme !== theme) sendMsg({ t: 'theme', name: b.dataset.theme }); showThemes(false); };
  document.addEventListener('pointerdown', (e) => { if (!$('themes').hidden && !e.target.closest('#themes, #themeBtn')) showThemes(false); });
  // ---------- your settings: volume, card size, leaving ----------
  let lastVol = snd.volume || 0.8;
  function showSound() {
    for (const b of [$('soundBtn'), $('muteBtn')]) b.classList.toggle('muted', snd.muted);
    $('volIn').value = Math.round(snd.volume * 100); $('volOut').textContent = snd.muted ? 'Off' : Math.round(snd.volume * 100) + '%';
  }
  function showMine(on) { $('mine').hidden = !on; $('soundBtn').classList.toggle('on', on); if (on) { showThemes(false); renderMe(); } }
  let colors = [];
  function renderMe() {
    const p = pById(me); if (!p) return;
    if (document.activeElement !== $('myName')) $('myName').value = p.name;
    const box = $('myColors');
    if (box.childElementCount !== colors.length) {
      box.textContent = '';
      for (const c of colors) {
        const b = document.createElement('button'); b.style.setProperty('--c', c); b.dataset.c = c;
        b.onclick = () => { if (!b.disabled && !b.classList.contains('cur')) sendMsg({ t: 'me', color: c }); };
        box.appendChild(b);
      }
    }
    for (const b of box.children) {
      const owner = players.find((q) => q.color === b.dataset.c && q.id !== me);
      b.classList.toggle('cur', b.dataset.c === p.color);
      b.disabled = !!owner;
      b.title = owner ? `${owner.name} has this colour` : b.dataset.c === p.color ? 'Your colour' : 'Take this colour';
      b.setAttribute('aria-label', b.title);
    }
  }
  onCommit($('myName'), (cancel) => {
    const p = pById(me); if (!p) return;
    const v = $('myName').value.replace(/\s+/g, ' ').trim();
    if (cancel || !v || v === p.name) { $('myName').value = p.name; return; }
    store.set('name', v);
    sendMsg({ t: 'me', name: v });
  });
  $('soundBtn').onclick = () => showMine($('mine').hidden);
  $('volIn').oninput = () => { const v = +$('volIn').value / 100; if (v > 0) lastVol = v; snd.setVolume(v); showSound(); syncShuffleSound(); };
  $('volIn').onchange = () => { if (!snd.muted) snd.place(0.8); };
  $('muteBtn').onclick = () => { snd.setVolume(snd.muted ? lastVol || 0.8 : 0); showSound(); syncShuffleSound(); if (!snd.muted) snd.place(0.8); };
  showSound();
  let cardSize = clamp(+store.get('csize') || 1, 1, 1.3);
  function applySize() { for (const b of document.querySelectorAll('#sizeBtns [data-size]')) b.classList.toggle('cur', +b.dataset.size === cardSize); }
  for (const b of document.querySelectorAll('#sizeBtns [data-size]')) b.onclick = () => { cardSize = +b.dataset.size; store.set('csize', String(cardSize)); applySize(); resize(); };
  applySize();
  document.addEventListener('pointerdown', (e) => { if (!$('mine').hidden && !e.target.closest('#mine, #soundBtn')) showMine(false); });

  // a yes/no question in the middle of the screen
  function ask(title, text, yes, onYes) {
    showMine(false); showThemes(false);
    $('askTitle').textContent = title; $('askText').textContent = text; $('askYes').textContent = yes;
    $('askYes').onclick = () => { $('ask').hidden = true; onYes(); };
    $('ask').hidden = false;
  }
  $('askNo').onclick = () => { $('ask').hidden = true; };
  $('ask').addEventListener('click', (e) => { if (e.target === $('ask')) $('ask').hidden = true; });
  $('leaveBtn').onclick = () => {
    showMine(false);
    ask('Leave this table?', 'Your seat is given away and your cards go face down under the biggest stack. You can come back with the link, as a new player.', 'Leave', () => sendMsg({ t: 'leave' }));
  };
  labelsEl.addEventListener('click', (e) => {
    const el = e.target.closest('.seat.away'); if (!el) return;
    const p = pById(el.dataset.pid); if (!p || p.on) return;
    ask(`Give ${p.name}'s seat away?`, `${p.name} is away. Their cards go face down under the biggest stack and their seat disappears. If they come back, they join as a new player.`, 'Give seat away', () => sendMsg({ t: 'kick', pid: p.id }));
  });

  // ---------- table settings: the next deal and the public lobby ----------
  let cfg = { decks: 'auto', hand: 7, jokers: false, pub: false };
  function applyCfg(c) {
    if (c) cfg = c;
    for (const b of document.querySelectorAll('#deckBtns [data-decks]')) b.classList.toggle('cur', String(cfg.decks) === b.dataset.decks);
    $('handN').textContent = cfg.hand; $('handMinus').disabled = cfg.hand <= 1; $('handPlus').disabled = cfg.hand >= 15;
    $('jokerBtn').setAttribute('aria-checked', String(!!cfg.jokers)); $('pubBtn').setAttribute('aria-checked', String(!!cfg.pub));
    if (document.activeElement !== $('tableName')) $('tableName').value = cfg.name || '';
    document.title = cfg.name ? `${cfg.name} · Mao` : 'Mao table';
    $('restartText').textContent = `Every card is collected and shuffled, and everyone at the table gets ${cfg.hand} new ${cfg.hand === 1 ? 'card' : 'cards'}. Players who are away lose their seat.`;
  }
  const setCfg = (key, value) => sendMsg({ t: 'cfg', key, value });
  // text fields send when you press Enter or leave them
  function onCommit(el, fn) {
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } else if (e.key === 'Escape') { el.dataset.cancel = '1'; el.blur(); } });
    el.addEventListener('blur', () => { const cancel = el.dataset.cancel; delete el.dataset.cancel; fn(cancel); });
  }
  onCommit($('tableName'), (cancel) => {
    const v = $('tableName').value.replace(/\s+/g, ' ').trim();
    if (cancel || v === (cfg.name || '')) { $('tableName').value = cfg.name || ''; return; }
    setCfg('name', v);
  });
  for (const b of document.querySelectorAll('#deckBtns [data-decks]')) b.onclick = () => setCfg('decks', b.dataset.decks === 'auto' ? 'auto' : +b.dataset.decks);
  $('handMinus').onclick = () => setCfg('hand', cfg.hand - 1);
  $('handPlus').onclick = () => setCfg('hand', cfg.hand + 1);
  $('jokerBtn').onclick = () => setCfg('jokers', !cfg.jokers);
  $('pubBtn').onclick = () => setCfg('pub', !cfg.pub);
  const touchy = matchMedia('(pointer: coarse)').matches;
  document.body.classList.toggle('touch', touchy);
  function showHelp(on) { $('help').hidden = !on; if (!on) store.set('seenHelp', '1'); }
  $('helpBtn').onclick = () => showHelp(true);
  $('helpClose').onclick = () => showHelp(false);
  $('help').addEventListener('click', (e) => { if (e.target === $('help')) showHelp(false); });
  $('confirm').addEventListener('click', (e) => { if (e.target === $('confirm')) $('confirm').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { showHelp(false); showThemes(false); showMine(false); $('confirm').hidden = true; $('ask').hidden = true; } });
  $('cancelRestart').onclick = () => { $('confirm').hidden = true; };
  $('doRestart').onclick = () => { $('confirm').hidden = true; sendMsg({ t: 'restart' }); };
  for (const id of ['hudL', 'hudR', 'confirm', 'help', 'themes', 'mine', 'ask']) $(id).addEventListener('pointerdown', (e) => e.stopPropagation());
  labelsEl.addEventListener('pointerdown', (e) => { if (e.target.closest('.seat.away')) e.stopPropagation(); });

  // ---------- players & seats ----------
  function setPlayers(list) {
    if (players.length && seatAng.size) {
      for (const p of list) {
        const old = players.find((q) => q.id === p.id);
        if (p.id === me) continue;
        if (!old) toast(`${p.name} sat down at the table`);
        else if (old.on && !p.on) toast(`${p.name} is away`);
        else if (!old.on && p.on) toast(`${p.name} is back`);
      }
    }
    players = list;
    const n = players.length;
    const first = seatAng.size === 0;
    players.forEach((p, i) => {
      const t = phi(i, n);
      const sa = seatAng.get(p.id);
      if (!sa || first) seatAng.set(p.id, { cur: t, tgt: t }); else sa.tgt = t;
    });
    for (const id of [...seatAng.keys()]) if (!players.find((p) => p.id === id)) seatAng.delete(id);
    for (const [id, o] of pointers) { const p = pById(id); if (!p || !p.on) { o.el.remove(); pointers.delete(id); } }
    if (seatAng.has(me)) vr = seatAng.get(me).cur;
    updateWarp();
    buildSeatLabels();
    areasDirty = true; kick(); // colours may have changed
    if (!$('mine').hidden) renderMe();
  }
  const pById = (id) => players.find((p) => p.id === id);
  function animateSeats(dt) {
    let moving = false;
    const k = 1 - Math.exp(-dt * 5);
    for (const sa of seatAng.values()) {
      const d = angDiff(sa.cur, sa.tgt);
      if (Math.abs(d) > 0.0005) { sa.cur += d * k; moving = true; } else sa.cur = sa.tgt;
    }
    if (seatAng.has(me)) vr = seatAng.get(me).cur;
    if (moving) areasDirty = true;
    return moving;
  }

  // ---------- view mapping ----------
  function resize() {
    const W = window.innerWidth, H = window.innerHeight;
    V.W = W; V.H = H; V.small = Math.min(W, H) < 600;
    const m = Math.max(6, Math.min(W, H) * 0.015);
    const top = V.small ? 34 : 40; // room for the small corner controls
    let sx = (W - 2 * m) / (2 * R_RIM), sy = (H - m - Math.max(m, top * 0.6)) / (2 * R_RIM);
    if (sx / sy > 1.8) sx = sy * 1.8;
    if (sx / sy < 0.5) sy = sx / 0.5;
    V.sx = sx; V.sy = sy; V.cx = W / 2; V.cy = H / 2 + (top * 0.3);
    V.base = Math.sqrt(sx * sy);
    // the biggest my hand cards may be so the outermost ones still fit above the bottom edge of the screen
    V.meMax = Math.max(0.9, (H - 6 - (V.cy + (R2 - 100) * sy)) / (70 * V.base));
    const rim = $('rim'), felt = $('felt');
    Object.assign(rim.style, { left: (V.cx - R_RIM * sx) + 'px', top: (V.cy - R_RIM * sy) + 'px', width: (2 * R_RIM * sx) + 'px', height: (2 * R_RIM * sy) + 'px' });
    Object.assign(felt.style, { left: ((R_RIM - R_FELT) * sx) + 'px', top: ((R_RIM - R_FELT) * sy) + 'px', width: (2 * R_FELT * sx) + 'px', height: (2 * R_FELT * sy) + 'px' });
    $('feltMark').style.fontSize = (R_FELT * Math.min(sx, sy) * 0.42) + 'px';
    areasSvg.setAttribute('width', W); areasSvg.setAttribute('height', H);
    clampPan(); applyZoom();
    updateWarp();
    for (const e of ents.values()) e.snapNext = true;
    kick();
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 200));

  // On narrow screens the viewer's own seat gets a wider slice of the rim: a smooth angular warp
  // of the outer ring only (the middle of the table is untouched). It is a 1:1 mapping, so
  // positions still correspond exactly to the shared table coordinates.
  let warpG = 1, warpH = Math.PI;
  function updateWarp() {
    const n = players.length;
    warpH = Math.PI / Math.max(1, n);
    warpG = n < 3 ? 1 : clamp(250 / (span(n) * 830 * V.sx), 1, Math.min(2.4, 0.4 * n));
    areasDirty = true;
  }
  function warp(a, b, inv) {
    if (warpG === 1) return [a, b];
    const r = Math.hypot(a, b); if (r < 1e-6) return [a, b];
    const u = clamp((r - 300) / (R1 - 300), 0, 1), g = 1 + (warpG - 1) * u * u * (3 - 2 * u);
    if (g === 1) return [a, b];
    const t = Math.atan2(-a, b), at = Math.abs(t), sg = t < 0 ? -1 : 1, h = warpH, Hh = h * g;
    let nt;
    if (!inv) nt = at <= h ? at * g : Hh + (at - h) * (Math.PI - Hh) / (Math.PI - h);
    else nt = at <= Hh ? at / g : h + (at - Hh) * (Math.PI - h) / (Math.PI - Hh);
    nt *= sg;
    return [-r * Math.sin(nt), r * Math.cos(nt)];
  }
  function canonToBase(x, y) { const [a, b] = warp(...rot(x, y, -vr), false); return [V.cx + a * V.sx, V.cy + b * V.sy]; }
  function baseToCanon(bx, by) { return rot(...warp((bx - V.cx) / V.sx, (by - V.cy) / V.sy, true), vr); }
  function screenToBase(x, y) { return [(x - V.panX) / V.zoom, (y - V.panY) / V.zoom]; }
  function baseToScreen(x, y) { return [x * V.zoom + V.panX, y * V.zoom + V.panY]; }
  function seatRot(pid) { // card rotation for cards lying in a seat's area
    const sa = seatAng.get(pid); if (!sa) return 0;
    const [ax, ay] = canonToBase(...rot(0, R1, sa.cur)), [bx, by] = canonToBase(...rot(0, R2, sa.cur));
    return Math.atan2(by - ay, bx - ax) - Math.PI / 2;
  }
  function areaAt(x, y) {
    const n = players.length, half = span(n) / 2;
    for (const p of players) {
      const sa = seatAng.get(p.id); if (!sa) continue;
      const [lx, ly] = rot(x, y, -sa.cur);
      if (Math.hypot(lx, ly) < R1) continue;
      if (Math.abs(Math.atan2(-lx, ly)) <= half) return p.id;
    }
    return null;
  }
  // Does a card lying at canonical (px, py) touch the rim or someone else's area, judged as it is
  // drawn on this screen: by its centre and its four corners? On a narrow phone a card is big
  // compared to the table, so its corners reach an area long before its centre does.
  // Returns 'rim', the seat angle of the area it touches, or null.
  function cardHits(px, py, sc, withMine) {
    const n = players.length, half = span(n) / 2, hw = 50 * sc, hh = 70 * sc;
    if (Math.hypot(px, py) > TABLE_MAX) return 'rim';
    const seats = [];
    players.forEach((q, i) => { if (withMine || q.id !== me) seats.push(phi(i, n)); });
    const inSeat = (x, y, a, edge) => {
      const [lx, ly] = rot(x, y, -a), r = Math.hypot(lx, ly);
      return r > edge && Math.abs(Math.atan2(-lx, ly)) < half + 30 / Math.max(r, 1);
    };
    for (const a of seats) if (inSeat(px, py, a, R1 - 64)) return a;
    const [bx, by] = canonToBase(px, py);
    for (const [dx, dy] of [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]]) {
      const [cx, cy] = baseToCanon(bx + dx, by + dy);
      if (Math.hypot(cx, cy) > R_FELT - 8) return 'rim';
      for (const a of seats) if (inSeat(cx, cy, a, R1 - 6)) return a;
    }
    return null;
  }
  // slide a spot towards the middle until a card there touches nothing
  function clearSpot(x, y, sc, withMine) {
    for (let k = 0; k < 90 && cardHits(x, y, sc, withMine) !== null; k++) { const r = Math.hypot(x, y) || 1; x -= x / r * 10; y -= y / r * 10; }
    return [x, y];
  }
  function mult(region) {
    if (region === me) return Math.min((V.small ? 1.85 : 1.3) * cardSize, V.meMax || 9);
    if (region) return V.small ? 0.95 : 0.88;
    return (V.small ? 1.4 : 1.08) * cardSize;
  }

  // ---------- zoom & pan ----------
  function clampPan() {
    if (V.zoom <= 1.001) { V.zoom = 1; V.panX = 0; V.panY = 0; return; }
    V.panX = clamp(V.panX, V.W - V.W * V.zoom, 0);
    V.panY = clamp(V.panY, V.H - V.H * V.zoom, 0);
  }
  function applyZoom() { kick(); world.style.transform = `translate3d(${V.panX}px,${V.panY}px,0) scale(${V.zoom})`; }
  function zoomAt(sx, sy, z) {
    const [bx, by] = screenToBase(sx, sy);
    V.zoom = clamp(z, 1, 4);
    V.panX = sx - bx * V.zoom; V.panY = sy - by * V.zoom;
    clampPan(); applyZoom();
  }
  stage.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, V.zoom * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });

  // ---------- areas (SVG) ----------
  function drawAreas() {
    areasDirty = false;
    const n = players.length; if (!n) { areasSvg.innerHTML = ''; return; }
    const half = span(n) / 2, N = 28;
    let html = '';
    for (const p of players) {
      const sa = seatAng.get(p.id); if (!sa) continue;
      const pts = [];
      for (let k = 0; k <= N; k++) pts.push(canonToBase(...rot(0, R2, sa.cur - half + (2 * half * k) / N)));
      for (let k = N; k >= 0; k--) pts.push(canonToBase(...rot(0, R1, sa.cur - half + (2 * half * k) / N)));
      const d = 'M' + pts.map((q) => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join('L') + 'Z';
      const hot = p.id === hotArea, bad = hot && nopeArea;
      const col = bad ? '#ff5a4a' : (p.on ? p.color : '#8a857c');
      const mine = p.id === me;
      const fo = bad ? 0.16 : hot ? 0.26 : mine ? 0.12 : 0.075;
      const so = hot ? 0.95 : mine ? 0.65 : 0.38;
      html += `<path d="${d}" fill="${col}" fill-opacity="${fo}" stroke="${col}" stroke-opacity="${so}" stroke-width="${hot ? 2.5 : mine ? 1.8 : 1.3}" stroke-dasharray="${p.on || hot ? '' : '6 5'}" stroke-linejoin="round"/>`;
      if (hot && !bad) html += `<path d="${d}" fill="none" stroke="${col}" stroke-opacity=".35" stroke-width="9" stroke-linejoin="round" filter="url(#soft)"/>`;
    }
    areasSvg.innerHTML = '<defs><filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="4"/></filter></defs>' + html;
  }

  // ---------- entities ----------
  // Pip layouts for 2-10 (x, y in card pixels; pips below the middle are drawn upside down)
  const L = 40, C = 50, R = 60;
  const PIPS = {
    2: [[C, 34], [C, 106]],
    3: [[C, 34], [C, 70], [C, 106]],
    4: [[L, 34], [R, 34], [L, 106], [R, 106]],
    5: [[L, 34], [R, 34], [C, 70], [L, 106], [R, 106]],
    6: [[L, 34], [R, 34], [L, 70], [R, 70], [L, 106], [R, 106]],
    7: [[L, 34], [R, 34], [C, 52], [L, 70], [R, 70], [L, 106], [R, 106]],
    8: [[L, 34], [R, 34], [C, 52], [L, 70], [R, 70], [C, 88], [L, 106], [R, 106]],
    9: [[L, 34], [R, 34], [L, 58], [R, 58], [C, 70], [L, 82], [R, 82], [L, 106], [R, 106]],
    10: [[L, 34], [R, 34], [C, 46], [L, 58], [R, 58], [L, 82], [R, 82], [C, 94], [L, 106], [R, 106]],
  };
  const EMBLEM = {
    K: '<path d="M2 14.5 3.6 4.6 8 9.2 12 2.4 16 9.2 20.4 4.6 22 14.5Z"/><circle cx="12" cy="2.4" r="1.6"/><rect x="2" y="12.6" width="20" height="2.6" rx=".8"/>',
    Q: '<path d="M3 14.5C4.6 7.6 8.4 5 12 5s7.4 2.6 9 9.5Z"/><circle cx="12" cy="3.2" r="2"/><circle cx="6.4" cy="7.4" r="1.2"/><circle cx="17.6" cy="7.4" r="1.2"/>',
    J: '<path d="M3.5 14.5C3.5 8.8 7.4 5.6 12.5 5.6S21 8.8 21 14.5Z"/><path d="M13 5.8C13.6 2 18.4.4 22.4 1.8 18.8 2.2 16.6 3.6 15.6 6.4Z"/>',
  };
  const faceCache = new Map();
  function faceHTML(v) {
    let h = faceCache.get(v); if (h) return h;
    if (v.startsWith('JK')) {
      const red = v === 'JKR', col = 'JOKER'.split('').map((c) => `<span>${c}</span>`).join('');
      h = `<div class="face jk${red ? ' red' : ''}"><div class="jkc">${col}</div>`
        + `<svg class="jks" viewBox="0 0 24 24"><path fill="currentColor" d="M12 1.8l2.9 6.6 7.1.6-5.4 4.7 1.6 7-6.2-3.8-6.2 3.8 1.6-7L2 9l7.1-.6z"/><circle cx="12" cy="12.4" r="2.3" fill="#fbf9f3"/></svg>`
        + `<div class="jkc br">${col}</div></div>`;
      faceCache.set(v, h);
      return h;
    }
    const s = v.slice(-1), r = v.slice(0, -1), sym = SUIT[s];
    const red = s === 'H' || s === 'D';
    let mid;
    if (r === 'J' || r === 'Q' || r === 'K') {
      const half = `<div class="ch"><svg viewBox="0 0 24 16">${EMBLEM[r]}</svg><b>${r}</b><i>${sym}</i></div>`;
      mid = `<div class="court">${half}${half.replace('class="ch"', 'class="ch dn"')}</div>`;
    } else if (r === 'A') {
      mid = `<div class="ace${s === 'S' ? ' big' : ''}">${sym}</div>`;
    } else {
      mid = PIPS[r].map(([x, y]) => `<span class="pip${y > 70 ? ' dn' : ''}" style="left:${x}px;top:${y}px">${sym}</span>`).join('');
    }
    h = `<div class="face${red ? ' red' : ''}"><div class="cn tl"><b>${r}</b><i>${sym}</i></div>${mid}<div class="cn br"><b>${r}</b><i>${sym}</i></div></div>`;
    faceCache.set(v, h);
    return h;
  }
  function hash(id) { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0; return h; }
  function jitter(id) { return ((((hash(id) % 1000) + 1000) % 1000) / 1000 - 0.5) * 0.14; }
  function thickShadow(n) {
    if (n <= 1) return 'none';
    const L = Math.min(18, Math.ceil(n / 3)), a = [];
    for (let i = 1; i <= L; i++) a.push(`${(i * 0.22).toFixed(2)}px ${(i * 0.85).toFixed(2)}px 0 ${i % 2 ? '#cfc7b4' : '#f3eee2'}`);
    a.push(`${(L * 0.22 + 1).toFixed(1)}px ${(L * 0.85 + 3).toFixed(1)}px 9px rgba(0,0,0,.45)`);
    return a.join(',');
  }
  // A spread stack: the cards right under the top one fan out above it. The extra card layers
  // are only created the first time a stack is spread that far.
  function spreadPile(e) {
    const sp = e.s.k === 'p' && e.s.sp ? e.s.sp : null, key = sp ? sp.map((v) => v || '-').join() : '';
    if (key === (e.spKey || '')) return;
    e.spKey = key;
    if (!e.fan) e.fan = [];
    const want = sp ? sp.length : 0;
    for (let i = e.fan.length; i < want; i++) { // deeper cards go further under
      const d = document.createElement('div'); d.className = 'fanc fan'; d.style.setProperty('--k', i + 1);
      e.el.insertBefore(d, e.thick.nextSibling); e.fan[i] = d;
    }
    if (want) { // a few cards fan upwards; more fan out diagonally, so each card's corner (rank and suit) stays readable
      const big = want > 2;
      e.el.style.setProperty('--sx', (big ? -27 : -12) + 'px');
      e.el.style.setProperty('--st', (big ? -29 : -44) + 'px');
      e.el.style.setProperty('--rt', (big ? -1.5 : -5) + 'deg');
    }
    e.fan.forEach((d, i) => {
      const v = sp && i < sp.length ? sp[i] : undefined;
      if (v === undefined) { d.classList.remove('open'); return; }
      d.innerHTML = v ? faceHTML(v) : '<div class="back"></div>';
      void d.offsetWidth; d.classList.add('open');
    });
    if (sp) snd.pick(0.8);
  }
  function makeEnt(s) {
    const el = document.createElement('div');
    el.className = 'ent';
    el.dataset.id = s.id;
    el.innerHTML = '<div class="thick"></div><div class="rf rf1"><div class="back"></div></div><div class="rf rf2"><div class="back"></div></div><div class="card"><div class="back"></div></div>';
    entsEl.appendChild(el);
    const e = { id: s.id, s, el, card: el.lastChild, thick: el.firstChild, v: undefined, n: -1, disp: null, local: null, cls: '' };
    ents.set(s.id, e);
    refresh(e);
    return e;
  }
  function setFace(e, v) {
    const old = e.card.querySelector('.face'); if (old) old.remove();
    if (v) { e.card.insertAdjacentHTML('beforeend', faceHTML(v)); e.card.classList.add('up'); } else e.card.classList.remove('up');
  }
  function anim(el, cls, ms) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); clearTimeout(el['_t' + cls]); el['_t' + cls] = setTimeout(() => el.classList.remove(cls), ms); }
  function refresh(e) {
    const s = e.s;
    e.rest = -1;
    const n = s.k === 'p' ? s.n : 1;
    const want = e.hideFace ? null : s.v;
    if (want !== e.v) {
      // the same single card turning over: show a real flip; anything else just swaps
      const turning = e.v !== undefined && !!want !== !!e.v && n === 1 && e.n === 1;
      e.v = want;
      if (turning) { anim(e.card, 'flip', 300); clearTimeout(e.flipT); e.flipT = setTimeout(() => setFace(e, e.v), 130); }
      else { clearTimeout(e.flipT); setFace(e, want); }
    }
    if (n !== e.n) { e.n = n; e.thick.style.boxShadow = thickShadow(n); e.thick.style.display = n > 1 ? '' : 'none'; }
    const holder = s.h || (e.local ? me : null);
    const shuf = !!(s.s || e.shufLocal || e.dealRiffle);
    if (shuf && !e.leaves) { // the cards that fall from each half during a riffle
      e.leaves = true;
      let h = '';
      for (let i = 0; i < 8; i++) h += `<div class="lf ${i % 2 ? 'r' : 'l'}" style="--i:${i}"><div class="back"></div></div>`;
      e.el.insertAdjacentHTML('beforeend', h);
    }
    const cls = 'ent' + (holder ? ' held' : '') + (shuf ? ' shuf' : '') + (e.hover ? ' hov' : '') + (canTouch(e) ? '' : ' other');
    if (cls !== e.cls) { e.cls = cls; e.el.className = cls; }
    const hp = holder && pById(holder);
    e.el.style.setProperty('--lc', hp ? hp.color : '#fff');
    if (s.sp || e.spKey) spreadPile(e);
  }
  function canTouch(e) {
    const s = e.s;
    if (s.h && s.h !== me) return false;
    if (s.k === 'c') return s.o === me;
    return true;
  }
  function lastMove(e, pid) {
    const p = pById(pid); if (!p) return;
    e.card.style.setProperty('--mc', p.color);
    anim(e.card, 'lastmv', 1800);
  }
  function removeEnt(e) { if (hovered === e) hovered = null; e.el.remove(); ents.delete(e.id); dropTag(e.id); }

  function onSnap(m) {
    me = m.you; roomCode = m.room;
    if (m.colors) colors = m.colors;
    applyTheme(m.theme); applySpreadN(m.spreadN); applyCfg(m.cfg);
    cancelGesture();
    for (const e of ents.values()) e.el.remove();
    ents.clear();
    seatAng.clear();
    setPlayers(m.players);
    const t = now();
    let deckBase = null;
    if (m.deal) deckBase = canonToBase(m.deal.x, m.deal.y);
    hovered = null;
    for (const s of m.ents) {
      const e = makeEnt(s);
      if (m.deal && s.d !== undefined) {
        if (s.v) { e.hideFace = true; e.v = null; setFace(e, null); }
        e.disp = { x: deckBase[0], y: deckBase[1], r: 0, sc: V.base * mult(null) };
        e.delayUntil = t + 900 + s.d * 55; // after the deck's riffle
        e.slow = true;
        e.el.style.zIndex = 50000 + 200 - s.d;
      }
    }
    if (m.deal) { // the draw pile riffles once before the deal
      const deck = [...ents.values()].find((e) => e.s.k === 'p' && e.s.n > 1);
      if (deck) {
        deck.dealRiffle = true; refresh(deck); snd.riffleOnce();
        setTimeout(() => { deck.dealRiffle = false; if (ents.has(deck.id)) refresh(deck); snd.place(0.6); }, 640);
      }
    }
    $('banner').hidden = true;
    if (m.deal) {
      toast(m.by ? `${m.byId === me ? 'You' : m.by} dealt a new round` : 'New round dealt');
      if (m.deal.hand < m.deal.asked) toast(`Not enough cards for ${m.deal.asked} each, so everyone got ${m.deal.hand}`);
    }
    syncShuffleSound();
    kick();
  }
  function onUpdate(m) {
    const shufPile = m.e.find((s) => s.k === 'p' && s.s);
    for (const s of m.e) {
      let e = ents.get(s.id);
      if (!e) {
        if (s.h && s.h !== me) snd.pick(0.6); // someone took a card off a stack
        e = makeEnt(s);
        const from = shufPile && ents.get(shufPile.id); // the top card lifted off a pile being shuffled slides out of it
        if (from && from !== e && from.disp) e.disp = Object.assign({}, from.disp);
        continue;
      }
      const was = e.s.h;
      if (was !== s.h && was !== me && !e.local) { if (s.h && s.h !== me) snd.pick(0.6); else if (was && !s.h) snd.place(0.75); }
      if (was && was !== me && !s.h && !s.l) lastMove(e, was); // someone else just put it down on the table
      if (e.local && s.h === me) { e.s = s; refresh(e); continue; } // I'm dragging it: keep my own position
      if (e.local) { e.local = null; }
      if (s.h !== me) e.shufLocal = false;
      e.dying = false;
      e.s = s;
      refresh(e);
    }
    for (const r of m.r) {
      const e = ents.get(r.id); if (!e) continue;
      const into = r.into && ents.get(r.into);
      if (gest && gest.ent === e) cancelGesture(true);
      if (into) {
        if (e.s.h && e.s.h !== me && !e.local) { snd.place(0.75); lastMove(into, e.s.h); }
        anim(into.card, 'bump', 260);
        e.local = null; e.flight = null; e.s = Object.assign({}, e.s, { x: into.s.x, y: into.s.y, l: 0, h: null, k: 'c' });
        e.dying = now() + 160; e.el.style.zIndex = 90000; e.rest = -1;
      } else removeEnt(e);
    }
    syncShuffleSound();
  }

  // ---------- frame loop: one rAF for everything, and it sleeps when nothing moves ----------
  let lastT = now(), rafOn = false, idleFrames = 0, viewEpoch = 0;
  function kick() { idleFrames = 0; if (!rafOn) { rafOn = true; lastT = now(); requestAnimationFrame(frame); } }
  let hotArea = null, nopeArea = false, targetPile = null;
  let joiningEnt = null;
  function setTarget(p) {
    const dragged = p && gest && gest.ent;
    if (joiningEnt !== dragged) { if (joiningEnt) joiningEnt.el.classList.remove('joining'); joiningEnt = dragged; if (dragged) dragged.el.classList.add('joining'); }
    if (targetPile === p) return;
    if (targetPile) targetPile.el.classList.remove('target');
    targetPile = p;
    if (p) p.el.classList.add('target');
  }
  function frame(t) {
    const dt = Math.min(0.05, Math.max(0.001, (t - lastT) / 1000)); lastT = t;
    let active = animateSeats(dt) || !!gest;
    if (areasDirty) { drawAreas(); viewEpoch++; } // the view changed: every card needs placing again
    const kFast = 1 - Math.exp(-dt * 18), kSlow = 1 - Math.exp(-dt * 7), kRot = 1 - Math.exp(-dt * 14), kSway = 1 - Math.exp(-dt * 10);
    let trails = false;
    for (const e of ents.values()) {
      if (e.rest === viewEpoch) continue; // lying still and nothing about it changed: skip it
      if (e.dying) { active = true; if (t > e.dying) { removeEnt(e); continue; } }
      if (e.flight) { active = true; flyStep(e, t); }
      const s = e.s;
      let bx, by, region;
      if (e.local) {
        bx = e.local.x; by = e.local.y; region = areaAt(...baseToCanon(bx, by));
      } else if (s.l) {
        const sa = seatAng.get(s.o);
        if (!sa) { e.el.style.display = 'none'; continue; }
        [bx, by] = canonToBase(...rot(s.x, s.y, sa.cur)); region = s.o;
      } else {
        [bx, by] = canonToBase(s.x, s.y);
        region = s.h ? areaAt(s.x, s.y) : null;
      }
      if (e.el.style.display === 'none') e.el.style.display = '';
      const held = !!(s.h || e.local);
      const r = region ? seatRot(region) : (held ? 0 : jitter(e.id));
      let sc = V.base * mult(region) * (held ? 1.08 : 1);
      if (s.l && s.o === me) { e.rx = bx; e.ry = by; e.rr = r; e.rsc = sc; } // where my hand card rests, for hover hit-tests
      if (e.hover && !held) { // lifted out of the hand a little, towards the middle of the table
        const L = 26 * sc;
        bx += Math.sin(r) * L; by -= Math.cos(r) * L; sc *= 1.03;
      }
      if (!e.disp || e.snapNext) { e.disp = { x: bx, y: by, r, sc }; e.snapNext = false; e.sway = 0; }
      const d = e.disp;
      if (e.delayUntil) {
        active = true;
        if (t < e.delayUntil) { apply(e); continue; }
        e.delayUntil = 0; e.el.style.zIndex = ''; snd.deal();
        e.dealFly = { t0: t, x: d.x, y: d.y, r: d.r, sc: d.sc, dur: 380 + Math.min(220, Math.hypot(bx - d.x, by - d.y) * 0.35) };
      }
      if (e.dealFly) { // a dealt card flies to its seat in a small arc, turning as it goes
        active = true;
        const f = e.dealFly, u = Math.min(1, (t - f.t0) / f.dur), k = 1 - Math.pow(1 - u, 3);
        const vx = bx - f.x, vy = by - f.y, len = Math.hypot(vx, vy) || 1, arc = Math.sin(Math.PI * u) * Math.min(70, len * 0.16);
        const side = hash(e.id) & 1 ? 1 : -1;
        d.x = f.x + vx * k + (-vy / len) * arc * side; d.y = f.y + vy * k + (vx / len) * arc * side;
        d.r = f.r + angDiff(f.r, r) * k + (1 - k) * 0.9 * side; d.sc = f.sc + (sc - f.sc) * k;
        apply(e);
        if (u >= 1) {
          e.dealFly = null; e.slow = false;
          d.x = bx; d.y = by; d.r = r; d.sc = sc;
          if (e.hideFace) { e.hideFace = false; refresh(e); } // the card lands and turns over for its owner
        }
        continue;
      }
      const k = e.local ? 1 : (e.slow ? kSlow : kFast);
      const ox = d.x;
      d.x += (bx - d.x) * k; d.y += (by - d.y) * k;
      // a held card sways with its horizontal speed, like a real card in your fingers
      const swayT = held ? clamp((d.x - ox) / dt * 0.00042, -0.32, 0.32) + 0.04 : 0;
      e.sway = (e.sway || 0) + (swayT - (e.sway || 0)) * kSway;
      d.r += angDiff(d.r, r + e.sway) * kRot; d.sc += (sc - d.sc) * kRot;
      if (e.slow && Math.abs(bx - d.x) < 0.6 && Math.abs(by - d.y) < 0.6) {
        e.slow = false;
        if (e.hideFace) { e.hideFace = false; refresh(e); } // dealt card lands and turns over for its owner
      }
      const still = !(Math.abs(bx - d.x) > 0.15 || Math.abs(by - d.y) > 0.15 || Math.abs(angDiff(d.r, r + e.sway)) > 0.002 || Math.abs(sc - d.sc) > 0.001);
      if (!still) active = true;
      apply(e);
      if (still && !held && !e.flight && !e.dying && !e.slow && !e.trail && !(e.flyUntil > t)) e.rest = viewEpoch;
      // a thrown card leaves a short streak in the thrower's colour
      if (e.flight || e.flyUntil > t) {
        (e.trail || (e.trail = [])).push({ x: d.x, y: d.y, t });
        active = true;
      }
      if (e.trail) {
        while (e.trail.length && t - e.trail[0].t > 190) e.trail.shift();
        if (e.trail.length) trails = true; else e.trail = null;
      }
    }
    if (trails || trailsShown) drawTrails(t, trails);
    // drop preview while I drag: the stack it would join glows, my area lights up,
    // and a whole stack over a hand area shows that it isn't allowed there
    let hot = null, nope = false, tgt = null;
    if (gest && gest.type === 'drag' && gest.ent.local) {
      const e = gest.ent;
      tgt = findOnto(e);
      if (!tgt) {
        const reg = areaAt(...baseToCanon(e.local.x, e.local.y));
        const n = e.s.k === 'p' ? e.s.n : 1;
        if (reg && (n > 1 || reg !== me)) { hot = reg; nope = true; } else if (reg === me) hot = me;
      }
    }
    setTarget(tgt);
    if (hot !== hotArea || nope !== nopeArea) { hotArea = hot; nopeArea = nope; drawAreas(); }
    if (updateLabels()) active = true;
    if (active) idleFrames = 0; else idleFrames++;
    if (idleFrames > 20) { rafOn = false; return; }
    requestAnimationFrame(frame);
  }
  const trailsSvg = $('trails');
  let trailsShown = false;
  const trailPool = [];
  function drawTrails(t, any) {
    trailsShown = any;
    let n = 0;
    if (any) for (const e of ents.values()) {
      const tr = e.trail; if (!tr || tr.length < 2) continue;
      const p = pById(e.s.h || (e.local ? me : null)) || pById(me);
      const col = p ? p.color : '#fff', w = 44 * (e.disp ? e.disp.sc : V.base);
      for (let i = 1; i < tr.length; i++) {
        const a = 1 - (t - tr[i].t) / 190; if (a <= 0) continue;
        let ln = trailPool[n];
        if (!ln) { ln = trailPool[n] = document.createElementNS('http://www.w3.org/2000/svg', 'line'); trailsSvg.appendChild(ln); }
        ln.setAttribute('x1', tr[i - 1].x.toFixed(1)); ln.setAttribute('y1', tr[i - 1].y.toFixed(1));
        ln.setAttribute('x2', tr[i].x.toFixed(1)); ln.setAttribute('y2', tr[i].y.toFixed(1));
        ln.setAttribute('stroke', col); ln.setAttribute('stroke-opacity', (a * 0.7).toFixed(2)); ln.setAttribute('stroke-width', (w * a).toFixed(1));
        ln.style.display = '';
        n++;
      }
    }
    for (let i = n; i < trailPool.length; i++) if (trailPool[i].style.display !== 'none') trailPool[i].style.display = 'none';
  }
  function apply(e) {
    const d = e.disp;
    const tr = `translate3d(${(d.x - 50).toFixed(1)}px,${(d.y - 70).toFixed(1)}px,0) rotate(${d.r.toFixed(4)}rad) scale(${d.sc.toFixed(4)})`;
    if (tr !== e.tr) { e.tr = tr; e.el.style.transform = tr; }
    if (!e.delayUntil && !e.dying) {
      const z = (e.local || e.s.h) ? 100000 + (e.s.z || 0) : (e.s.z || 0);
      if (z !== e.z) { e.z = z; e.el.style.zIndex = z; }
    }
  }
  kick();

  // ---------- labels (screen space so they stay readable at any zoom) ----------
  const seatLbls = new Map(), tagLbls = new Map();
  function buildSeatLabels() {
    for (const el of seatLbls.values()) el.remove();
    seatLbls.clear();
    for (const p of players) {
      const el = document.createElement('div');
      el.className = 'lbl seat' + (p.id === me ? ' me' : '') + (p.on ? '' : ' away');
      el.dataset.pid = p.id;
      if (!p.on && p.id !== me) el.title = `${p.name} is away: tap to give their seat away`;
      el.style.setProperty('--pc', p.color);
      el.innerHTML = '<span class="dot"></span><span class="nm"></span>';
      el.querySelector('.nm').textContent = p.name + (p.id === me ? ' (you)' : '');
      labelsEl.appendChild(el); seatLbls.set(p.id, el);
    }
    for (const e of ents.values()) refresh(e);
  }
  function placeLbl(el, sx, sy) {
    if (!el._w) { el._w = el.offsetWidth; el._h = el.offsetHeight; }
    const w = el._w, h = el._h;
    const tr = `translate3d(${Math.round(sx - w / 2)}px,${Math.round(sy - h / 2)}px,0)`;
    if (el._tr !== tr) { el._tr = tr; el.style.transform = tr; }
  }
  function dropTag(id) { const el = tagLbls.get(id); if (el) { el.remove(); tagLbls.delete(id); } }
  function updateLabels() {
    for (const p of players) {
      const el = seatLbls.get(p.id), sa = seatAng.get(p.id);
      if (!el || !sa) continue;
      // my own tag sits at the left end of my area so it never covers my hand
      const portrait = V.H > V.W, corner = p.id === me && !portrait && V.small;
      const [bx, by] = p.id === me && portrait ? canonToBase(...rot(0, R_FELT + 48, sa.cur)) // on the rim below my hand
        : canonToBase(...rot(0, R_FELT + 14, sa.cur + (p.id === me ? span(players.length) / 2 * 0.92 : 0)));
      let [sx, sy] = baseToScreen(bx, by);
      if (corner) { if (!el._w) placeLbl(el, 0, 0); sx = el._w / 2 + 10; sy = V.H - 20; } // a short screen: bottom-left corner, off the table
      if (!el._w) placeLbl(el, 0, 0);
      const off = sx < -20 || sx > V.W + 20 || sy < -10 || sy > V.H + 10; // seat scrolled out of view while zoomed
      if (el._off !== off) { el._off = off; el.style.visibility = off ? 'hidden' : ''; }
      placeLbl(el, clamp(sx, el._w / 2 + 4, V.W - el._w / 2 - 4), clamp(sy, 14, V.H - 14));
    }
    const live = new Set(), holding = new Set();
    for (const e of ents.values()) {
      if (e.s.h && e.s.h !== me && !e.s.s) holding.add(e.s.h);
      const s = e.s;
      const shufBy = s.s || (e.shufLocal ? me : null);
      const holder = shufBy || (s.h && s.h !== me ? s.h : null);
      if (!holder || !e.disp) continue;
      const p = pById(holder); if (!p) continue;
      live.add(e.id);
      let el = tagLbls.get(e.id);
      const kind = shufBy ? 'shufl' : 'tag';
      const text = shufBy ? `🔀 ${p.id === me ? 'You are' : p.name + ' is'} shuffling…` : p.name;
      if (!el || el._kind !== kind) {
        if (el) el.remove();
        el = document.createElement('div'); el._kind = kind; el.className = 'lbl ' + kind;
        labelsEl.appendChild(el); tagLbls.set(e.id, el);
      }
      if (el.textContent !== text) { el.textContent = text; el._w = 0; }
      el.style.setProperty('--pc', p.color);
      const [sx, sy] = baseToScreen(e.disp.x, e.disp.y);
      const half = 70 * e.disp.sc * V.zoom;
      const off = sx < -40 || sx > V.W + 40 || sy < -40 || sy > V.H + half + 40; // scrolled out of view while zoomed
      if (el._off !== off) { el._off = off; el.style.visibility = off ? 'hidden' : ''; }
      if (!el._w) placeLbl(el, 0, 0);
      placeLbl(el, clamp(sx, el._w / 2 + 4, V.W - el._w / 2 - 4), Math.max(14, sy - half - (kind === 'shufl' ? 22 : 12)));
    }
    for (const id of [...tagLbls.keys()]) if (!live.has(id)) dropTag(id);
    for (const p of players) {
      const el = seatLbls.get(p.id);
      if (el && el._on !== p.on) { el._on = p.on; el.classList.toggle('away', !p.on); el.title = !p.on && p.id !== me ? `${p.name} is away: tap to give their seat away` : ''; el._w = 0; }
    }
    // other players' pointers replay their movement a moment behind, so it is smooth between updates;
    // hidden while they carry a card
    let moving = false;
    const rt = now() - PT_DELAY;
    for (const [id, o] of pointers) {
      const b = o.buf; if (!b.length) continue;
      let x = b[b.length - 1].x, y = b[b.length - 1].y;
      if (rt < b[b.length - 1].t) {
        moving = true;
        let i = b.length - 1; while (i > 0 && b[i - 1].t > rt) i--;
        if (i === 0) { x = b[0].x; y = b[0].y; } else {
          const a = b[i - 1], c = b[i], f = (rt - a.t) / Math.max(1, c.t - a.t);
          x = a.x + (c.x - a.x) * f; y = a.y + (c.y - a.y) * f;
        }
      }
      const [sx, sy] = baseToScreen(...canonToBase(x, y));
      const hide = holding.has(id) || sx < -20 || sy < -20 || sx > V.W + 20 || sy > V.H + 20;
      if (o.hide !== hide) { o.hide = hide; o.el.classList.toggle('carry', hide); }
      const tr = `translate3d(${sx.toFixed(1)}px,${sy.toFixed(1)}px,0)`;
      if (o.tr !== tr) { o.tr = tr; o.el.style.transform = tr; }
    }
    return moving;
  }

  // ---------- live pointers ----------
  const pointers = new Map(); // player id -> { el, buf: recent positions [{ t, x, y }] in canonical table coordinates }
  const PT_SEND = 33, PT_DELAY = 75; // send 30 times a second; others show it 75ms behind so there is always a next point to move toward
  function onPointer(m) {
    if (m.id === me) return;
    const p = pById(m.id); if (!p) return;
    let o = pointers.get(m.id);
    if (m.off) { if (o) o.el.classList.add('gone'); return; }
    if (!o) {
      const el = document.createElement('div'); el.className = 'ptr';
      el.innerHTML = '<i></i><span></span>';
      labelsEl.appendChild(el);
      o = { el, buf: [] }; pointers.set(m.id, o);
    }
    o.el.style.setProperty('--pc', p.color);
    const nm = o.el.lastChild; if (nm.textContent !== p.name) nm.textContent = p.name;
    // when it was sent, on our clock: the sender's clock plus the smallest gap seen (network jitter only ever adds)
    const t = now();
    let at = t;
    if (typeof m.k === 'number') {
      const off = t - m.k;
      o.off = o.off === undefined || off < o.off ? off : o.off + (off - o.off) * 0.01; // follows slow drift
      at = m.k + o.off;
    }
    const b = o.buf, last = b[b.length - 1];
    if (last && at - last.t > 150) last.t = Math.max(last.t, at - PT_SEND); // after a pause, move off promptly, not slowly over the gap
    if (last && at <= last.t) at = last.t + 1;
    if (!last) b.push({ t: at - PT_SEND, x: m.x, y: m.y }); // first sight: appear in place
    b.push({ t: at, x: m.x, y: m.y });
    while (b.length > 2 && b[1].t < t - PT_DELAY - 200) b.shift();
    if (b.length > 12) b.splice(0, b.length - 12);
    o.el.classList.remove('gone', 'idle');
    clearTimeout(o.timer); o.timer = setTimeout(() => o.el.classList.add('idle'), 6000);
    kick();
  }
  let ptLast = 0, ptTimer = null, ptNext = null, ptX = 1e9, ptY = 1e9;
  function queuePointer(m) {
    ptNext = m;
    if (!ptTimer) ptTimer = setTimeout(flushPointer, Math.max(0, ptLast + PT_SEND - now()));
  }
  function flushPointer() {
    ptTimer = null; const m = ptNext; ptNext = null; if (!m) return;
    if (!m.off && Math.abs(m.x - ptX) < 1.5 && Math.abs(m.y - ptY) < 1.5) return;
    ptLast = now();
    if (m.off) { ptX = 1e9; sendMsg({ t: 'pt', off: 1 }); }
    else { ptX = m.x; ptY = m.y; sendMsg({ t: 'pt', x: m.x, y: m.y, k: Math.round(ptLast) }); }
  }
  function trackPointer(e) {
    if (!joined) return;
    const [cx, cy] = baseToCanon(...screenToBase(e.clientX, e.clientY));
    queuePointer({ x: Math.round(cx), y: Math.round(cy) });
  }
  stage.addEventListener('pointermove', trackPointer);
  // ---------- the hand card under the mouse rises a little ----------
  // Found from where the cards rest (not where they are drawn), so a lifted card doesn't slip
  // out from under the mouse and flicker.
  let hovered = null;
  function setHover(e) {
    if (hovered === e) return;
    if (hovered) { hovered.hover = false; hovered.rest = -1; if (ents.has(hovered.id)) refresh(hovered); }
    hovered = e;
    if (e) { e.hover = true; e.rest = -1; refresh(e); }
    kick();
  }
  function handCardAt(sx, sy) {
    const [px, py] = screenToBase(sx, sy);
    let best = null;
    for (const e of ents.values()) {
      const s = e.s;
      if (s.k !== 'c' || !s.l || s.o !== me || s.h || e.local || e.rx === undefined) continue;
      const dx = px - e.rx, dy = py - e.ry, c = Math.cos(-e.rr), sn = Math.sin(-e.rr);
      const lx = dx * c - dy * sn, ly = dx * sn + dy * c;
      const top = e === hovered ? 70 + 26 : 70; // a lifted card also counts where it now sticks out
      if (Math.abs(lx) <= 50 * e.rsc && ly <= 70 * e.rsc && ly >= -top * e.rsc && (!best || (s.z || 0) > (best.s.z || 0))) best = e;
    }
    return best;
  }
  stage.addEventListener('pointermove', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    setHover(gest ? null : handCardAt(ev.clientX, ev.clientY));
  });
  stage.addEventListener('pointerleave', () => setHover(null));
  stage.addEventListener('pointerdown', trackPointer);
  stage.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && joined) queuePointer({ off: 1 }); });
  window.addEventListener('blur', () => { if (joined) queuePointer({ off: 1 }); });

  // ---------- gestures ----------
  // pending -> (move) drag | (hold still) shuffle ; touches on empty table -> pan / pinch
  const ptrs = new Map();
  let gest = null, tmpN = 0, lastSend = 0, lastTapT = 0;
  const HOLD_MS_MOUSE = 380, HOLD_MS_TOUCH = 450;

  function centroid(ids) {
    let x = 0, y = 0, n = 0;
    for (const id of ids) { const p = ptrs.get(id); if (p) { x += p.x; y += p.y; n++; } }
    return n ? [x / n, y / n] : [0, 0];
  }
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault());

  stage.addEventListener('pointerdown', (e) => {
    if (!joined) return;
    kick();
    e.preventDefault();
    try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: now(), type: e.pointerType, button: e.button };
    ptrs.set(e.pointerId, p);
    const entEl = e.target.closest && e.target.closest('.ent');
    const ent = entEl ? ents.get(entEl.dataset.id) : null;

    if (gest) {
      // a second finger on the same stack while the first hasn't moved yet: move the whole stack
      if (gest.type === 'pending' && p.type === 'touch' && gest.ptrType === 'touch' && gest.ptrs.length === 1 && now() - gest.t0 < 500) {
        const first = ptrs.get(gest.ptrs[0]);
        const near = ent === gest.ent || (first && Math.hypot(first.x - p.x, first.y - p.y) < 140);
        if (near) { gest.ptrs.push(p.id); gest.mode = gest.mode === 'top' ? 'stack' : gest.mode; startDrag(); return; }
      }
      if (gest.type === 'pan' && p.type === 'touch') {
        gest = { type: 'pinch', ptrs: [gest.ptrs[0], p.id] };
        const [a, b] = gest.ptrs.map((id) => ptrs.get(id));
        gest.d0 = Math.hypot(a.x - b.x, a.y - b.y) || 1; gest.z0 = V.zoom; gest.c0 = centroid(gest.ptrs);
        gest.b0 = screenToBase(...gest.c0);
      }
      return;
    }
    if (ent && !ent.dying && !ent.flight && canTouch(ent) && !String(ent.id).startsWith('tmp')) {
      if (p.type === 'mouse' && e.button !== 0 && e.button !== 2) return;
      let mode;
      if (ent.s.k === 'c' || ent.s.n === 1) mode = 'move';
      else mode = (e.button === 2) ? 'stack' : 'top';
      gest = { type: 'pending', ent, ptrs: [p.id], t0: now(), mode, ptrType: p.type };
      if (mode === 'top') {
        const g = gest;
        g.timer = setTimeout(() => { if (gest === g && g.type === 'pending') startShuffle(); }, p.type === 'touch' ? HOLD_MS_TOUCH : HOLD_MS_MOUSE);
      }
    } else {
      gest = { type: 'pan', ptrs: [p.id], pan0: [V.panX, V.panY], s0: [p.x, p.y] };
    }
  });

  window.addEventListener('pointermove', (e) => {
    const p = ptrs.get(e.pointerId); if (!p) return;
    kick();
    p.x = e.clientX; p.y = e.clientY;
    if (!gest || !gest.ptrs.includes(e.pointerId)) return;
    if (gest.type === 'pending') {
      const thr = p.type === 'touch' ? 9 : 5;
      if (Math.hypot(p.x - p.x0, p.y - p.y0) > thr) startDrag();
    } else if (gest.type === 'drag') {
      dragMove();
    } else if (gest.type === 'pan') {
      if (V.zoom > 1) { V.panX = gest.pan0[0] + p.x - gest.s0[0]; V.panY = gest.pan0[1] + p.y - gest.s0[1]; clampPan(); applyZoom(); }
    } else if (gest.type === 'pinch') {
      const [a, b] = gest.ptrs.map((id) => ptrs.get(id)); if (!a || !b) return;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const c = centroid(gest.ptrs);
      V.zoom = clamp(gest.z0 * d / gest.d0, 1, 4);
      V.panX = c[0] - gest.b0[0] * V.zoom; V.panY = c[1] - gest.b0[1] * V.zoom;
      clampPan(); applyZoom();
    }
  });

  function pointerEnd(e) {
    const p = ptrs.get(e.pointerId); if (!p) return;
    if (e.clientX !== undefined && e.type === 'pointerup') { p.x = e.clientX; p.y = e.clientY; }
    if (!gest || !gest.ptrs.includes(e.pointerId)) { ptrs.delete(e.pointerId); return; }
    const g = gest;
    if (g.type === 'pending' && Math.hypot(p.x - p.x0, p.y - p.y0) > (p.type === 'touch' ? 9 : 5)) startDrag(); // moved but no move event came
    if (g.type === 'drag') dragMove();
    ptrs.delete(e.pointerId);
    if (g.type === 'pending') { clearTimeout(g.timer); gest = null; if (now() - p.t0 < 350) tapOn(g.ent, p); }
    else if (g.type === 'drag') endDrag();
    else if (g.type === 'shuffle') endShuffle();
    else if (g.type === 'pan') {
      gest = null;
      const t = now();
      if (Math.hypot(p.x - p.x0, p.y - p.y0) < 8 && t - p.t0 < 300) {
        if (areaAt(...baseToCanon(...screenToBase(p.x, p.y))) === me) tapOn(null, p, true); // my own area: tidy my hand
        else if (t - lastTapT < 350) { V.zoom = 1; clampPan(); applyZoom(); lastTapT = 0; } // double tap on empty table resets zoom
        else lastTapT = t;
      }
    } else if (g.type === 'pinch') {
      const rest = g.ptrs.filter((id) => id !== e.pointerId && ptrs.has(id));
      gest = rest.length ? { type: 'pan', ptrs: rest, pan0: [V.panX, V.panY], s0: [ptrs.get(rest[0]).x, ptrs.get(rest[0]).y] } : null;
    }
  }
  window.addEventListener('pointerup', pointerEnd);
  window.addEventListener('pointercancel', pointerEnd);
  window.addEventListener('blur', () => { for (const id of [...ptrs.keys()]) pointerEnd({ pointerId: id }); });

  function startDrag() {
    const g = gest; clearTimeout(g.timer);
    setHover(null);
    g.type = 'drag';
    document.body.classList.add('dragging');
    snd.pick();
    let e = g.ent;
    if (!e.disp) return cancelGesture();
    let sx0 = 0, sy0 = 0, n0 = 0; // offset measured from where the fingers/mouse went down
    for (const id of g.ptrs) { const q = ptrs.get(id); if (q) { sx0 += q.x0; sy0 += q.y0; n0++; } }
    const [px, py] = screenToBase(sx0 / (n0 || 1), sy0 / (n0 || 1));
    g.off = [e.disp.x - px, e.disp.y - py];
    if (g.mode === 'top') {
      // take the top card: show it moving at once, the server confirms with its real id
      const tmp = 'tmp' + (++tmpN);
      const s = { k: 'c', id: tmp, x: e.s.x, y: e.s.y, l: 0, o: null, h: me, z: 1e6, v: e.s.v };
      const ne = makeEnt(s);
      ne.disp = Object.assign({}, e.disp);
      ne.local = { x: e.disp.x, y: e.disp.y };
      sendMsg({ t: 'take', pile: e.id, tmp });
      g.ent = ne;
    } else {
      e.local = { x: e.disp.x, y: e.disp.y };
      sendMsg({ t: 'grab', id: e.id });
      refresh(e);
    }
    dragMove();
  }
  function dragMove() {
    const g = gest, e = g.ent;
    const [px, py] = screenToBase(...centroid(g.ptrs));
    let lx = px + g.off[0], ly = py + g.off[1];
    const [cx0, cy0] = baseToCanon(lx, ly), r0 = Math.hypot(cx0, cy0);
    if (r0 > TABLE_MAX) [lx, ly] = canonToBase(cx0 * TABLE_MAX / r0, cy0 * TABLE_MAX / r0); // a card can't be pulled off the table
    e.local = { x: lx, y: ly }; e.rest = -1;
    const t = now();
    const hist = g.hist || (g.hist = []);
    hist.push({ x: e.local.x, y: e.local.y, t });
    while (hist.length > 2 && t - hist[0].t > 110) hist.shift();
    if (t - lastSend > 40 && !e.id.startsWith('tmp')) {
      lastSend = t;
      const [cx, cy] = baseToCanon(e.local.x, e.local.y);
      sendMsg({ t: 'mv', id: e.id, x: Math.round(cx), y: Math.round(cy) });
    }
  }
  function findOnto(e, tight) {
    let best = null;
    const f = tight ? 0.3 : 0.42;
    const w = 100 * e.disp.sc, h = 140 * e.disp.sc;
    for (const o of ents.values()) {
      if (o === e || o.s.k !== 'p' || o.dying || !o.disp) continue;
      if (o.s.h && o.s.h !== me) continue;
      const dx = Math.abs(o.disp.x - e.local.x), dy = Math.abs(o.disp.y - e.local.y);
      const ow = 100 * o.disp.sc, oh = 140 * o.disp.sc;
      if (dx < f * Math.max(w, ow) && dy < f * Math.max(h, oh) && (!best || o.s.z > best.s.z)) best = o;
    }
    return best;
  }
  function endDrag() {
    const g = gest; gest = null;
    document.body.classList.remove('dragging');
    setTarget(null);
    const e = g.ent;
    if (!e.local) return;
    const onto = findOnto(e);
    const [cx, cy] = baseToCanon(e.local.x, e.local.y);
    if (!onto && areaAt(cx, cy) !== me && throwIt(e, g.hist, cx, cy)) return;
    let [dx, dy] = [cx, cy];
    if (!onto) { // a card for someone else lands on the felt right in front of their area, never half on it
      const reg = areaAt(cx, cy), stack = e.s.k === 'p' && e.s.n > 1;
      if (!(reg === me && !stack)) [dx, dy] = clearSpot(cx, cy, V.base * mult(null), reg === me);
    }
    const msg = { t: 'drop', x: Math.round(dx), y: Math.round(dy), onto: onto ? onto.id : null };
    snd.place();
    if (e.id.startsWith('tmp')) e.pendingDrop = msg;
    else { msg.id = e.id; sendMsg(msg); }
  }
  // ---------- flick to throw ----------
  // Let go of a card while it is moving fast and it slides on across the felt, slowing down.
  // It glances off the edges of other players' areas and off the rim, so a thrown card always
  // ends up on the open felt (or in your own hand, or on a stack it slides onto).
  const THROW_MIN_PX = 950, THROW_MAX = 4600, STEP = 1 / 120; // a flick: at least 950 screen pixels a second
  function throwIt(e, hist, cx, cy) {
    if (!hist || hist.length < 2) return false;
    const a = hist[0], b = hist[hist.length - 1], t = now();
    if (t - b.t > 70 || b.t - a.t < 12) return false; // the hand had stopped before letting go
    const [ax, ay] = baseToCanon(a.x, a.y), [bx, by] = baseToCanon(b.x, b.y), dt = (b.t - a.t) / 1000;
    if (Math.hypot(b.x - a.x, b.y - a.y) * V.zoom / dt < THROW_MIN_PX) return false;
    let vx = (bx - ax) / dt, vy = (by - ay) / dt;
    const sp = Math.hypot(vx, vy);
    if (sp > THROW_MAX) { vx *= THROW_MAX / sp; vy *= THROW_MAX / sp; }
    const f = flightPath(cx, cy, vx, vy);
    e.flight = Object.assign(f, { t0: t, sent: 0, bi: 0 });
    snd.whoosh();
    kick();
    return true;
  }
  function flightPath(x, y, vx, vy) {
    const half = span(players.length) / 2;
    const pts = [[x, y]], bounces = [];
    const sc = V.base * mult(null) * 1.08;
    const hits = (px, py) => cardHits(px, py, sc, false);
    for (let i = 0; i < 400; i++) {
      let nx = x + vx * STEP, ny = y + vy * STEP, hit = false;
      const r = Math.hypot(nx, ny), ux = nx / (r || 1), uy = ny / (r || 1);
      const h = hits(nx, ny), vr = vx * ux + vy * uy;
      // already touching something (e.g. thrown from right beside it) and heading for the middle: let it slide free
      if (h !== null && !(vr < 0 && hits(x, y) !== null)) {
        hit = true;
        const tx = vx - vr * ux, ty = vy - vr * uy;
        let inward = h === 'rim';
        if (!inward) { const [lx, ly] = rot(x, y, -h); inward = Math.abs(Math.atan2(-lx, ly)) < half; } // it was in front of the area, not beside it
        if (inward) { // ran into the rim or the inner edge of an area: bounce back inwards
          const k = vr > 0 ? 1.55 : 0; vx -= k * vr * ux; vy -= k * vr * uy;
        } else { vx = vr * ux - 0.55 * tx; vy = vr * uy - 0.55 * ty; } // came in from the side: bounce sideways
        nx = x; ny = y;
        bounces.push(pts.length);
      }
      x = nx; y = ny;
      // felt friction: a bit of drag plus a steady rub, so fast throws travel further but always stop
      let s = Math.hypot(vx, vy);
      const ns = Math.max(0, s * Math.exp(-2.6 * STEP) - 900 * STEP);
      if (hit) { vx *= 0.8; vy *= 0.8; }
      if (s > 0) { vx *= ns / s; vy *= ns / s; }
      pts.push([x, y]);
      if (ns < 30) break;
    }
    // never come to rest inside someone else's area
    for (let k = 0; k < 90 && hits(x, y) !== null; k++) { const r = Math.hypot(x, y) || 1; x -= x / r * 10; y -= y / r * 10; pts.push([x, y]); }
    return { pts, bounces };
  }
  function flyStep(e, t) {
    const f = e.flight;
    const pos = (t - f.t0) / 1000 / STEP;
    const i = Math.min(f.pts.length - 1, Math.floor(pos)), j = Math.min(f.pts.length - 1, i + 1), u = pos - Math.floor(pos);
    const x = f.pts[i][0] + (f.pts[j][0] - f.pts[i][0]) * u, y = f.pts[i][1] + (f.pts[j][1] - f.pts[i][1]) * u;
    e.local = (([bx, by]) => ({ x: bx, y: by }))(canonToBase(x, y));
    while (f.bi < f.bounces.length && f.bounces[f.bi] <= i) { f.bi++; snd.bounce(); }
    if (!e.id.startsWith('tmp') && t - f.sent > 40) { f.sent = t; sendMsg({ t: 'mv', id: e.id, x: Math.round(x), y: Math.round(y), f: 1 }); }
    if (i < f.pts.length - 1) return;
    // landed
    e.flight = null;
    const [lx, ly] = f.pts[f.pts.length - 1];
    if (e.disp) { e.disp.x = e.local.x; e.disp.y = e.local.y; }
    const onto = e.disp ? findOnto(e, true) : null; // only when it really comes to rest on a stack
    const msg = { t: 'drop', x: Math.round(lx), y: Math.round(ly), onto: onto ? onto.id : null };
    snd.place(0.9);
    if (e.id.startsWith('tmp')) e.pendingDrop = msg;
    else { msg.id = e.id; sendMsg(msg); }
  }

  // ---------- taps: double-tap your hand to tidy it, double-tap a stack to spread its top cards ----------
  let lastTap = { key: null, t: 0 };
  function tapOn(ent, p, myArea) {
    if (Math.hypot(p.x - p.x0, p.y - p.y0) > 8) return;
    const mineCard = ent && ent.s.k === 'c' && ent.s.l && ent.s.o === me;
    const key = myArea || mineCard ? 'hand' : ent && ent.s.k === 'p' && ent.s.n > 1 ? ent.id : null;
    const t = now();
    if (!key) { lastTap = { key: null, t: 0 }; return; }
    if (lastTap.key === key && t - lastTap.t < 380) {
      lastTap = { key: null, t: 0 };
      if (key === 'hand') tidyHand();
      else sendMsg({ t: 'spr', id: key });
    } else lastTap = { key, t };
  }
  const SUIT_ORDER = { S: 0, H: 1, C: 2, D: 3 }, RANK_ORDER = { A: 1, J: 11, Q: 12, K: 13 };
  let lastTidy = null;
  function handKey(list) { return list.map((e) => e.id + ':' + e.s.x + ',' + e.s.y + ',' + e.s.z).sort().join('|'); }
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
  function tidyHand() {
    const hand = [...ents.values()].filter((e) => e.s.k === 'c' && e.s.l && e.s.o === me && !e.s.h && !e.local && !e.flight);
    if (!hand.length) return;
    let items;
    if (lastTidy && lastTidy.key && lastTidy.key === handKey(hand)) {
      items = lastTidy.prev; lastTidy = null; // the same tidy hand again: put it back the way it was
    } else {
      const prev = [...hand].sort((a, b) => (a.s.z || 0) - (b.s.z || 0)).map((e) => [e.id, e.s.x, e.s.y]);
      const val = (e) => { const v = e.s.v || ''; if (v.startsWith('JK')) return 100 + (v === 'JKR' ? 0 : 1); const r = v.slice(0, -1); return SUIT_ORDER[v.slice(-1)] * 20 + (RANK_ORDER[r] || +r || 0); };
      const sorted = [...hand].sort((a, b) => val(a) - val(b));
      items = handSlots(players.length, sorted.length).map(([lx, ly], i) => [sorted[i].id, lx, ly]);
      const t = lastTidy = { prev, key: null };
      setTimeout(() => { if (lastTidy === t) t.key = handKey([...ents.values()].filter((e) => e.s.k === 'c' && e.s.l && e.s.o === me && !e.s.h && !e.local)); }, 700);
    }
    for (const [id] of items) { const e = ents.get(id); if (e) e.slow = true; }
    sendMsg({ t: 'tidy', c: items });
    snd.ripple(items.length);
  }

  function startShuffle() {
    const g = gest; g.type = 'shuffle';
    g.ent.shufLocal = true; refresh(g.ent);
    sendMsg({ t: 'sh', id: g.ent.id, on: 1 });
    syncShuffleSound();
    if (navigator.vibrate) try { navigator.vibrate(15); } catch (_) {}
  }
  function endShuffle() {
    const g = gest; gest = null;
    sendMsg({ t: 'sh', id: g.ent.id, on: 0 });
    g.ent.shufLocal = false; refresh(g.ent);
    snd.place(0.7); // squaring the deck
    syncShuffleSound();
  }
  function cancelGesture(keep) {
    document.body.classList.remove('dragging');
    setTarget(null);
    if (!gest) return;
    clearTimeout(gest.timer);
    if (!keep && gest.ent) { gest.ent.local = null; gest.ent.shufLocal = false; if (ents.has(gest.ent.id)) refresh(gest.ent); }
    gest = null;
    syncShuffleSound();
  }

  function onTook(m) {
    const e = ents.get(m.tmp); if (!e) return;
    if (m.k === 'p') { // it was the last card: we hold the pile itself
      const pile = ents.get(m.id);
      removeEnt(e);
      if (!pile) return;
      pile.local = e.local; pile.disp = e.disp; pile.flight = e.flight; refresh(pile);
      if (gest && gest.ent === e) gest.ent = pile;
      if (e.pendingDrop) { e.pendingDrop.id = pile.id; sendMsg(e.pendingDrop); }
      return;
    }
    ents.delete(m.tmp);
    e.id = m.id; e.s = Object.assign({}, e.s, { id: m.id }); e.el.dataset.id = m.id;
    const existing = ents.get(m.id); if (existing) existing.el.remove();
    ents.set(m.id, e);
    if (e.pendingDrop) { e.pendingDrop.id = m.id; sendMsg(e.pendingDrop); e.pendingDrop = null; }
    else if (e.local) { const [cx, cy] = baseToCanon(e.local.x, e.local.y); sendMsg({ t: 'mv', id: m.id, x: Math.round(cx), y: Math.round(cy) }); }
  }
  function onDeny(m) {
    const id = m.tmp || m.id;
    const e = ents.get(id); if (!e) return;
    if (gest && gest.ent === e) cancelGesture(true);
    if (m.tmp) removeEnt(e);
    else { e.local = null; e.shufLocal = false; refresh(e); }
    syncShuffleSound();
  }
})();
