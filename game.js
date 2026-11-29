/* Color Game — a perya-style colour dice game. Play money only. */
(() => {
  "use strict";

  // ---------- Config ----------
  const COLORS = [
    { id: "red",    name: "Red",    hex: "#ff3b5c", sym: "♥" },
    { id: "yellow", name: "Yellow", hex: "#ffd23f", sym: "★", light: true },
    { id: "green",  name: "Green",  hex: "#22c55e", sym: "♣" },
    { id: "blue",   name: "Blue",   hex: "#2f7bff", sym: "♦" },
    { id: "pink",   name: "Pink",   hex: "#ff6ad5", sym: "✿" },
    { id: "white",  name: "White",  hex: "#f4f1ea", sym: "●", light: true },
  ];
  const CHIPS = [
    { v: 10,   c: "#2f7bff" },
    { v: 50,   c: "#e11d48" },
    { v: 100,  c: "#16a34a" },
    { v: 500,  c: "#111827" },
    { v: 1000, c: "#9333ea" },
  ];
  // Face order on each cube, and the rotation [x, y] that brings that face to the front.
  const FACES = ["front", "back", "right", "left", "top", "bottom"];
  const FACE_ROT = { front: [0, 0], back: [0, 180], right: [0, -90], left: [0, 90], top: [-90, 0], bottom: [90, 0] };
  const START_BALANCE = 1000;
  const STORE_KEY = "colorgame.v1";
  const HISTORY_MAX = 100;
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------- State ----------
  const state = {
    balance: START_BALANCE,
    bets: Object.fromEntries(COLORS.map(c => [c.id, 0])),
    log: [],          // stack of {id, amt} for undo
    lastBets: null,   // {id: amt} from previous round
    rolling: false,
    chip: 10,
    muted: false,
    history: [],      // rounds, newest first: {n, d: [colour idx ×3], bet, net, t}
    filter: null,     // colour index the history list is filtered to
    stats: { rounds: 0, best: 0, streak: 0, peak: START_BALANCE, freq: COLORS.map(() => 0) },
  };

  // ---------- Helpers ----------
  const $ = s => document.querySelector(s);
  const fmt = n => n.toLocaleString("en-US");
  const totalBet = () => Object.values(state.bets).reduce((a, b) => a + b, 0);
  const rand = n => {
    const buf = new Uint32Array(1);
    // Rejection sampling for an unbiased result.
    const limit = Math.floor(0x100000000 / n) * n;
    do crypto.getRandomValues(buf); while (buf[0] >= limit);
    return buf[0] % n;
  };
  const randf = (a, b) => a + Math.random() * (b - a);

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        balance: state.balance + totalBet(), // bets on the table are refunded on reload
        lastBets: state.lastBets, chip: state.chip, muted: state.muted,
        history: state.history, stats: state.stats,
      }));
    } catch (_) { /* storage unavailable */ }
  }
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
      if (!d) return false;
      if (Number.isFinite(d.balance) && d.balance >= 0) state.balance = Math.floor(d.balance);
      if (d.lastBets) state.lastBets = d.lastBets;
      if (CHIPS.some(c => c.v === d.chip)) state.chip = d.chip;
      state.muted = !!d.muted;
      if (Array.isArray(d.history)) {
        // Older saves stored bare [i, i, i] arrays.
        state.history = d.history.slice(0, HISTORY_MAX)
          .map(r => Array.isArray(r) ? { n: null, d: r, bet: 0, net: 0, t: null } : r)
          .filter(r => Array.isArray(r.d) && r.d.length === 3);
      }
      if (d.stats && Array.isArray(d.stats.freq) && d.stats.freq.length === COLORS.length) Object.assign(state.stats, d.stats);
      return true;
    } catch (_) { return false; }
  }

  // ---------- Sound (Web Audio, synthesized) ----------
  const Sound = (() => {
    let ctx, master;
    let ambGain = null;
    const ensure = () => {
      if (state.muted) return null;
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        master = ctx.createGain(); master.gain.value = 0.35; master.connect(ctx.destination);
        startAmbience();
      }
      if (ctx.state === "suspended") ctx.resume();
      return ctx;
    };
    // Fairground crowd: looped brown noise, low-passed, slowly swelling.
    function startAmbience() {
      const len = ctx.sampleRate * 4, buf = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch); let last = 0;
        for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }
      }
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 650;
      const bp = ctx.createBiquadFilter(); bp.type = "peaking"; bp.frequency.value = 420; bp.gain.value = 8;
      ambGain = ctx.createGain(); ambGain.gain.value = 0.0001;
      const lfo = ctx.createOscillator(), lfoG = ctx.createGain();
      lfo.frequency.value = 0.13; lfoG.gain.value = 0.05; lfo.connect(lfoG).connect(ambGain.gain);
      src.connect(lp).connect(bp).connect(ambGain).connect(master);
      src.start(); lfo.start();
      ambGain.gain.setTargetAtTime(0.14, ctx.currentTime, 1.5);
    }
    // A few detuned voices through a moving formant: an "ooh", "aah" or groan from the crowd.
    const crowd = (dur, { at = 0, f0 = [150, 260], slide = 1.15, from = 450, to = 750, vol = 0.05, n = 7 } = {}) => {
      const c = ensure(); if (!c) return;
      const t = c.currentTime + at;
      const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 3;
      bp.frequency.setValueAtTime(from, t); bp.frequency.exponentialRampToValueAtTime(to, t + dur * 0.7);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      bp.connect(g).connect(master);
      for (let i = 0; i < n; i++) {
        const o = c.createOscillator(); o.type = "sawtooth";
        const f = randf(f0[0], f0[1]); o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * slide, t + dur);
        o.connect(bp); o.start(t + randf(0, 0.08)); o.stop(t + dur + 0.1);
      }
    };
    const tone = (freq, dur, { type = "sine", vol = 0.5, at = 0, slide = 0 } = {}) => {
      const c = ensure(); if (!c) return;
      const t = c.currentTime + at;
      const o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(master); o.start(t); o.stop(t + dur + 0.05);
    };
    const noise = (dur, { at = 0, vol = 0.4, freq = 2500, q = 3, to = 0, attack = 0, type = "bandpass" } = {}) => {
      const c = ensure(); if (!c) return;
      const t = c.currentTime + at;
      const len = Math.max(1, Math.floor(c.sampleRate * dur));
      const buf = c.createBuffer(1, len, c.sampleRate), data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = c.createBufferSource(); src.buffer = buf;
      const f = c.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
      if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
      const g = c.createGain();
      if (attack) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack); } else g.gain.value = vol;
      src.connect(f).connect(g).connect(master); src.start(t);
    };
    return {
      unlock: ensure,
      setMuted(m) {
        if (!ctx) { if (!m) ensure(); return; }
        master.gain.setTargetAtTime(m ? 0 : 0.35, ctx.currentTime, 0.05);
        if (!m && ctx.state === "suspended") ctx.resume();
      },
      shakeTick: p => { noise(0.03, { freq: randf(2400, 4800), vol: 0.12 + p * 0.4 }); if (Math.random() < p) noise(0.025, { at: 0.02, freq: randf(1500, 3000), vol: 0.1 + p * 0.3 }); },
      whoosh: () => noise(0.4, { freq: 500, to: 2600, q: 1.2, vol: 0.35, attack: 0.08 }),
      drumroll: dur => {
        for (let t = 0; t < dur; t += 0.045) noise(0.06, { at: t, freq: randf(160, 230), q: 1.2, vol: 0.12 + 0.5 * (t / dur) });
      },
      cymbal: () => noise(1.4, { freq: 6500, type: "highpass", q: 0.5, vol: 0.28 }),
      ooh: () => crowd(1.3, { from: 380, to: 620, slide: 1.25, vol: 0.06 }),
      cheer: (big = false) => {
        crowd(big ? 2.4 : 1.6, { f0: [220, 380], from: 800, to: 1100, slide: 1.1, vol: big ? 0.07 : 0.045, n: 10 });
        noise(big ? 2.2 : 1.4, { freq: 1600, q: 0.6, vol: big ? 0.3 : 0.18, attack: 0.15 });
        const claps = big ? 26 : 12;
        for (let i = 0; i < claps; i++) noise(0.03, { at: randf(0.1, big ? 2 : 1.3), freq: randf(1200, 2600), q: 1.5, vol: randf(0.15, 0.35) });
      },
      groan: () => crowd(1.1, { f0: [140, 220], from: 520, to: 340, slide: 0.8, vol: 0.05 }),
      click: () => tone(1200, 0.05, { type: "triangle", vol: 0.2 }),
      chip: () => { noise(0.04, { freq: 4000, vol: 0.5 }); noise(0.04, { at: 0.05, freq: 3200, vol: 0.35 }); },
      rattle: (dur) => { for (let t = 0; t < dur; t += randf(0.03, 0.09)) noise(0.03, { at: t, freq: randf(1800, 4200), vol: randf(0.15, 0.45) }); },
      thud: (at = 0, v = 1) => { tone(140, 0.18, { at, vol: 0.6 * v, slide: -80 }); noise(0.05, { at, freq: 900, vol: 0.4 * v, q: 1 }); },
      win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, { type: "triangle", at: i * 0.09, vol: 0.4 })),
      jackpot: () => {
        [523, 659, 784, 1047, 784, 1047, 1319, 1568].forEach((f, i) => tone(f, 0.25, { type: "square", at: i * 0.1, vol: 0.18 }));
        for (let i = 0; i < 10; i++) tone(randf(2000, 4000), 0.08, { at: 0.8 + i * 0.06, vol: 0.12 });
      },
      lose: () => { tone(330, 0.25, { type: "sawtooth", vol: 0.12, slide: -120 }); tone(247, 0.35, { type: "sawtooth", at: 0.2, vol: 0.12, slide: -100 }); },
      deny: () => tone(160, 0.15, { type: "square", vol: 0.15 }),
    };
  })();

  // ---------- Confetti ----------
  const Confetti = (() => {
    const cv = $("#confetti"), cx = cv.getContext("2d");
    let parts = [], running = false;
    const resize = () => { const d = devicePixelRatio || 1; cv.width = innerWidth * d; cv.height = innerHeight * d; cx.setTransform(d, 0, 0, d, 0, 0); };
    addEventListener("resize", resize); resize();
    const frame = () => {
      cx.clearRect(0, 0, innerWidth, innerHeight);
      parts = parts.filter(p => p.y < innerHeight + 40 && p.life > 0);
      for (const p of parts) {
        p.vy += p.light ? 0.04 : 0.22; p.vx *= p.light ? 0.92 : 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life--;
        cx.save(); cx.translate(p.x, p.y); cx.rotate(p.r);
        cx.fillStyle = p.c; cx.globalAlpha = Math.min(1, p.life / (p.light ? 20 : 40));
        if (p.round) { cx.beginPath(); cx.arc(0, 0, p.w / 2, 0, 7); cx.fill(); }
        else cx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
        cx.restore();
      }
      if (parts.length) requestAnimationFrame(frame); else { running = false; cx.clearRect(0, 0, innerWidth, innerHeight); }
    };
    return {
      dust(x, y, n = 10) {
        if (REDUCED) return;
        for (let i = 0; i < n; i++) {
          const a = randf(Math.PI * 1.05, Math.PI * 1.95), s = randf(1, 3.2);
          parts.push({ x: x + randf(-20, 20), y, vx: Math.cos(a) * s * 1.6, vy: Math.sin(a) * s, r: 0, vr: 0, w: randf(2, 5), h: 0,
            c: "rgba(225, 255, 235, .55)", life: randf(18, 34), round: true, light: true });
        }
        if (!running) { running = true; requestAnimationFrame(frame); }
      },
      burst(x, y, n = 120, palette = COLORS.map(c => c.hex)) {
        if (REDUCED) return;
        for (let i = 0; i < n; i++) {
          const a = randf(0, Math.PI * 2), s = randf(4, 13);
          parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 6, r: randf(0, 6), vr: randf(-0.3, 0.3),
            w: randf(6, 12), h: randf(8, 16), c: palette[i % palette.length], life: randf(90, 160), round: Math.random() < 0.25 });
        }
        if (!running) { running = true; requestAnimationFrame(frame); }
      },
    };
  })();

  // ---------- Build UI ----------
  const els = {
    balance: $("#balance"), total: $("#totalBet"), roll: $("#btnRoll"), msg: $("#trayMsg"),
    undo: $("#btnUndo"), clear: $("#btnClear"), double: $("#btnDouble"), rebet: $("#btnRebet"),
    board: $("#board"), chips: $("#chips"), dice: $("#diceRow"), history: $("#history"), heat: $("#heat"),
    toast: $("#toast"), sound: $("#btnSound"),
  };
  const tiles = {}, dice = [];

  COLORS.forEach((c, i) => {
    const t = document.createElement("button");
    t.className = "tile" + (c.light ? " light" : "");
    t.style.setProperty("--tc", c.hex);
    t.dataset.id = c.id;
    t.setAttribute("aria-label", `Bet on ${c.name}`);
    t.innerHTML = `<span class="key">${i + 1}</span><span class="sym">${c.sym}</span><span class="name">${c.name}</span><span class="stack"></span><span class="amt">0</span>`;
    els.board.appendChild(t);
    tiles[c.id] = t;

    let pressTimer = null, longPressed = false;
    t.addEventListener("click", () => { if (longPressed) { longPressed = false; return; } placeBet(c.id); });
    t.addEventListener("contextmenu", e => { e.preventDefault(); removeBet(c.id); });
    t.addEventListener("pointerdown", e => {
      if (e.pointerType !== "touch") return;
      longPressed = false;
      pressTimer = setTimeout(() => { longPressed = true; removeBet(c.id); navigator.vibrate?.(20); }, 450);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach(ev => t.addEventListener(ev, () => clearTimeout(pressTimer)));
  });

  CHIPS.forEach(ch => {
    const b = document.createElement("button");
    b.className = "chip"; b.style.setProperty("--chip", ch.c);
    b.setAttribute("role", "radio"); b.dataset.v = ch.v;
    b.setAttribute("aria-label", `${ch.v} coin chip`);
    b.innerHTML = `<b>${ch.v >= 1000 ? ch.v / 1000 + "K" : ch.v}</b>`;
    b.addEventListener("click", () => { state.chip = ch.v; Sound.chip(); render(); save(); });
    els.chips.appendChild(b);
  });

  for (let d = 0; d < 3; d++) {
    const slot = document.createElement("div");
    slot.className = "die-slot";
    slot.innerHTML = `<div class="die-shadow"></div><div class="die-hop"><div class="die">${
      FACES.map((f, i) => `<div class="face f-${f}" style="--fc:${COLORS[i].hex}" data-sym="${COLORS[i].sym}"></div>`).join("")
    }</div></div>`;
    els.dice.appendChild(slot);
    const die = slot.querySelector(".die");
    const start = rand(6), [x, y] = FACE_ROT[FACES[start]];
    const rz = randf(-12, 12);
    die.style.transform = `rotateZ(${rz}deg) rotateX(${x - 18}deg) rotateY(${y + 22}deg)`;
    dice.push({ slot, hop: slot.querySelector(".die-hop"), die, rx: x, ry: y });
  }

  COLORS.forEach(c => {
    const b = document.createElement("div");
    b.className = "bar"; b.style.setProperty("--hc", c.hex);
    b.innerHTML = `<i></i><small>0%</small>`;
    els.heat.appendChild(b);
  });

  // ---------- Rendering ----------
  let shownBalance = state.balance, balAnim = null;
  function animateBalance(to) {
    const from = shownBalance, t0 = performance.now(), dur = 700;
    cancelAnimationFrame(balAnim);
    els.balance.classList.remove("up", "down"); void els.balance.offsetWidth;
    if (to !== from) els.balance.classList.add(to > from ? "up" : "down");
    const step = now => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      shownBalance = Math.round(from + (to - from) * e);
      els.balance.textContent = fmt(shownBalance);
      if (k < 1) balAnim = requestAnimationFrame(step);
    };
    balAnim = requestAnimationFrame(step);
  }

  function renderStack(id) {
    const t = tiles[id], amt = state.bets[id];
    t.classList.toggle("has-bet", amt > 0);
    t.querySelector(".amt").textContent = fmt(amt);
    // Show up to 6 mini chips, denominations taken greedily from the bet.
    const stack = t.querySelector(".stack"); stack.innerHTML = "";
    let rem = amt, n = 0;
    for (const ch of [...CHIPS].reverse()) {
      while (rem >= ch.v && n < 6) { rem -= ch.v; n++; const m = document.createElement("i"); m.className = "mini"; m.style.setProperty("--chip", ch.c); stack.appendChild(m); }
    }
  }

  function render() {
    const tb = totalBet(), busy = state.rolling;
    els.total.textContent = fmt(tb);
    COLORS.forEach(c => { renderStack(c.id); tiles[c.id].disabled = busy; });
    els.chips.querySelectorAll(".chip").forEach(b => {
      const v = +b.dataset.v;
      b.setAttribute("aria-checked", String(v === state.chip));
      b.disabled = busy;
    });
    const lastTotal = state.lastBets ? Object.values(state.lastBets).reduce((a, b) => a + b, 0) : 0;
    els.undo.disabled = busy || !state.log.length;
    els.clear.disabled = busy || !tb;
    els.double.disabled = busy || !tb || tb > state.balance;
    els.rebet.disabled = busy || !lastTotal || lastTotal > state.balance + tb;
    els.roll.disabled = (busy && !shake) || !tb;
    els.roll.classList.toggle("ready", !busy && tb > 0);
    els.sound.textContent = state.muted ? "🔇" : "🔊";
    renderStats();
  }

  function renderStats() {
    const s = state.stats;
    $("#stRounds").textContent = fmt(s.rounds);
    $("#stBest").textContent = fmt(s.best);
    $("#stStreak").textContent = fmt(s.streak);
    $("#stPeak").textContent = fmt(s.peak);
    const total = s.freq.reduce((a, b) => a + b, 0), max = Math.max(1, ...s.freq);
    els.heat.querySelectorAll(".bar").forEach((b, i) => {
      b.querySelector("i").style.height = (total ? (s.freq[i] / max) * 70 : 4) + "%";
      b.querySelector("small").textContent = total ? Math.round((s.freq[i] / total) * 100) + "%" : "–";
    });
    els.history.innerHTML = state.history.slice(0, 14).map(r =>
      `<div class="h-item" title="${r.d.map(i => COLORS[i].name).join(", ")}">${r.d.map(i => `<i style="--hc:${COLORS[i].hex}"></i>`).join("")}</div>`).join("");
    renderLog();
  }

  let toastTimer;
  function toast(text) {
    els.toast.textContent = text; els.toast.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2000);
  }
  function setMsg(text, cls = "") { els.msg.textContent = text; els.msg.className = "tray-msg " + cls; }

  function floatNum(el, text, neg) {
    const r = el.getBoundingClientRect();
    const f = document.createElement("div");
    f.className = "float-num" + (neg ? " neg" : ""); f.textContent = text;
    f.style.left = r.left + r.width / 2 - 30 + "px"; f.style.top = r.top + r.height / 3 + "px";
    document.body.appendChild(f); setTimeout(() => f.remove(), 1500);
  }

  function flyChip(toId) {
    if (REDUCED) return;
    const src = els.chips.querySelector(`[data-v="${state.chip}"]`), dst = tiles[toId];
    if (!src) return;
    const a = src.getBoundingClientRect(), b = dst.getBoundingClientRect();
    const f = document.createElement("div");
    f.className = "flying-chip"; f.style.setProperty("--chip", CHIPS.find(c => c.v === state.chip).c);
    f.style.left = a.left + a.width / 2 - 15 + "px"; f.style.top = a.top + a.height / 2 - 15 + "px";
    document.body.appendChild(f);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      f.style.transform = `translate(${b.right - 30 - a.left - a.width / 2}px, ${b.bottom - 26 - a.top - a.height / 2}px) scale(.8)`;
      f.style.opacity = ".2";
    }));
    setTimeout(() => f.remove(), 380);
  }

  // ---------- History log ----------
  const logEls = { summary: $("#logSummary"), list: $("#logList"), meta: $("#logMeta") };
  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

  COLORS.forEach((c, i) => {
    const b = document.createElement("button");
    b.className = "log-color" + (c.light ? " light" : "");
    b.style.setProperty("--hc", c.hex);
    b.setAttribute("aria-pressed", "false");
    b.innerHTML = `<span class="lc-sym">${c.sym}</span><span class="lc-name">${c.name}</span><strong class="lc-count">0</strong><small class="lc-since"></small>`;
    b.addEventListener("click", () => { state.filter = state.filter === i ? null : i; Sound.click(); renderLog(); });
    logEls.summary.appendChild(b);
  });

  function renderLog() {
    const h = state.history;
    // Per colour: rounds it won in, and how many rounds ago it last showed up.
    logEls.summary.querySelectorAll(".log-color").forEach((b, i) => {
      const wins = h.filter(r => r.d.includes(i)).length;
      const since = h.findIndex(r => r.d.includes(i));
      b.querySelector(".lc-count").textContent = wins;
      b.querySelector(".lc-since").textContent = !h.length ? "–" : since === 0 ? "last roll" : since < 0 ? `not in ${h.length}` : `${since} ago`;
      b.classList.toggle("cold", h.length >= 8 && (since < 0 || since >= 8));
      b.setAttribute("aria-pressed", String(state.filter === i));
      b.title = `${COLORS[i].name}: won in ${wins} of ${h.length} rounds. Click to filter.`;
    });
    logEls.summary.classList.toggle("filtering", state.filter !== null);

    const rows = state.filter === null ? h : h.filter(r => r.d.includes(state.filter));
    logEls.meta.textContent = !h.length ? "" :
      state.filter === null ? `Last ${h.length} round${h.length > 1 ? "s" : ""} · newest first`
      : `${COLORS[state.filter].name} won in ${rows.length} of the last ${h.length} rounds · click again to show all`;

    if (!h.length) { logEls.list.innerHTML = `<li class="log-empty">No rolls yet. Place a bet and roll to start the history.</li>`; return; }
    logEls.list.innerHTML = rows.map(r => {
      const counts = {}; r.d.forEach(i => (counts[i] = (counts[i] || 0) + 1));
      const top = Math.max(...Object.values(counts));
      const tag = top === 3 ? `<span class="tag triple">Triple</span>` : top === 2 ? `<span class="tag double">Double</span>` : "";
      const res = !r.bet ? `<span class="res none">—</span>`
        : r.net > 0 ? `<span class="res up">+${fmt(r.net)}</span>`
        : r.net < 0 ? `<span class="res down">−${fmt(-r.net)}</span>` : `<span class="res even">±0</span>`;
      const dice = r.d.map(i => `<span class="lg-die${COLORS[i].light ? " light" : ""}${i === state.filter ? " match" : ""}" style="--hc:${COLORS[i].hex}" title="${COLORS[i].name}">${COLORS[i].sym}</span>`).join("");
      const names = r.d.map(i => COLORS[i].name).join(" · ");
      return `<li class="log-row">
        <span class="lg-n">${r.n ? "#" + r.n : ""}</span>
        <span class="lg-dice">${dice}</span>
        <span class="lg-names">${names} ${tag}</span>
        ${res}
        <time class="lg-t">${r.t ? timeFmt.format(r.t) : ""}</time>
      </li>`;
    }).join("");
  }

  // ---------- Betting ----------
  let clearFxTimer;
  function clearFx() {
    clearTimeout(clearFxTimer);
    COLORS.forEach(c => { tiles[c.id].classList.remove("win", "dim"); delete tiles[c.id].dataset.mult; });
    dice.forEach(d => d.slot.classList.remove("hit"));
  }

  function placeBet(id, amt = state.chip, silent = false) {
    if (state.rolling) return false;
    Sound.unlock();
    if (amt > state.balance) {
      if (!silent) { Sound.deny(); toast(state.balance ? `Only ${fmt(state.balance)} coins left — pick a smaller chip` : "No coins left to bet"); }
      return false;
    }
    clearFx();
    state.balance -= amt; state.bets[id] += amt; state.log.push({ id, amt });
    if (!silent) { Sound.chip(); flyChip(id); setMsg("Place your bets!"); }
    shownBalance = state.balance; els.balance.textContent = fmt(state.balance);
    render(); save();
    return true;
  }

  function removeBet(id) {
    if (state.rolling || !state.bets[id]) return;
    const idx = state.log.map(l => l.id).lastIndexOf(id);
    const amt = idx >= 0 ? state.log.splice(idx, 1)[0].amt : state.bets[id];
    const back = Math.min(amt, state.bets[id]);
    state.bets[id] -= back; state.balance += back;
    Sound.click(); animateBalance(state.balance); render(); save();
  }

  function undo() {
    if (state.rolling || !state.log.length) return;
    const { id, amt } = state.log.pop();
    state.bets[id] -= amt; state.balance += amt;
    Sound.click(); animateBalance(state.balance); render(); save();
  }

  function clearBets(silent = false) {
    if (state.rolling) return;
    const tb = totalBet(); if (!tb) return;
    state.balance += tb; COLORS.forEach(c => (state.bets[c.id] = 0)); state.log = [];
    if (!silent) { Sound.click(); animateBalance(state.balance); }
    render(); save();
  }

  function doubleBets() {
    const tb = totalBet();
    if (state.rolling || !tb) return;
    if (tb > state.balance) { Sound.deny(); toast("Not enough coins to double"); return; }
    COLORS.forEach(c => state.bets[c.id] && placeBet(c.id, state.bets[c.id], true));
    Sound.chip(); render();
  }

  function rebet() {
    if (state.rolling || !state.lastBets) return;
    const need = Object.values(state.lastBets).reduce((a, b) => a + b, 0);
    if (need > state.balance + totalBet()) { Sound.deny(); toast("Not enough coins to rebet"); return; }
    clearBets(true);
    Object.entries(state.lastBets).forEach(([id, amt]) => amt && placeBet(id, amt, true));
    Sound.chip(); setMsg("Same again — good luck!"); render();
  }

  // ---------- Rolling ----------
  // ---------- Shake, throw, roll ----------
  // Hold ROLL (or Space) to shake the cup; let go to throw. A tap shakes briefly, then throws.
  // How long you shake changes how hard the dice fly, never which colours come up.
  const fx = {
    tray: $("#tray"), wrap: $(".tray-wrap"), cup: $("#cup"), chute: $("#chute"), spot: $("#spotlight"),
    announce: $("#announce"), power: $("#power"), label: $("#rollLabel"),
  };
  let shake = null;

  function spotOn(on) {
    if (on) {
      const r = fx.tray.getBoundingClientRect();
      fx.spot.style.setProperty("--sx", r.left + r.width / 2 + "px");
      fx.spot.style.setProperty("--sy", r.top + r.height / 2 + "px");
      fx.spot.style.setProperty("--sw", r.width * 0.62 + "px");
      fx.spot.style.setProperty("--sh", r.height * 0.95 + "px");
    }
    fx.spot.classList.toggle("on", on);
  }

  function quake(px = 3) {
    if (REDUCED) return;
    fx.wrap.animate([
      { transform: "translate(0,0)" }, { transform: `translate(${-px}px, ${px * 0.6}px)` },
      { transform: `translate(${px * 0.8}px, ${-px * 0.4}px)` }, { transform: `translate(${-px * 0.4}px, ${px * 0.3}px)` }, { transform: "translate(0,0)" },
    ], { duration: 260, easing: "ease-out" });
  }

  let announceTimer;
  function announce(big, small, cls) {
    clearTimeout(announceTimer);
    fx.announce.className = "announce";
    fx.announce.querySelector("b").textContent = big;
    fx.announce.querySelector("small").textContent = small;
    void fx.announce.offsetWidth;
    fx.announce.classList.add("show", cls);
    announceTimer = setTimeout(() => fx.announce.classList.remove("show"), cls === "jackpot" ? 3200 : 2000);
  }

  function startShake() {
    if (state.rolling) return;
    if (!totalBet()) { Sound.deny(); toast("Place a bet on a colour first"); return; }
    Sound.unlock(); clearFx();
    state.rolling = true; state.lastBets = { ...state.bets };
    if (REDUCED) { render(); throwDice(0.5); return; }
    shake = { t0: performance.now(), power: 0, released: false, last: 0 };
    render();
    setMsg("Shaking… let go to throw!");
    fx.label.textContent = "RELEASE!";
    els.roll.classList.add("charging");
    fx.tray.classList.add("rolling");
    dice.forEach(d => d.slot.classList.add("in-cup"));
    fx.cup.classList.remove("pour"); fx.cup.classList.add("show");
    spotOn(true);
    const loop = now => {
      if (!shake) return;
      const held = (now - shake.t0) / 1000;
      shake.power = Math.min(1, held / 1.5);
      const a = 0.35 + shake.power * 0.65;
      fx.cup.style.transform = `translate(${Math.sin(now / 28) * 6 * a}px, ${Math.cos(now / 19) * 4 * a}px) rotate(${Math.sin(now / 33) * 14 * a}deg)`;
      fx.power.style.transform = `scaleX(${shake.power})`;
      if (now - shake.last > 95 - shake.power * 55) { Sound.shakeTick(shake.power); shake.last = now; }
      if ((shake.released && held >= 0.55) || held >= 3) { release(); return; }
      shake.raf = requestAnimationFrame(loop);
    };
    shake.raf = requestAnimationFrame(loop);
  }
  function endShake() { if (shake) shake.released = true; }
  function release() {
    const p = shake.power;
    cancelAnimationFrame(shake.raf); shake = null;
    els.roll.classList.remove("charging"); fx.label.textContent = "ROLL";
    fx.power.style.transform = "scaleX(0)";
    render();
    throwDice(p);
  }

  function throwDice(power) {
    const results = [rand(6), rand(6), rand(6)];
    // Suspense when the first two dice match: the third takes its time.
    const suspense = !REDUCED && results[0] === results[1];
    setMsg("Rolling…");

    fx.cup.style.transform = "";
    fx.cup.classList.remove("show"); fx.cup.classList.add("pour");
    Sound.whoosh();
    navigator.vibrate?.(15);

    const cr = fx.chute.getBoundingClientRect();
    const mouth = { x: cr.right - 8, y: cr.bottom - 10 };
    const delay = REDUCED ? 0 : 260; // cup tips before dice leave it
    const base = REDUCED ? 300 : 1250 + power * 450;
    let maxEnd = 0;

    dice.forEach((d, i) => {
      let dur = base + (REDUCED ? 0 : i * 230 + rand(160));
      if (suspense && i === 2) dur += 1500;
      const start = delay + (REDUCED ? 0 : i * 70);
      maxEnd = Math.max(maxEnd, start + dur);

      const [tx, ty] = FACE_ROT[FACES[results[i]]];
      const spins = REDUCED ? 0 : 2 + Math.round(power * 4) + rand(2) + (suspense && i === 2 ? 3 : 0);
      d.rx = Math.round(d.rx / 360) * 360 + spins * 360 * (rand(2) ? 1 : -1) + tx;
      d.ry = Math.round(d.ry / 360) * 360 + (spins + rand(2)) * 360 * (rand(2) ? 1 : -1) + ty;
      d.slot.style.setProperty("--dur", dur + "ms");
      d.slot.style.setProperty("--ease", suspense && i === 2 ? "cubic-bezier(.08,.75,.12,1)" : "cubic-bezier(.17,.67,.24,1.02)");

      setTimeout(() => {
        d.slot.classList.remove("in-cup");
        d.die.style.transform = `rotateZ(${randf(-14, 14)}deg) rotateX(${d.rx}deg) rotateY(${d.ry}deg)`;
        if (REDUCED) return;
        const sr = d.slot.getBoundingClientRect();
        const sx = mouth.x - (sr.left + sr.width / 2), sy = mouth.y - (sr.top + sr.height / 2);
        const h = 34 + power * 46, j = () => randf(-16, 16);
        const up = "cubic-bezier(.25,.7,.45,1)", down = "cubic-bezier(.55,0,.75,.35)";
        d.hop.getAnimations().forEach(a => a.cancel());
        d.hop.animate([
          { transform: `translate3d(${sx}px, ${sy}px, 0) scale(.55)`, opacity: 0, easing: down },
          { transform: `translate3d(${sx * 0.75}px, ${sy * 0.6}px, 30px) scale(.85)`, opacity: 1, offset: 0.08, easing: down },
          { transform: `translate3d(${sx * 0.42 + j()}px, 0, 0) scale(1)`, offset: 0.22, easing: up },
          { transform: `translate3d(${sx * 0.22 + j()}px, ${-h}px, 40px)`, offset: 0.35, easing: down },
          { transform: `translate3d(${sx * 0.08 + j()}px, 0, 0)`, offset: 0.48, easing: up },
          { transform: `translate3d(${j() * 0.5}px, ${-h * 0.4}px, 20px)`, offset: 0.58, easing: down },
          { transform: `translate3d(${j() * 0.2}px, 0, 0)`, offset: 0.67, easing: up },
          { transform: `translate3d(0, ${-h * 0.12}px, 0)`, offset: 0.73, easing: down },
          { transform: "translate3d(0, 0, 0)", offset: 0.8 },
          { transform: "translate3d(0, 0, 0)" },
        ], { duration: dur });
        d.slot.querySelector(".die-shadow").animate([{ opacity: 0 }, { opacity: 0, offset: 0.15 }, { opacity: 1 }], { duration: dur * 0.5 });

        // Impacts: sound, dust and a little tray shake, softer each bounce.
        [[0.22, 1], [0.48, 0.6], [0.67, 0.35], [0.8, 0.15]].forEach(([k, v]) => {
          Sound.thud(dur * k / 1000, v);
          setTimeout(() => {
            const r = d.slot.getBoundingClientRect();
            Confetti.dust(r.left + r.width / 2, r.bottom, Math.round(10 * v));
            if (v >= 0.6) quake(2.5 * v);
          }, dur * k);
        });
      }, start);
    });
    if (!REDUCED) Sound.rattle(0.5);

    if (suspense) {
      const firstTwo = delay + 70 + base + 230 + 160; // roughly when die 2 settles
      setTimeout(() => {
        const c = COLORS[results[0]];
        setMsg(`Two ${c.name}s… and the last one?`, "suspense");
        fx.tray.classList.add("suspense");
        Sound.ooh(); Sound.drumroll(Math.max(0.6, (maxEnd - firstTwo) / 1000 - 0.1));
      }, firstTwo * 0.82);
    }

    setTimeout(() => resolve(results), maxEnd + 120);
  }

  function resolve(results) {
    const counts = COLORS.map((_, i) => results.filter(r => r === i).length);
    let staked = 0, returned = 0, jackpot = false;

    COLORS.forEach((c, i) => {
      const bet = state.bets[c.id], k = counts[i];
      if (k) { tiles[c.id].classList.add("win"); tiles[c.id].dataset.mult = "×" + k; }
      else if (bet) tiles[c.id].classList.add("dim");
      if (!bet) return;
      staked += bet;
      if (k) {
        const win = bet * (1 + k); returned += win;
        if (k === 3) jackpot = true;
        floatNum(tiles[c.id], "+" + fmt(bet * k), false);
      } else floatNum(tiles[c.id], "−" + fmt(bet), true);
    });
    dice.forEach((d, i) => { if (state.bets[COLORS[results[i]].id]) { d.slot.classList.add("hit"); d.slot.style.setProperty("--hc", COLORS[results[i]].hex); } });

    const net = returned - staked;
    state.balance += returned;
    COLORS.forEach(c => (state.bets[c.id] = 0)); state.log = [];

    // Stats
    const s = state.stats;
    s.rounds++; results.forEach(r => s.freq[r]++);
    s.streak = net > 0 ? s.streak + 1 : 0;
    s.best = Math.max(s.best, net);
    s.peak = Math.max(s.peak, state.balance);
    state.history.unshift({ n: s.rounds, d: results, bet: staked, net, t: Date.now() });
    state.history = state.history.slice(0, HISTORY_MAX);

    // Feedback
    const names = results.map(r => COLORS[r].name).join(" · ");
    const tr = $("#tray").getBoundingClientRect();
    const hitDouble = COLORS.some((c, i) => counts[i] === 2 && state.lastBets[c.id]);
    const triple = counts.some(k => k === 3);
    fx.tray.classList.remove("rolling", "suspense");
    fx.cup.classList.remove("pour");
    spotOn(false);
    Sound.cymbal();
    if (jackpot) {
      announce("JACKPOT!", `+${fmt(net)} coins`, "jackpot");
      fx.tray.classList.add("celebrate"); setTimeout(() => fx.tray.classList.remove("celebrate"), 3200);
      Sound.cheer(true); quake(6);
      setMsg(`JACKPOT! ${names} · +${fmt(net)}`, "jackpot"); Sound.jackpot();
      Confetti.burst(innerWidth / 2, tr.top + tr.height / 2, 260);
      setTimeout(() => Confetti.burst(innerWidth * 0.2, innerHeight * 0.4, 120), 300);
      setTimeout(() => Confetti.burst(innerWidth * 0.8, innerHeight * 0.4, 120), 550);
      navigator.vibrate?.([60, 40, 60, 40, 120]);
    } else if (net > 0) {
      announce(hitDouble ? "DOUBLE!" : "WIN!", `+${fmt(net)} coins`, "win");
      fx.tray.classList.add("celebrate"); setTimeout(() => fx.tray.classList.remove("celebrate"), 2000);
      Sound.cheer(net >= staked);
      setMsg(`${names} · You win ${fmt(net)}!`, "win"); Sound.win();
      Confetti.burst(innerWidth / 2, tr.top + tr.height / 2, net >= staked * 2 ? 180 : 90);
      if (s.streak >= 3) toast(`🔥 ${s.streak} wins in a row!`);
    } else if (net === 0) {
      announce("PUSH", "you broke even", "even");
      setMsg(`${names} · Broke even`, "");
    } else {
      announce(triple ? "TRIPLE " + COLORS[results[0]].name.toUpperCase() : "NO LUCK", `−${fmt(-net)} coins`, "lose");
      setMsg(`${names} · ${returned ? "Lost " + fmt(-net) : "No match — better luck next roll"}`, "lose"); Sound.lose(); Sound.groan();
    }

    animateBalance(state.balance);
    state.rolling = false;
    render(); save();
    clearFxTimer = setTimeout(clearFx, 3200);

    if (state.balance === 0) setTimeout(() => $("#broke").showModal(), 1300);
  }

  // ---------- Wiring ----------
  // Pointer: press to shake, let go anywhere to throw. Keyboard click (Enter) = tap.
  els.roll.addEventListener("pointerdown", e => { if (e.button === 0) { e.preventDefault(); startShake(); } });
  ["pointerup", "pointercancel", "blur"].forEach(ev => addEventListener(ev, endShake));
  els.roll.addEventListener("click", e => { if (e.detail === 0) { startShake(); endShake(); } });
  els.roll.addEventListener("contextmenu", e => e.preventDefault());
  els.undo.addEventListener("click", undo);
  els.clear.addEventListener("click", () => clearBets());
  els.double.addEventListener("click", doubleBets);
  els.rebet.addEventListener("click", rebet);
  els.sound.addEventListener("click", () => { state.muted = !state.muted; Sound.setMuted(state.muted); render(); save(); if (!state.muted) Sound.click(); });
  $("#historyStrip").addEventListener("click", () => $("#log").scrollIntoView({ behavior: REDUCED ? "auto" : "smooth" }));
  $("#btnClearHist").addEventListener("click", () => {
    if (state.history.length) $("#confirmClear").showModal();
  });
  $("#btnConfirmClear").addEventListener("click", () => {
    state.history = []; state.filter = null; state.stats.freq = COLORS.map(() => 0);
    render(); save(); toast("History cleared");
  });
  $("#btnHelp").addEventListener("click", () => $("#help").showModal());
  $("#btnRefill").addEventListener("click", () => {
    state.balance += START_BALANCE; state.stats.streak = 0;
    animateBalance(state.balance); render(); save(); toast("+1,000 coins. Good luck!");
  });

  addEventListener("keydown", e => {
    if (document.querySelector("dialog[open]") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k >= "1" && k <= "6") { placeBet(COLORS[+k - 1].id); }
    else if (k === " ") { e.preventDefault(); if (!e.repeat) startShake(); }
    else if (k === "enter") { if (e.target.closest?.("button")) return; e.preventDefault(); startShake(); endShake(); }
    else if (k === "backspace") { e.preventDefault(); undo(); }
    else if (k === "c") clearBets();
    else if (k === "d") doubleBets();
    else if (k === "r") rebet();
    else if (k === "m") els.sound.click();
    else if (k === "h" || k === "?") $("#help").showModal();
    else if (k === "arrowleft" || k === "arrowright") {
      const i = CHIPS.findIndex(c => c.v === state.chip) + (k === "arrowright" ? 1 : -1);
      if (CHIPS[i]) { state.chip = CHIPS[i].v; Sound.chip(); render(); save(); }
    }
  });

  // Stop Space from also "clicking" whichever button has focus.
  addEventListener("keyup", e => { if (e.key === " ") { e.preventDefault(); endShake(); } });

  // ---------- Boot ----------
  const returning = load();
  shownBalance = state.balance; els.balance.textContent = fmt(state.balance);
  render();
  if (!returning) setTimeout(() => $("#help").showModal(), 400);
  else if (state.balance === 0) $("#broke").showModal();
})();
