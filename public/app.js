/* Mao table client: a shared virtual card table. No game rules live here. */
(() => {
  'use strict';

  // ---------- geometry (must match server.js) ----------
  const R_RIM = 1075, R_FELT = 1000, R1 = 690, R2 = 985;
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
    let muted = store.get('mute') === '1';
    function unlock() {
      if (ctx) { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return; }
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      try { ctx = new AC(); } catch (_) { return; }
      out = ctx.createGain(); out.gain.value = 0.9; out.connect(ctx.destination);
      noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.6), ctx.sampleRate);
      const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const ready = () => ctx && !muted && ctx.state === 'running';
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
      get muted() { return muted; },
      setMuted(m) { muted = m; store.set('mute', m ? '1' : '0'); },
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
      rattle(v = 1) { // dice tumbling on felt
        if (!ready()) return;
        const t0 = ctx.currentTime;
        for (let i = 0; i < 7; i++) { const t = t0 + i * 0.075 + Math.random() * 0.03; burst(t, 0.03, 'bandpass', 900 + Math.random() * 900, 1.5, (0.32 - i * 0.035) * v); thump(t, (0.12 - i * 0.012) * v); }
      },
      knock() { if (ready()) { const t = ctx.currentTime; burst(t, 0.03, 'bandpass', 1300, 1.4, 0.16); thump(t, 0.08); } },
      warpIn() { // a swirly slurp into the portal
        if (!ready()) return;
        const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.setValueAtTime(720, t); o.frequency.exponentialRampToValueAtTime(110, t + 0.36);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);
        o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.4);
        burst(t, 0.35, 'bandpass', 900, 0.6, 0.1);
      },
      pop() { // and out it pops
        if (!ready()) return;
        const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'triangle'; o.frequency.setValueAtTime(260, t); o.frequency.exponentialRampToValueAtTime(980, t + 0.09);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.2);
        burst(t, 0.05, 'highpass', 2500, 0.7, 0.12);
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
      if (intent.create && !intent.room) sendMsg({ t: 'create', name: intent.name });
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
        break;
      case 'snap': onSnap(m); break;
      case 'pl': setPlayers(m.players); break;
      case 'u': onUpdate(m); break;
      case 'mv': {
        const e = ents.get(m.id);
        if (e && !e.local) { e.s.x = m.x; e.s.y = m.y; }
        break;
      }
      case 'took': onTook(m); break;
      case 'pt': onPointer(m); break;
      case 'th':
        applyTheme(m.theme);
        toast(`${m.by === pById(me)?.name ? 'You' : m.by} changed the table to ${THEMES[m.theme] || m.theme}`);
        break;
      case 'deny': onDeny(m); break;
      case 'err':
        clearTimeout(wakeTimer);
        if (m.code === 'noroom') {
          if (intent && intent.room) store.del('tok.' + intent.room);
          stop();
          message('This table no longer exists', 'The table was reset by the server, create a new room.', 'Create a new room', () => { location.href = '/' + location.search; });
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
  $('createBtn').onclick = () => { const name = getName(); if (!name) return; intent = { create: true, name }; stopped = false; connect(); };
  function joinCode(code) { const name = getName(); if (!name) return; intent = { room: code, name }; stopped = false; connect(); }
  $('joinBtn').onclick = () => {
    const raw = $('codeIn').value.trim(); const mm = raw.match(/([A-Za-z0-9]{5})\/?(\?.*)?$/);
    if (!mm) { $('landErr').textContent = 'That doesn’t look like a room code.'; return; }
    joinCode(mm[1].toUpperCase());
  };
  $('codeIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinBtn').click(); });
  $('nameIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') (linkCode ? $('joinRoomBtn') : $('createBtn')).click(); });
  $('joinRoomBtn').onclick = () => joinCode(linkCode);

  if (linkCode && store.get('tok.' + linkCode)) { intent = { room: linkCode, name: store.get('name') || '' }; connect(); }
  else landing(linkCode);

  // ---------- HUD ----------
  $('copyBtn').onclick = async () => {
    const url = location.origin + '/r/' + roomCode;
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
  function showThemes(on) { $('themes').hidden = !on; $('themeBtn').classList.toggle('on', on); }
  $('themeBtn').onclick = () => showThemes($('themes').hidden);
  for (const b of document.querySelectorAll('#themes [data-theme]')) b.onclick = () => { if (b.dataset.theme !== theme) sendMsg({ t: 'theme', name: b.dataset.theme }); showThemes(false); };
  document.addEventListener('pointerdown', (e) => { if (!$('themes').hidden && !e.target.closest('#themes, #themeBtn')) showThemes(false); });
  function showSound() { $('soundBtn').classList.toggle('muted', snd.muted); $('soundBtn').title = snd.muted ? 'Sound is off' : 'Sound is on'; }
  $('soundBtn').onclick = () => { snd.setMuted(!snd.muted); showSound(); syncShuffleSound(); if (!snd.muted) snd.place(0.8); };
  showSound();
  const touchy = matchMedia('(pointer: coarse)').matches;
  document.body.classList.toggle('touch', touchy);
  function showHelp(on) { $('help').hidden = !on; if (!on) store.set('seenHelp', '1'); }
  $('helpBtn').onclick = () => showHelp(true);
  $('helpClose').onclick = () => showHelp(false);
  $('help').addEventListener('click', (e) => { if (e.target === $('help')) showHelp(false); });
  $('confirm').addEventListener('click', (e) => { if (e.target === $('confirm')) $('confirm').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { showHelp(false); showThemes(false); $('confirm').hidden = true; } });
  $('cancelRestart').onclick = () => { $('confirm').hidden = true; };
  $('doRestart').onclick = () => { $('confirm').hidden = true; sendMsg({ t: 'restart' }); };
  for (const id of ['hudL', 'hudR', 'confirm', 'help', 'themes']) $(id).addEventListener('pointerdown', (e) => e.stopPropagation());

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
  function mult(region) {
    if (region === me) return V.small ? 1.85 : 1.3;
    if (region) return V.small ? 0.95 : 0.88;
    return V.small ? 1.4 : 1.08;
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
  const DECO_HTML = {
    die: '<div class="dk die"><div class="dface"></div></div>',
    portal: '<div class="dk portal"><div class="pr p1"></div><div class="pr p2"></div><div class="pr p3"></div><div class="pcore"></div></div>',
  };
  const DIE_PIPS = { 1: [5], 2: [3, 7], 3: [3, 5, 7], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
  function setDie(e, v) {
    if (e.dieV === v) return;
    e.dieV = v;
    e.dk.firstChild.innerHTML = DIE_PIPS[v].map((k) => `<i style="grid-area:${Math.ceil(k / 3)}/${((k - 1) % 3) + 1}"></i>`).join('');
  }
  function makeDeco(s) {
    const el = document.createElement('div');
    el.dataset.id = s.id;
    el.innerHTML = DECO_HTML[s.type] || '<div class="dk"></div>';
    entsEl.appendChild(el);
    const e = { id: s.id, s, el, dk: el.firstChild, card: el.firstChild, disp: null, local: null, cls: '', deco: true };
    ents.set(s.id, e);
    if (s.type === 'die') setDie(e, s.st.v);
    e.stN = s.st.n;
    refresh(e);
    return e;
  }
  function rollDie(e) {
    const s = e.s, v = s.st.v, by = s.st.by;
    anim(e.dk, 'roll', 820);
    snd.rattle();
    clearInterval(e.rollT);
    let k = 0;
    e.rollT = setInterval(() => { // faces flicker while it tumbles, then it lands on the server's number
      if (++k >= 9) { clearInterval(e.rollT); e.dieV = 0; setDie(e, v); toast(`${by === pById(me)?.name ? 'You' : by} rolled a ${v}`); return; }
      let r; do { r = 1 + Math.floor(Math.random() * 6); } while (r === e.dieV);
      setDie(e, r);
    }, 85);
  }
  function makeEnt(s) {
    if (s.k === 'd') return makeDeco(s);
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
    if (e.deco) {
      if (s.st && s.st.n !== e.stN) { e.stN = s.st.n; if (s.type === 'die') rollDie(e); }
      const holder = s.h || (e.local ? me : null);
      const cls = 'ent deco d-' + s.type + (holder ? ' held' : '') + (canTouch(e) ? '' : ' other') + (e.near ? ' near' : '') + (targetPile === e ? ' target' : '');
      if (cls !== e.cls) { e.cls = cls; e.el.className = cls; }
      const hp = holder && pById(holder);
      e.el.style.setProperty('--lc', hp ? hp.color : '#fff');
      return;
    }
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
    const cls = 'ent' + (holder ? ' held' : '') + ((s.s || e.shufLocal) ? ' shuf' : '') + (canTouch(e) ? '' : ' other');
    if (cls !== e.cls) { e.cls = cls; e.el.className = cls; }
    const hp = holder && pById(holder);
    e.el.style.setProperty('--lc', hp ? hp.color : '#fff');
  }
  function canTouch(e) {
    const s = e.s;
    if (s.h && s.h !== me) return false;
    if (s.k === 'c') return s.o === me;
    return true;
  }
  function removeEnt(e) { e.el.remove(); ents.delete(e.id); dropTag(e.id); }

  function onSnap(m) {
    me = m.you; roomCode = m.room;
    applyTheme(m.theme);
    cancelGesture();
    for (const e of ents.values()) e.el.remove();
    ents.clear();
    seatAng.clear();
    setPlayers(m.players);
    const t = now();
    let deckBase = null;
    if (m.deal) deckBase = canonToBase(m.deal.x, m.deal.y);
    for (const s of m.ents) {
      const e = makeEnt(s);
      if (m.deal && s.d !== undefined) {
        if (s.v) { e.hideFace = true; e.v = null; setFace(e, null); }
        e.disp = { x: deckBase[0], y: deckBase[1], r: 0, sc: V.base * mult(null) };
        e.delayUntil = t + 250 + s.d * 55;
        e.slow = true;
        e.el.style.zIndex = 50000 + 200 - s.d;
      }
    }
    $('banner').hidden = true;
    if (m.deal) toast(m.by ? `${m.by === pById(me)?.name ? 'You' : m.by} dealt a new round` : 'New round dealt');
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
      if (e.local && s.h === me) { e.s = s; refresh(e); continue; } // I'm dragging it: keep my own position
      if (e.local) { e.local = null; }
      if (s.h !== me) e.shufLocal = false;
      if (s.wp) { // it went into the portal: slurp it in there, then pop it out of a vent
        const portal = ents.get(s.wp);
        if (portal && portal.disp && e.disp) { e.warp = { t0: now(), x: portal.disp.x, y: portal.disp.y }; e.el.style.zIndex = 90000; anim(portal.dk, 'gulp', 500); snd.warpIn(); }
      }
      e.dying = false;
      e.s = s;
      refresh(e);
    }
    for (const r of m.r) {
      const e = ents.get(r.id); if (!e) continue;
      const into = r.into && ents.get(r.into);
      if (gest && gest.ent === e) cancelGesture(true);
      if (into) {
        if (e.s.h && e.s.h !== me && !e.local) snd.place(0.75);
        anim(into.card, 'bump', 260);
        e.local = null; e.s = Object.assign({}, e.s, { x: into.s.x, y: into.s.y, l: 0, h: null, k: 'c' });
        e.dying = now() + 160; e.el.style.zIndex = 90000;
      } else removeEnt(e);
    }
    syncShuffleSound();
  }

  // ---------- frame loop: one rAF for everything, and it sleeps when nothing moves ----------
  let lastT = now(), rafOn = false, idleFrames = 0;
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
    if (areasDirty) drawAreas();
    const kFast = 1 - Math.exp(-dt * 18), kSlow = 1 - Math.exp(-dt * 7), kRot = 1 - Math.exp(-dt * 14), kSway = 1 - Math.exp(-dt * 10);
    for (const e of ents.values()) {
      if (e.dying) { active = true; if (t > e.dying) { removeEnt(e); continue; } }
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
      if (e.deco) region = null;
      const held = !!(s.h || e.local);
      let r = region ? seatRot(region) : (held || e.deco ? 0 : jitter(e.id));
      let sc = V.base * mult(region) * (held ? 1.08 : 1);
      if (e.warp) {
        const age = t - e.warp.t0;
        active = true;
        if (age < 360) { // spiral into the portal
          const d = e.disp, k = 1 - Math.exp(-dt * 16);
          d.x += (e.warp.x - d.x) * k; d.y += (e.warp.y - d.y) * k;
          d.r += dt * 16; d.sc += (V.base * 0.08 - d.sc) * k;
          apply(e); continue;
        }
        if (!e.warp.out) { // a vent opens where the card lands
          e.warp.out = true;
          openVent(bx, by);
          e.disp = { x: bx, y: by, r: r + 3, sc: V.base * 0.1 };
          e.el.style.zIndex = 90000;
          setTimeout(() => { anim(e.card, 'pop', 420); snd.pop(); }, 120);
        }
        if (age > 1200) { e.warp = null; e.z = null; }
      }
      if (!e.disp || e.snapNext) { e.disp = { x: bx, y: by, r, sc }; e.snapNext = false; e.sway = 0; }
      const d = e.disp;
      if (e.delayUntil) {
        active = true;
        if (t < e.delayUntil) { apply(e); continue; }
        e.delayUntil = 0; e.el.style.zIndex = ''; snd.deal();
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
      if (Math.abs(bx - d.x) > 0.15 || Math.abs(by - d.y) > 0.15 || Math.abs(angDiff(d.r, r + e.sway)) > 0.002 || Math.abs(sc - d.sc) > 0.001) active = true;
      apply(e);
    }
    // drop preview while I drag: the stack it would join glows, my area lights up,
    // and a whole stack over a hand area shows that it isn't allowed there
    let hot = null, nope = false, tgt = null;
    if (gest && gest.type === 'drag' && gest.ent.local && !gest.ent.deco) {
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
    if (decoReact(t)) active = true;
    if (active) idleFrames = 0; else idleFrames++;
    if (idleFrames > 20) { rafOn = false; return; }
    requestAnimationFrame(frame);
  }
  function apply(e) {
    const d = e.disp;
    const tr = `translate3d(${(d.x - 50).toFixed(1)}px,${(d.y - 70).toFixed(1)}px,0) rotate(${d.r.toFixed(4)}rad) scale(${d.sc.toFixed(4)})`;
    if (tr !== e.tr) { e.tr = tr; e.el.style.transform = tr; }
    if (!e.delayUntil && !e.dying && !e.warp) {
      const z = (e.local || e.s.h) ? 100000 + (e.s.z || 0) : (e.s.z || 0);
      if (z !== e.z) { e.z = z; e.el.style.zIndex = z; }
    }
  }
  kick();

  function openVent(bx, by) {
    const v = document.createElement('div');
    v.className = 'vent';
    const size = 170 * V.base * mult(null);
    Object.assign(v.style, { left: bx + 'px', top: by + 'px', width: size + 'px', height: size + 'px' });
    v.innerHTML = '<i></i><i></i>';
    entsEl.appendChild(v);
    setTimeout(() => v.remove(), 1300);
  }

  // decorations react to pointers and cards: the die leans towards whatever comes near and gets
  // knocked over when a card sweeps across it; the portal spins up and glows when something comes close
  let myMouse = null;
  function decoReact(t) {
    let busy = false;
    const pts = [];
    if (myMouse && t - myMouse.t < 4000) pts.push(screenToBase(myMouse.x, myMouse.y));
    for (const [, o] of pointers) if (o.bx !== undefined && !o.hide && !o.el.classList.contains('idle') && !o.el.classList.contains('gone')) pts.push([o.bx, o.by]);
    const cards = [];
    for (const c of ents.values()) if (!c.deco && c.disp && (c.local || c.s.h) && !c.warp) cards.push(c.disp);
    for (const e of ents.values()) {
      if (!e.deco || !e.disp || e.local || e.s.h) { if (e.deco && e.near) { e.near = false; refresh(e); } continue; }
      const R = 100 * e.disp.sc;
      let best = null, bd = Infinity, over = false;
      for (const [x, y] of pts) { const d = Math.hypot(x - e.disp.x, y - e.disp.y); if (d < bd) { bd = d; best = [x, y]; } }
      for (const c of cards) {
        const d = Math.hypot(c.x - e.disp.x, c.y - e.disp.y);
        if (d < bd) { bd = d; best = [c.x, c.y]; }
        if (Math.abs(c.x - e.disp.x) < 50 * c.sc + R * 0.3 && Math.abs(c.y - e.disp.y) < 70 * c.sc + R * 0.3) over = true; // the card overlaps it
      }
      const near = bd < R * 1.6;
      if (near !== e.near) { e.near = near; refresh(e); }
      if (e.s.type === 'die') {
        let lx = 0, ly = 0;
        if (best && near) { const f = Math.min(1, (R * 1.6 - bd) / R); lx = (best[0] - e.disp.x) / (bd || 1) * 5 * f; ly = (best[1] - e.disp.y) / (bd || 1) * 5 * f; }
        e.lean = e.lean || [0, 0];
        e.lean[0] += (lx - e.lean[0]) * 0.25; e.lean[1] += (ly - e.lean[1]) * 0.25;
        if (Math.abs(lx - e.lean[0]) > 0.05 || Math.abs(ly - e.lean[1]) > 0.05) busy = true;
        e.dk.style.setProperty('--lx', e.lean[0].toFixed(2) + 'px'); e.dk.style.setProperty('--ly', e.lean[1].toFixed(2) + 'px');
        if (over && !e.over && !e.dk.classList.contains('roll')) { anim(e.dk, 'knock', 480); snd.knock(); }
      }
      e.over = over;
    }
    return busy;
  }

  // ---------- labels (screen space so they stay readable at any zoom) ----------
  const seatLbls = new Map(), tagLbls = new Map();
  function buildSeatLabels() {
    for (const el of seatLbls.values()) el.remove();
    seatLbls.clear();
    for (const p of players) {
      const el = document.createElement('div');
      el.className = 'lbl seat' + (p.id === me ? ' me' : '') + (p.on ? '' : ' away');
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
      const portrait = V.H > V.W;
      const [bx, by] = p.id === me && portrait ? canonToBase(...rot(0, R_FELT + 48, sa.cur)) // on the rim below my hand
        : canonToBase(...rot(0, R_FELT + 14, sa.cur + (p.id === me ? span(players.length) / 2 * 0.92 : 0)));
      const [sx, sy] = baseToScreen(bx, by);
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
      if (el && el._on !== p.on) { el._on = p.on; el.classList.toggle('away', !p.on); el._w = 0; }
    }
    // other players' pointers glide to where their mouse or finger is; hidden while they carry a card
    let moving = false;
    for (const [id, o] of pointers) {
      const [bx, by] = canonToBase(o.x, o.y);
      if (o.bx === undefined) { o.bx = bx; o.by = by; }
      o.bx += (bx - o.bx) * 0.35; o.by += (by - o.by) * 0.35;
      if (Math.abs(bx - o.bx) > 0.3 || Math.abs(by - o.by) > 0.3) moving = true;
      const [sx, sy] = baseToScreen(o.bx, o.by);
      const hide = holding.has(id) || sx < -20 || sy < -20 || sx > V.W + 20 || sy > V.H + 20;
      if (o.hide !== hide) { o.hide = hide; o.el.classList.toggle('carry', hide); }
      const tr = `translate3d(${sx.toFixed(1)}px,${sy.toFixed(1)}px,0)`;
      if (o.tr !== tr) { o.tr = tr; o.el.style.transform = tr; }
    }
    return moving;
  }

  // ---------- live pointers ----------
  const pointers = new Map(); // player id -> { el, x, y } in canonical table coordinates
  function onPointer(m) {
    if (m.id === me) return;
    const p = pById(m.id); if (!p) return;
    let o = pointers.get(m.id);
    if (m.off) { if (o) o.el.classList.add('gone'); return; }
    if (!o) {
      const el = document.createElement('div'); el.className = 'ptr';
      el.innerHTML = '<i></i><span></span>';
      labelsEl.appendChild(el);
      o = { el }; pointers.set(m.id, o);
    }
    o.el.style.setProperty('--pc', p.color);
    const nm = o.el.lastChild; if (nm.textContent !== p.name) nm.textContent = p.name;
    o.x = m.x; o.y = m.y;
    o.el.classList.remove('gone', 'idle');
    clearTimeout(o.timer); o.timer = setTimeout(() => o.el.classList.add('idle'), 6000);
    kick();
  }
  let ptLast = 0, ptTimer = null, ptNext = null, ptX = 1e9, ptY = 1e9;
  function queuePointer(m) {
    ptNext = m;
    if (!ptTimer) ptTimer = setTimeout(flushPointer, Math.max(0, ptLast + 80 - now()));
  }
  function flushPointer() {
    ptTimer = null; const m = ptNext; ptNext = null; if (!m) return;
    if (!m.off && Math.abs(m.x - ptX) < 3 && Math.abs(m.y - ptY) < 3) return;
    ptLast = now();
    if (m.off) { ptX = 1e9; sendMsg({ t: 'pt', off: 1 }); }
    else { ptX = m.x; ptY = m.y; sendMsg({ t: 'pt', x: m.x, y: m.y }); }
  }
  function trackPointer(e) {
    if (!joined) return;
    if (e.pointerType === 'mouse') { myMouse = { x: e.clientX, y: e.clientY, t: now() }; kick(); }
    const [cx, cy] = baseToCanon(...screenToBase(e.clientX, e.clientY));
    queuePointer({ x: Math.round(cx), y: Math.round(cy) });
  }
  stage.addEventListener('pointermove', trackPointer);
  stage.addEventListener('pointerdown', trackPointer);
  stage.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && joined) { myMouse = null; queuePointer({ off: 1 }); } });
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
    if (ent && !ent.dying && canTouch(ent) && !String(ent.id).startsWith('tmp')) {
      if (p.type === 'mouse' && e.button !== 0 && e.button !== 2) return;
      let mode;
      if (ent.deco || ent.s.k === 'c' || ent.s.n === 1) mode = 'move';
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
    if (g.type === 'pending') {
      clearTimeout(g.timer); gest = null;
      if (g.ent.deco) { // a tap: roll the die / poke the portal
        if (g.ent.s.type === 'die') sendMsg({ t: 'act', id: g.ent.id });
        else { anim(g.ent.dk, 'gulp', 500); snd.knock(); }
      }
    }
    else if (g.type === 'drag') endDrag();
    else if (g.type === 'shuffle') endShuffle();
    else if (g.type === 'pan') {
      gest = null;
      const t = now();
      if (Math.hypot(p.x - p.x0, p.y - p.y0) < 8 && t - p.t0 < 300) { // double tap / click on empty table resets zoom
        if (t - lastTapT < 350) { V.zoom = 1; clampPan(); applyZoom(); lastTapT = 0; } else lastTapT = t;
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
    e.local = { x: px + g.off[0], y: py + g.off[1] };
    const t = now();
    if (t - lastSend > 40 && !e.id.startsWith('tmp')) {
      lastSend = t;
      const [cx, cy] = baseToCanon(e.local.x, e.local.y);
      sendMsg({ t: 'mv', id: e.id, x: Math.round(cx), y: Math.round(cy) });
    }
  }
  function findOnto(e) {
    let best = null;
    if (e.deco) return null;
    const w = 100 * e.disp.sc, h = 140 * e.disp.sc;
    const single = e.s.k === 'c' || e.s.n === 1;
    for (const o of ents.values()) {
      if (o === e || o.dying || !o.disp) continue;
      if (o.deco) { // the portal swallows single cards
        if (single && o.s.type === 'portal' && !(o.s.h && o.s.h !== me) && Math.hypot(o.disp.x - e.local.x, o.disp.y - e.local.y) < 0.55 * Math.max(w, 100 * o.disp.sc) && (!best || o.s.z > best.s.z)) best = o;
        continue;
      }
      if (o.s.k !== 'p') continue;
      if (o.s.h && o.s.h !== me) continue;
      const dx = Math.abs(o.disp.x - e.local.x), dy = Math.abs(o.disp.y - e.local.y);
      const ow = 100 * o.disp.sc, oh = 140 * o.disp.sc;
      if (dx < 0.42 * Math.max(w, ow) && dy < 0.42 * Math.max(h, oh) && (!best || o.s.z > best.s.z)) best = o;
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
    const msg = { t: 'drop', x: Math.round(cx), y: Math.round(cy), onto: onto ? onto.id : null };
    snd.place();
    if (e.id.startsWith('tmp')) e.pendingDrop = msg;
    else { msg.id = e.id; sendMsg(msg); }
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
      pile.local = e.local; pile.disp = e.disp; refresh(pile);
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
