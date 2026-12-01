/* Color Game 3D — a perya colour-dice stall in WebGL. No betting: shake, throw, watch.
 *
 * Fairness: each die's colour is drawn with crypto randomness first. The throw is then
 * simulated with physics, and the die's faces are recoloured so the face that ends on top
 * shows the drawn colour. Motion is physical; odds are exactly 1 in 6 per die. */
(() => {
  "use strict";

  // ---------- Config ----------
  const COLORS = [
    { id: "red",    name: "Red",    hex: "#ff3b5c", sym: "♥" },
    { id: "yellow", name: "Yellow", hex: "#ffd23f", sym: "★" },
    { id: "green",  name: "Green",  hex: "#22c55e", sym: "♣" },
    { id: "blue",   name: "Blue",   hex: "#2f7bff", sym: "♦" },
    { id: "pink",   name: "Pink",   hex: "#ff6ad5", sym: "✿" },
    { id: "white",  name: "White",  hex: "#f4f1ea", sym: "●" },
  ];
  const STORE_KEY = "colorgame3d.v1";
  const CAT_FACE_SRC = window.CAT_FACE_SRC || "assets/cat-face.jpg";
  const HISTORY_MAX = 100;
  // Reduced motion only removes camera shake. The roll itself always plays: it is the game.
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Stall geometry (world units; a die is 1 unit).
  const IN_X = 6.5, IN_Z = 4.25;           // inner felt half-extents
  const RAIL_H = 1.6;                      // back rail with the colour panels
  const CHUTE_TOP = { y: 5.2, z: -10 }, CHUTE_END = { y: 1.95, z: -4.55 }, CHUTE_HW = 1.75;

  // ---------- State ----------
  const OUTFIT_DEFAULT = { hat: "party", glasses: "none", neck: "bowtie", color: "#e11d48" };
  const state = { outfit: { ...OUTFIT_DEFAULT }, muted: false, music: true, rounds: 0, history: [], filter: null, rolling: false };

  const $ = s => document.querySelector(s);
  const rand = n => {
    const buf = new Uint32Array(1), limit = Math.floor(0x100000000 / n) * n;
    do crypto.getRandomValues(buf); while (buf[0] >= limit);
    return buf[0] % n;
  };
  const randf = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, k) => a + (b - a) * k;

  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ outfit: state.outfit, muted: state.muted, music: state.music, rounds: state.rounds, history: state.history })); } catch (_) {}
  }
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
      if (!d) return false;
      state.muted = !!d.muted;
      if (typeof d.music === "boolean") state.music = d.music;
      if (d.outfit && typeof d.outfit === "object") state.outfit = { ...OUTFIT_DEFAULT, ...d.outfit };
      if (Number.isFinite(d.rounds)) state.rounds = d.rounds;
      if (Array.isArray(d.history)) state.history = d.history.filter(r => Array.isArray(r.d) && r.d.length === 3).slice(0, HISTORY_MAX);
      return true;
    } catch (_) { return false; }
  }

  // ---------- Sound (all synthesized) ----------
  const Sound = (() => {
    let ctx, master, musicBus, musicMode = null, seq = null, keepAlive = null;
    const MUSIC_VOL = 0.8;
    // iPhone/iPad: Web Audio only starts from a tap that has ended (touchend/click), and it is muted by
    // the ring/silent switch unless the page is also playing an ordinary <audio> element. So on each
    // gesture we resume the context, play a one-sample buffer, and keep a silent <audio> loop going.
    function silentWavURL() {
      const rate = 8000, n = rate / 2, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const str = (o, t) => [...t].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
      str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
      v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
      return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
    }
    function gestureUnlock() {
      if (state.muted) return;
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch (_) {}
      const c = ensure(); if (!c) return;
      if (c.state !== "running") c.resume();
      const b = c.createBufferSource(); b.buffer = c.createBuffer(1, 1, 22050); b.connect(c.destination); b.start(0);
      try {
        if (!keepAlive) { keepAlive = new Audio(silentWavURL()); keepAlive.loop = true; keepAlive.setAttribute("playsinline", ""); }
        if (keepAlive.paused) keepAlive.play().catch(() => {});
      } catch (_) {}
    }
    ["touchend", "click", "keydown", "pointerup"].forEach(ev => addEventListener(ev, gestureUnlock, { capture: true, passive: true }));
    const ensure = () => {
      if (state.muted) return null;
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        master = ctx.createGain(); master.gain.value = 0.35; master.connect(ctx.destination);
        musicBus = ctx.createGain(); musicBus.gain.value = state.music ? MUSIC_VOL : 0; musicBus.connect(master);
        ambience();
        if (musicMode) startSeq();
      }
      if (ctx.state === "suspended") ctx.resume();
      return ctx;
    };
    function ambience() {
      const len = ctx.sampleRate * 4, buf = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch); let last = 0;
        for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }
      }
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 650;
      const pk = ctx.createBiquadFilter(); pk.type = "peaking"; pk.frequency.value = 420; pk.gain.value = 8;
      const g = ctx.createGain(); g.gain.value = 0.0001;
      const lfo = ctx.createOscillator(), lfoG = ctx.createGain();
      lfo.frequency.value = 0.13; lfoG.gain.value = 0.05; lfo.connect(lfoG).connect(g.gain);
      src.connect(lp).connect(pk).connect(g).connect(master); src.start(); lfo.start();
      g.gain.setTargetAtTime(0.14, ctx.currentTime, 1.5);
    }
    const tone = (freq, dur, { type = "sine", vol = 0.5, at = 0, slide = 0, dest = null } = {}) => {
      const c = ensure(); if (!c) return;
      const t = c.currentTime + at, o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(dest || master); o.start(t); o.stop(t + dur + 0.05);
    };
    const noise = (dur, { at = 0, vol = 0.4, freq = 2500, q = 3, to = 0, attack = 0, type = "bandpass", dest = null } = {}) => {
      const c = ensure(); if (!c) return;
      const t = c.currentTime + at, len = Math.max(1, Math.floor(c.sampleRate * dur));
      const buf = c.createBuffer(1, len, c.sampleRate), data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = c.createBufferSource(); src.buffer = buf;
      const f = c.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
      if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
      const g = c.createGain();
      if (attack) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack); } else g.gain.value = vol;
      src.connect(f).connect(g).connect(dest || master); src.start(t);
    };

    // ---- Music: an original lounge loop between rolls, a dance loop while the cat spins ----
    const N = n => 440 * Math.pow(2, (n - 69) / 12); // MIDI note → Hz
    const PROG = [[48, 52, 55, 59], [45, 48, 52, 55], [41, 45, 48, 52], [43, 47, 50, 53]]; // Cmaj7, Am7, Fmaj7, G7
    const LEAD = [
      [76, 0, 79, 0, 81, 0, 79, 0, 76, 0, 72, 0, 74, 0, 76, 0],
      [72, 0, 76, 0, 81, 0, 79, 0, 76, 0, 0, 0, 72, 0, 74, 0],
      [81, 0, 84, 0, 81, 0, 79, 0, 77, 0, 81, 0, 79, 0, 0, 0],
      [79, 0, 81, 0, 79, 0, 76, 0, 74, 0, 76, 0, 79, 0, 74, 0],
    ];
    function playStep(step, at) {
      const bar = (step >> 4) % 4, s = step % 16, chord = PROG[bar], d = musicBus;
      if (musicMode === "party") {
        if (s % 4 === 0) tone(150, 0.18, { at, slide: -110, vol: 0.6, dest: d });
        if (s === 4 || s === 12) { noise(0.12, { at, freq: 1500, q: 0.7, vol: 0.32, dest: d }); noise(0.05, { at: at + 0.012, freq: 2200, q: 1, vol: 0.2, dest: d }); }
        if (s % 4 === 2) noise(0.09, { at, freq: 7500, type: "highpass", q: 0.5, vol: 0.13, dest: d });
        else if (s % 2) noise(0.03, { at, freq: 9000, type: "highpass", q: 0.5, vol: 0.05, dest: d });
        if (s % 4 === 2) tone(N(chord[0] - 12), 0.11, { at, type: "square", vol: 0.09, dest: d });
        if (s % 4 === 0) tone(N(chord[0] - 24), 0.14, { at, type: "triangle", vol: 0.28, dest: d });
        const note = LEAD[bar][s];
        if (note) { tone(N(note), 0.12, { at, type: "square", vol: 0.06, dest: d }); tone(N(note - 12), 0.14, { at, type: "triangle", vol: 0.08, dest: d }); }
        if (s % 2 === 1) tone(N(chord[(s >> 1) % 4] + 24), 0.06, { at, type: "sine", vol: 0.04, dest: d });
      } else if (musicMode === "chill") {
        if (s === 0 || s === 8) chord.forEach((n, i) => tone(N(n + 12), 1.3, { at: at + i * 0.015, type: "triangle", vol: 0.045, dest: d }));
        if (s === 0 || s === 10) tone(110, 0.2, { at, slide: -60, vol: 0.35, dest: d });
        if (s === 0 || s === 6 || s === 8) tone(N(chord[0] - 12), 0.35, { at, type: "sine", vol: 0.22, dest: d });
        if (s === 4 || s === 12) noise(0.05, { at, freq: 3000, q: 2, vol: 0.06, dest: d });
        if (s % 2 === 0) noise(0.025, { at, freq: 8000, type: "highpass", q: 0.5, vol: 0.025, dest: d });
        if (s === 14 && Math.random() < 0.6) tone(N(chord[rand(4)] + 24), 0.6, { at, type: "sine", vol: 0.05, dest: d });
      }
    }
    function startSeq() {
      clearInterval(seq?.timer);
      if (!ctx || !musicMode) return;
      const stepDur = musicMode === "party" ? 60 / 128 / 4 : 60 / 88 / 4;
      seq = { step: 0, next: ctx.currentTime + 0.05, timer: null };
      seq.timer = setInterval(() => {
        while (seq.next < ctx.currentTime + 0.15) { playStep(seq.step, Math.max(0, seq.next - ctx.currentTime)); seq.step++; seq.next += stepDur; }
      }, 30);
    }
    const crowd = (dur, { at = 0, f0 = [150, 260], slide = 1.15, from = 450, to = 750, vol = 0.05, n = 7 } = {}) => {
      const c = ensure(); if (!c) return;
      const t = c.currentTime + at, bp = c.createBiquadFilter(), g = c.createGain();
      bp.type = "bandpass"; bp.Q.value = 3;
      bp.frequency.setValueAtTime(from, t); bp.frequency.exponentialRampToValueAtTime(to, t + dur * 0.7);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      bp.connect(g).connect(master);
      for (let i = 0; i < n; i++) {
        const o = c.createOscillator(); o.type = "sawtooth";
        const f = randf(f0[0], f0[1]); o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * slide, t + dur);
        o.connect(bp); o.start(t + randf(0, 0.08)); o.stop(t + dur + 0.1);
      }
    };
    return {
      unlock: ensure,
      gestureUnlock,
      setMuted(m) {
        if (!ctx) { if (!m) ensure(); return; }
        master.gain.setTargetAtTime(m ? 0 : 0.35, ctx.currentTime, 0.05);
        if (!m && ctx.state === "suspended") ctx.resume();
      },
      click: () => tone(1200, 0.05, { type: "triangle", vol: 0.2 }),
      shakeTick: p => { noise(0.03, { freq: randf(2400, 4800), vol: 0.12 + p * 0.4 }); if (Math.random() < p) noise(0.025, { at: 0.02, freq: randf(1500, 3000), vol: 0.1 + p * 0.3 }); },
      whoosh: () => noise(0.45, { freq: 450, to: 2600, q: 1.2, vol: 0.35, attack: 0.08 }),
      slide: () => noise(0.7, { freq: 900, to: 500, q: 0.8, vol: 0.16, attack: 0.1 }),
      thud: v => { const k = clamp(v / 9, 0.08, 1); tone(randf(120, 160), 0.18, { vol: 0.6 * k, slide: -80 }); noise(0.05, { freq: 900, vol: 0.45 * k, q: 1 }); },
      clack: v => { const k = clamp(v / 8, 0.08, 1); tone(randf(1700, 2300), 0.05, { type: "triangle", vol: 0.25 * k }); noise(0.03, { freq: 3500, vol: 0.4 * k }); },
      drumroll: dur => { for (let t = 0; t < dur; t += 0.045) noise(0.06, { at: t, freq: randf(160, 230), q: 1.2, vol: 0.12 + 0.5 * (t / dur) }); },
      cymbal: () => noise(1.4, { freq: 6500, type: "highpass", q: 0.5, vol: 0.28 }),
      ooh: () => crowd(1.3, { from: 380, to: 620, slide: 1.25, vol: 0.06 }),
      cheer(big) {
        crowd(big ? 2.4 : 1.6, { f0: [220, 380], from: 800, to: 1100, slide: 1.1, vol: big ? 0.07 : 0.045, n: 10 });
        noise(big ? 2.2 : 1.4, { freq: 1600, q: 0.6, vol: big ? 0.3 : 0.18, attack: 0.15 });
        for (let i = 0, n = big ? 26 : 12; i < n; i++) noise(0.03, { at: randf(0.1, big ? 2 : 1.3), freq: randf(1200, 2600), q: 1.5, vol: randf(0.15, 0.35) });
      },
      claps: () => { for (let i = 0; i < 8; i++) noise(0.03, { at: randf(0.05, 0.9), freq: randf(1200, 2600), q: 1.5, vol: randf(0.1, 0.22) }); },
      chord: () => [523, 659, 784].forEach((f, i) => tone(f, 0.5, { type: "triangle", at: i * 0.06, vol: 0.22 })),
      fanfare: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.24, { type: "triangle", at: i * 0.09, vol: 0.4 })),
      meow(at = 0, pitch = 1, vol = 0.5) {
        const c = ensure(); if (!c) return;
        const t = c.currentTime + at, o = c.createOscillator(), f = c.createBiquadFilter(), g = c.createGain(), lfo = c.createOscillator(), lg = c.createGain();
        o.type = "sawtooth";
        o.frequency.setValueAtTime(480 * pitch, t); o.frequency.linearRampToValueAtTime(820 * pitch, t + 0.14); o.frequency.linearRampToValueAtTime(560 * pitch, t + 0.48);
        lfo.frequency.value = 7; lg.gain.value = 12 * pitch; lfo.connect(lg).connect(o.frequency);
        f.type = "bandpass"; f.Q.value = 4; f.frequency.setValueAtTime(900, t); f.frequency.linearRampToValueAtTime(1700, t + 0.16); f.frequency.linearRampToValueAtTime(800, t + 0.48);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
        o.connect(f).connect(g).connect(master); o.start(t); o.stop(t + 0.55); lfo.start(t); lfo.stop(t + 0.55);
      },
      music(mode) {
        if (mode === musicMode) return;
        musicMode = mode;
        if (!mode) { clearInterval(seq?.timer); seq = null; return; }
        startSeq();
      },
      setMusicOn(on) { if (musicBus) musicBus.gain.setTargetAtTime(on ? MUSIC_VOL : 0, ctx.currentTime, 0.1); },
      jackpot() {
        [523, 659, 784, 1047, 784, 1047, 1319, 1568].forEach((f, i) => tone(f, 0.25, { type: "square", at: i * 0.1, vol: 0.18 }));
        for (let i = 0; i < 10; i++) tone(randf(2000, 4000), 0.08, { at: 0.8 + i * 0.06, vol: 0.12 });
      },
    };
  })();

  // ---------- Bail out cleanly without WebGL ----------
  const canvas = $("#scene");
  let renderer;
  try {
    if (!window.THREE || !window.CANNON) throw new Error("3D libraries did not load");
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  } catch (err) {
    $("#fallback").hidden = false; $("#loading").classList.add("done");
    console.error(err);
    return;
  }
  const PHONE = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 820;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, PHONE ? 1.6 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x120724, 34, 95);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);

  // ---------- Procedural textures ----------
  function canvasTex(w, h, draw, { repeat = null, srgb = true } = {}) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    draw(c.getContext("2d"), w, h);
    const t = new THREE.CanvasTexture(c);
    if (srgb) t.encoding = THREE.sRGBEncoding;
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
    return t;
  }
  const glowTex = canvasTex(128, 128, (g, w) => {
    const r = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    r.addColorStop(0, "rgba(255,255,255,1)"); r.addColorStop(0.25, "rgba(255,255,255,.55)"); r.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = r; g.fillRect(0, 0, w, w);
  }, { srgb: false });
  const woodTex = canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = "#8a4b1d"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 140; i++) {
      g.strokeStyle = `rgba(${randf(40, 90) | 0},${randf(15, 35) | 0},5,${randf(0.08, 0.3)})`; g.lineWidth = randf(1, 4);
      const y = randf(0, h); g.beginPath(); g.moveTo(0, y);
      for (let x = 0; x <= w; x += 32) g.lineTo(x, y + Math.sin(x / randf(40, 90) + i) * randf(2, 8));
      g.stroke();
    }
    for (let x = 0; x < w; x += 128) { g.fillStyle = "rgba(0,0,0,.35)"; g.fillRect(x, 0, 3, h); }
  }, { repeat: [1, 1] });
  const feltTex = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = "#0e6a43"; g.fillRect(0, 0, w, h);
    const img = g.getImageData(0, 0, w, h);
    for (let i = 0; i < img.data.length; i += 4) { const n = randf(-14, 14); img.data[i] += n * 0.4; img.data[i + 1] += n; img.data[i + 2] += n * 0.6; }
    g.putImageData(img, 0, 0);
  }, { repeat: [5, 3.5] });
  const stripeTex = canvasTex(256, 64, (g, w, h) => {
    for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? "#f6e7c8" : "#d62845"; g.fillRect(i * 32, 0, 32, h); }
    g.fillStyle = "rgba(0,0,0,.12)"; for (let i = 0; i < 8; i++) g.fillRect(i * 32 + 28, 0, 4, h);
  }, { repeat: [10, 1] });
  const curtainTex = canvasTex(512, 256, (g, w, h) => {
    for (let x = 0; x < w; x++) { const s = 0.55 + 0.45 * Math.sin(x / 9); g.fillStyle = `rgb(${110 * s + 30 | 0},${12 * s + 6 | 0},${36 * s + 14 | 0})`; g.fillRect(x, 0, 1, h); }
    const v = g.createLinearGradient(0, 0, 0, h); v.addColorStop(0, "rgba(0,0,0,.5)"); v.addColorStop(0.5, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,.6)");
    g.fillStyle = v; g.fillRect(0, 0, w, h);
  }, { repeat: [3, 1] });
  const groundTex = canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = "#2a1a14"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 4000; i++) { g.fillStyle = `rgba(${randf(20, 90) | 0},${randf(15, 50) | 0},${randf(10, 35) | 0},${randf(0.2, 0.6)})`; g.fillRect(randf(0, w), randf(0, h), randf(1, 3), randf(1, 3)); }
  }, { repeat: [14, 14] });

  // Dice faces use deeper, saturated versions of each colour so they read clearly under the lights.
  const DIE_HEX = { red: "#c8102e", yellow: "#f2b705", green: "#0b8a3e", blue: "#1446c8", pink: "#d4168f", white: "#f2f0ea" };
  const faceTex = COLORS.map(c => canvasTex(256, 256, (g, w) => {
    g.fillStyle = DIE_HEX[c.id]; g.fillRect(0, 0, w, w);
    const r = g.createRadialGradient(w * 0.35, w * 0.3, 10, w / 2, w / 2, w * 0.75);
    r.addColorStop(0, "rgba(255,255,255,.12)"); r.addColorStop(1, "rgba(0,0,0,.18)");
    g.fillStyle = r; g.fillRect(0, 0, w, w);
  }));
  // No tone mapping on the dice, so the filmic curve doesn't fade their colours.
  const faceMats = faceTex.map(t => new THREE.MeshStandardMaterial({ map: t, roughness: 0.5, metalness: 0, toneMapped: false }));

  // ---------- Sky and far fairground ----------
  {
    const sky = new THREE.Mesh(new THREE.SphereGeometry(120, 32, 16), new THREE.MeshBasicMaterial({
      side: THREE.BackSide, fog: false, depthWrite: false,
      map: canvasTex(64, 512, (g, w, h) => {
        const v = g.createLinearGradient(0, 0, 0, h);
        v.addColorStop(0, "#05020c"); v.addColorStop(0.38, "#1d0b3a"); v.addColorStop(0.5, "#3a1450"); v.addColorStop(0.56, "#140822"); v.addColorStop(1, "#05020c");
        g.fillStyle = v; g.fillRect(0, 0, w, h);
        for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(255,255,255,${randf(0.2, 0.9)})`; g.fillRect(randf(0, w), randf(0, h * 0.42), 1, 1); }
      }),
    }));
    scene.add(sky);
  }
  const glowSprite = (color, scale, opacity = 1) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.scale.setScalar(scale); return s;
  };
  const twinklers = [];
  for (let i = 0; i < 140; i++) {
    const s = glowSprite(new THREE.Color().setHSL(Math.random(), 0.8, 0.65), randf(0.6, 1.6), 0.8);
    const a = randf(-Math.PI * 0.85, -Math.PI * 0.15), d = randf(40, 85);
    s.position.set(Math.cos(a) * d, randf(-1, 7), Math.sin(a) * d);
    s.userData.phase = randf(0, 6); twinklers.push(s); scene.add(s);
  }
  // Ferris wheel on the horizon.
  const wheel = new THREE.Group();
  {
    wheel.position.set(-30, 10, -48);
    const rimMat = new THREE.MeshBasicMaterial({ color: 0x5a2a7a });
    wheel.add(new THREE.Mesh(new THREE.TorusGeometry(12, 0.15, 6, 64), rimMat));
    wheel.add(new THREE.Mesh(new THREE.TorusGeometry(11.4, 0.08, 6, 64), rimMat));
    const pts = [];
    for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2; pts.push(new THREE.Vector3(0, 0, 0), new THREE.Vector3(Math.cos(a) * 12, Math.sin(a) * 12, 0)); }
    wheel.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x6b3590 })));
    for (let i = 0; i < 32; i++) {
      const a = i / 32 * Math.PI * 2, s = glowSprite(new THREE.Color().setHSL(i / 32, 0.9, 0.65), 1.6);
      s.position.set(Math.cos(a) * 12, Math.sin(a) * 12, 0); wheel.add(s);
    }
    scene.add(wheel);
    const legs = [[-6, -1], [6, -1]].map(([x]) => {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-30, 10, -48), new THREE.Vector3(-30 + x, -3, -48)]);
      return new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x4a2266 }));
    });
    legs.forEach(l => scene.add(l));
  }

  // ---------- Stall ----------
  const std = (o) => new THREE.MeshStandardMaterial(Object.assign({ roughness: 0.8, metalness: 0 }, o));
  const woodMat = std({ map: woodTex, roughness: 0.65 });
  const darkWoodMat = std({ map: woodTex, color: 0x7a5a48, roughness: 0.7 });
  const box = (w, h, d, mat, x, y, z, { cast = true, recv = true } = {}) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = recv; scene.add(m); return m;
  };

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(220, 220), std({ map: groundTex, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -2.85; ground.receiveShadow = true; scene.add(ground);

  // Table: striped skirt, wooden frame, felt.
  const skirtMat = std({ map: stripeTex.clone(), roughness: 0.9 });
  skirtMat.map.repeat.set(12, 1); skirtMat.map.needsUpdate = true;
  box(14.4, 2.6, 9.6, skirtMat, 0, -1.55, 0);
  box(14.6, 0.3, 9.8, woodMat, 0, -0.15, 0);
  const felt = new THREE.Mesh(new THREE.PlaneGeometry(IN_X * 2, IN_Z * 2), std({ map: feltTex, roughness: 0.95 }));
  felt.rotation.x = -Math.PI / 2; felt.position.y = 0.002; felt.receiveShadow = true; scene.add(felt);
  box(0.4, 0.55, IN_Z * 2 + 0.8, woodMat, -IN_X - 0.2, 0.27, 0);
  box(0.4, 0.55, IN_Z * 2 + 0.8, woodMat, IN_X + 0.2, 0.27, 0);
  box(IN_X * 2 + 0.8, 0.55, 0.4, woodMat, 0, 0.27, IN_Z + 0.2);
  box(IN_X * 2 + 0.8, RAIL_H, 0.4, darkWoodMat, 0, RAIL_H / 2, -IN_Z - 0.2);
  box(IN_X * 2 + 1, 0.14, 0.6, woodMat, 0, RAIL_H + 0.07, -IN_Z - 0.2);

  // Colour panels on the back rail: three each side of the chute.
  const panels = COLORS.map((c, i) => {
    const cv = document.createElement("canvas"); cv.width = 256; cv.height = 192;
    const tex = new THREE.CanvasTexture(cv); tex.encoding = THREE.sRGBEncoding;
    const mat = std({ map: tex, roughness: 0.4, toneMapped: false, emissive: new THREE.Color(c.hex), emissiveMap: tex, emissiveIntensity: 0.12 });
    const x = i < 3 ? -5.45 + i * 1.35 : 2.75 + (i - 3) * 1.35;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 0.95), mat);
    mesh.position.set(x, 0.82, -IN_Z + 0.005);
    scene.add(mesh);
    const glow = glowSprite(new THREE.Color(c.hex), 3.1, 0);
    glow.position.set(x, 0.85, -IN_Z + 0.4); scene.add(glow);
    const p = { c, cv, tex, mat, glow, count: 0, level: 0 };
    drawPanel(p); return p;
  });
  function drawPanel(p) {
    const g = p.cv.getContext("2d"), w = p.cv.width, h = p.cv.height;
    g.fillStyle = "#1a0d06"; g.fillRect(0, 0, w, h);
    g.fillStyle = DIE_HEX[p.c.id]; g.beginPath(); g.roundRect ? g.roundRect(10, 10, w - 20, h - 20, 18) : g.rect(10, 10, w - 20, h - 20); g.fill();
    g.fillStyle = "rgba(255,255,255,.12)"; g.fillRect(10, 10, w - 20, (h - 20) * 0.4);
    const ink = p.c.id === "yellow" || p.c.id === "white" ? "rgba(0,0,0,.6)" : "rgba(255,255,255,.9)";
    g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = ink;
    g.font = `96px "Segoe UI Symbol", "Apple Symbols", sans-serif`; g.fillText(p.c.sym, w / 2, h * 0.42);
    g.font = `bold 30px Bungee, "Arial Black", sans-serif`; g.fillStyle = ink; g.fillText(p.c.name.toUpperCase(), w / 2, h * 0.8);
    if (p.count) {
      g.fillStyle = "#170b29"; g.beginPath(); g.arc(w - 46, 46, 34, 0, 7); g.fill();
      g.strokeStyle = "#ffcf4a"; g.lineWidth = 5; g.stroke();
      g.fillStyle = "#ffcf4a"; g.font = `bold 32px Bungee, "Arial Black", sans-serif`; g.fillText("×" + p.count, w - 46, 48);
    }
    p.tex.needsUpdate = true;
  }

  // Chute
  const chuteLen = Math.hypot(CHUTE_TOP.y - CHUTE_END.y, CHUTE_END.z - CHUTE_TOP.z);
  const chuteAngle = Math.atan2(CHUTE_TOP.y - CHUTE_END.y, CHUTE_END.z - CHUTE_TOP.z);
  const chuteMid = new THREE.Vector3(0, (CHUTE_TOP.y + CHUTE_END.y) / 2, (CHUTE_TOP.z + CHUTE_END.z) / 2);
  const chute = new THREE.Group();
  chute.position.copy(chuteMid); chute.rotation.x = chuteAngle; scene.add(chute);
  {
    const bed = new THREE.Mesh(new THREE.BoxGeometry(CHUTE_HW * 2, 0.2, chuteLen), woodMat); bed.receiveShadow = bed.castShadow = true; chute.add(bed);
    const slats = new THREE.Mesh(new THREE.BoxGeometry(CHUTE_HW * 2 - 0.2, 0.02, chuteLen - 0.2), std({ color: 0x5b2c0e, roughness: 0.6 }));
    slats.position.y = 0.11; slats.receiveShadow = true; chute.add(slats);
    [-1, 1].forEach(s => {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.6, chuteLen), skirtMat); rail.position.set(s * (CHUTE_HW + 0.08), 0.2, 0); rail.castShadow = true; chute.add(rail);
      [CHUTE_TOP, { y: (CHUTE_TOP.y + CHUTE_END.y) / 2 + 0.6, z: (CHUTE_TOP.z * 0.7 + CHUTE_END.z * 0.3) }].forEach(pt => {
        const h = pt.y + 2.85 - 0.2;
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, h, 10), darkWoodMat);
        post.position.set(s * (CHUTE_HW - 0.2), pt.y - 0.1 - h / 2, pt.z); post.castShadow = true; scene.add(post);
      });
    });
  }

  // Dice cup, sitting at the top of the chute.
  const cupPivot = new THREE.Group();
  cupPivot.position.set(0, CHUTE_TOP.y + 1.1, CHUTE_TOP.z - 0.25);
  scene.add(cupPivot);
  const cup = new THREE.Group(); cupPivot.add(cup);
  const CUP_SCALE = 1.5;
  cup.scale.setScalar(CUP_SCALE);
  // Where the dice sit inside the cup (cup-local units): two on the bottom, one on top.
  const IN_CUP = [new THREE.Vector3(-0.42, 0.47, 0.03), new THREE.Vector3(0.42, 0.47, -0.03), new THREE.Vector3(0, 1.24, 0)];
  {
    const bandTex = canvasTex(256, 128, (g, w, h) => {
      const v = g.createLinearGradient(0, 0, w, 0);
      v.addColorStop(0, "#4a1c08"); v.addColorStop(0.35, "#b85c23"); v.addColorStop(0.45, "#d98545"); v.addColorStop(0.75, "#7a3412"); v.addColorStop(1, "#4a1c08");
      g.fillStyle = v; g.fillRect(0, 0, w, h);
      g.fillStyle = "#ffcf4a"; g.fillRect(0, h * 0.18, w, h * 0.07); g.fillRect(0, h * 0.75, w, h * 0.07);
    });
    const side = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 0.85, 1.9, 40, 1, true), std({ map: bandTex, roughness: 0.45, side: THREE.DoubleSide }));
    side.position.y = 0.95; side.castShadow = true; cup.add(side);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.1, 40), std({ color: 0x3e1606 }));
    base.position.y = 0.05; cup.add(base);
    const lip = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.07, 10, 48), std({ color: 0xffcf4a, metalness: 0.6, roughness: 0.3 }));
    lip.rotation.x = Math.PI / 2; lip.position.y = 1.9; cup.add(lip);
  }

  // Back curtain and neon sign.
  {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(20, 12), std({ map: curtainTex, roughness: 1 }));
    wall.position.set(0, 3.2, -13); wall.receiveShadow = true; scene.add(wall);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 2.4), new THREE.MeshBasicMaterial({
      transparent: true, map: canvasTex(1024, 224, (g, w, h) => {
        g.textAlign = "center"; g.textBaseline = "middle";
        g.font = `160px Bungee, "Arial Black", Impact, sans-serif`;
        const letters = "COLOR GAME".split(""), cols = ["#ff3b5c", "#ffd23f", "#22c55e", "#2f7bff", "#ff6ad5", "", "#ffd23f", "#ff6ad5", "#2f7bff", "#22c55e"];
        const widths = letters.map(l => g.measureText(l).width), total = widths.reduce((a, b) => a + b, 0);
        let x = (w - total) / 2;
        letters.forEach((l, i) => {
          g.shadowColor = cols[i] || "#fff"; g.shadowBlur = 40; g.fillStyle = cols[i] || "#fff";
          g.fillText(l, x + widths[i] / 2, h / 2); g.shadowBlur = 12; g.fillStyle = "#fff8"; g.fillText(l, x + widths[i] / 2, h / 2);
          x += widths[i];
        });
      }),
    }));
    sign.position.set(0, 8.2, -12.9); scene.add(sign);
    const signGlow = glowSprite(new THREE.Color("#ff6ad5"), 14, 0.35); signGlow.position.set(0, 8.2, -12.6); scene.add(signGlow);
  }

  // Tent posts, beams, roof and string lights.
  const fadeWhenAbove = []; // roof parts that turn see-through when the camera looks down from above
  const POSTS = [[-8.6, 6.6], [8.6, 6.6], [8.6, -12.6], [-8.6, -12.6]];
  const postMat = std({ map: stripeTex.clone(), roughness: 0.6 });
  postMat.map.repeat.set(1, 14); postMat.map.rotation = Math.PI / 2; postMat.map.needsUpdate = true;
  POSTS.forEach(([x, z]) => {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 10.6, 14), postMat);
    p.position.set(x, 2.45, z); p.castShadow = true; scene.add(p);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), std({ color: 0xffcf4a, metalness: 0.7, roughness: 0.3 }));
    knob.position.set(x, 7.8, z); scene.add(knob);
  });
  {
    const roofTex = stripeTex.clone(); roofTex.repeat.set(8, 1); roofTex.needsUpdate = true;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(1, 3, 4, 1, true), std({ map: roofTex, side: THREE.DoubleSide, roughness: 0.9 }));
    fadeWhenAbove.push(roof.material);
    roof.rotation.y = Math.PI / 4;
    const roofRig = new THREE.Group(); roofRig.add(roof);
    roofRig.scale.set(8.6 * Math.SQRT2, 1, 9.6 * Math.SQRT2); roofRig.position.set(0, 9.2, -3); scene.add(roofRig);
    // Scalloped valance along the front.
    const valTex = canvasTex(512, 64, (g, w, h) => {
      for (let i = 0; i < 16; i++) { g.fillStyle = i % 2 ? "#f6e7c8" : "#d62845"; g.beginPath(); g.moveTo(i * 32, 0); g.lineTo(i * 32 + 32, 0); g.lineTo(i * 32 + 32, h * 0.55); g.arc(i * 32 + 16, h * 0.55, 16, 0, Math.PI); g.fill(); }
    });
    [[0, 6.6, 17.4, 0], [0, -12.6, 17.4, 0], [-8.6, -3, 19.4, Math.PI / 2], [8.6, -3, 19.4, -Math.PI / 2]].forEach(([x, z, len, ry]) => {
      const t = valTex.clone(); t.wrapS = THREE.RepeatWrapping; t.repeat.set(len / 3, 1); t.needsUpdate = true;
      const v = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.9), new THREE.MeshStandardMaterial({ map: t, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9 }));
      fadeWhenAbove.push(v.material);
      v.position.set(x, 7.3, z); v.rotation.y = ry; scene.add(v);
    });
  }
  const bulbs = [];
  {
    const BULB_COLS = ["#ffd9a0", "#ff6ad5", "#ffd23f", "#4fd1ff", "#ffb36b", "#ff3b5c"].map(c => new THREE.Color(c));
    const strand = (a, b, n, sag) => {
      for (let i = 0; i <= n; i++) {
        const t = i / n, p = new THREE.Vector3().lerpVectors(a, b, t); p.y -= Math.sin(t * Math.PI) * sag;
        const col = BULB_COLS[bulbs.length % BULB_COLS.length];
        const core = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), new THREE.MeshBasicMaterial({ color: col }));
        const glow = glowSprite(col, 0.55, 0.8); core.position.copy(p); glow.position.copy(p);
        scene.add(core, glow); bulbs.push({ core, glow, col });
      }
    };
    const top = POSTS.map(([x, z]) => new THREE.Vector3(x, 7.05, z));
    strand(top[0], top[1], 26, 0.9); strand(top[1], top[2], 30, 0.8); strand(top[2], top[3], 26, 0.9); strand(top[3], top[0], 30, 0.8);
    strand(top[0], top[2], 40, 1.3); strand(top[1], top[3], 40, 1.3);
  }

  // ---------- Lights ----------
  scene.add(new THREE.HemisphereLight(0x9a86ff, 0x2a1208, 0.45));
  const key = new THREE.SpotLight(0xfff1d6, 2.3, 45, 0.62, 0.5, 1);
  key.position.set(2.5, 14, 6); key.target.position.set(0, 0, -0.8);
  key.castShadow = true; key.shadow.mapSize.set(PHONE ? 1024 : 2048, PHONE ? 1024 : 2048); key.shadow.bias = -0.0004; key.shadow.camera.near = 6; key.shadow.camera.far = 30;
  scene.add(key, key.target);
  const warmL = new THREE.PointLight(0xffa860, 0.9, 22); warmL.position.set(-7, 6.4, 3); scene.add(warmL);
  const warmR = new THREE.PointLight(0xff7ac8, 0.7, 22); warmR.position.set(7, 6.4, 3); scene.add(warmR);
  const backL = new THREE.PointLight(0xff4fb0, 0.5, 14); backL.position.set(0, 6, -11); scene.add(backL);
  const winLight = new THREE.PointLight(0xffffff, 0, 10); winLight.position.set(0, 2.5, 0); scene.add(winLight);

  // ---------- Dice ----------
  function roundedBox(size, r, seg) {
    const g = new THREE.BoxGeometry(size, size, size, seg, seg, seg);
    const pos = g.attributes.position, nor = g.attributes.normal, inner = size / 2 - r;
    const v = new THREE.Vector3(), c = new THREE.Vector3(), d = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      c.set(clamp(v.x, -inner, inner), clamp(v.y, -inner, inner), clamp(v.z, -inner, inner));
      d.subVectors(v, c).normalize();
      v.copy(c).addScaledVector(d, r);
      pos.setXYZ(i, v.x, v.y, v.z); nor.setXYZ(i, d.x, d.y, d.z);
    }
    return g;
  }
  const dieGeo = roundedBox(1, 0.14, 6);
  // BoxGeometry material groups: +x, -x, +y, -y, +z, -z
  const FACE_N = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(a => new THREE.Vector3(...a));
  const dice = [0, 1, 2].map(i => {
    const map = [0, 1, 2, 3, 4, 5];
    const mesh = new THREE.Mesh(dieGeo, map.map(c => faceMats[c]));
    mesh.castShadow = true; mesh.receiveShadow = true; scene.add(mesh);
    mesh.position.set(-1.6 + i * 1.6, 0.5, 0.9 + (i === 1 ? 0.5 : 0));
    mesh.quaternion.setFromEuler(new THREE.Euler(0, randf(-0.5, 0.5), 0));
    return { mesh, map };
  });

  // ---------- The meme cat: a chunky tabby with the real face, that spins ----------
  // It stands on a small striped podium raised on a pole, behind the back rail to the right of the chute.
  const catScene = new THREE.Group();
  const CAT_SPOT = { x: 4.0, y: 2.15, z: -7.4, scale: 1.45 };
  catScene.position.set(CAT_SPOT.x, CAT_SPOT.y, CAT_SPOT.z); catScene.scale.setScalar(CAT_SPOT.scale); catScene.rotation.y = -0.25;
  scene.add(catScene);
  {
    const poleH = CAT_SPOT.y + 2.85 - 0.3 * CAT_SPOT.scale;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, poleH, 12), postMat);
    pole.position.set(CAT_SPOT.x, -2.85 + poleH / 2, CAT_SPOT.z); pole.castShadow = true; scene.add(pole);
    const spot = new THREE.PointLight(0xffd9a0, 0.5, 5); spot.position.set(CAT_SPOT.x + 0.6, CAT_SPOT.y + 2.2, CAT_SPOT.z + 1.4); scene.add(spot);
    // A little round stage for the cat to spin on.
    const podTex = stripeTex.clone(); podTex.repeat.set(6, 1); podTex.needsUpdate = true;
    const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.7, 0.3, 48), std({ map: podTex, roughness: 0.7 }));
    pod.position.y = -0.17; pod.receiveShadow = true; catScene.add(pod);
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.67, 0.67, 0.04, 48), std({ color: 0x8a4b1d, map: woodTex, roughness: 0.6 }));
    top.position.y = -0.01; top.receiveShadow = true; catScene.add(top);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.67, 0.03, 8, 64), std({ color: 0xffcf4a, metalness: 0.7, roughness: 0.3 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.01; catScene.add(ring);
  }
  const Cat = (() => {
    const S = 1;
    const BASE = new THREE.Vector3(0, 0, 0);
    const furTex = canvasTex(256, 256, (g, w, h) => {
      g.fillStyle = "#6f675c"; g.fillRect(0, 0, w, h);
      const img = g.getImageData(0, 0, w, h);
      for (let i = 0; i < img.data.length; i += 4) { const n = randf(-14, 14); img.data[i] += n; img.data[i + 1] += n * 0.95; img.data[i + 2] += n * 0.85; }
      g.putImageData(img, 0, 0);
      g.strokeStyle = "rgba(42,37,32,.5)"; g.lineCap = "round";
      for (let r = 0; r < 15; r++) {
        const y = (r + 0.5) * h / 15; g.lineWidth = randf(2, 5); g.beginPath(); g.moveTo(0, y);
        for (let x = 0; x <= w; x += 16) g.lineTo(x, y + Math.sin(x / 20 + r * 1.7) * 6);
        g.stroke();
      }
      for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(${randf(140, 190) | 0},${randf(130, 175) | 0},${randf(110, 150) | 0},.25)`; g.fillRect(randf(0, w), randf(0, h), 1, randf(3, 7)); }
    });
    const fur = std({ map: furTex, roughness: 0.95 });
    const bibMat = std({ color: 0xa79d90, roughness: 0.95 });
    const toeMat = std({ color: 0xf2efe9, roughness: 0.9 });
    const earIn = std({ color: 0xb59a8c, roughness: 0.9 });
    const mesh = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.castShadow = true; return m; };
    const sph = (r, mat, sx = 1, sy = 1, sz = 1) => { const m = mesh(new THREE.SphereGeometry(r, 32, 24), mat); m.scale.set(sx, sy, sz); return m; };

    const root = new THREE.Group(); root.position.copy(BASE); root.scale.setScalar(S); catScene.add(root);
    const spinner = new THREE.Group(); root.add(spinner);
    const rig = new THREE.Group(); rig.position.y = 0.27; spinner.add(rig);

    // Barrel body, light chest, four short legs with white toes.
    const body = sph(0.38, fur, 1, 0.92, 1.12); body.position.set(0, 0.16, -0.08); rig.add(body);
    const bib = sph(0.24, bibMat, 1, 1.0, 0.5); bib.position.set(0, 0.06, 0.31); rig.add(bib);
    const legs = [[-0.22, 0.26], [0.22, 0.26], [-0.22, -0.42], [0.22, -0.42]].map(([x, z]) => {
      const g = new THREE.Group(); g.position.set(x * 0.9, 0, z * 0.8); rig.add(g);
      const leg = mesh(new THREE.CylinderGeometry(0.1, 0.11, 0.26, 14), fur); leg.position.y = -0.12; g.add(leg);
      const toe = sph(0.11, toeMat, 1, 0.6, 1.15); toe.position.set(0, -0.25, 0.03); g.add(toe);
      return g;
    });

    // Head: fur sphere with the photo face wrapped onto the front.
    const head = new THREE.Group(); head.position.set(0, 0.5, 0.3); head.scale.setScalar(1.3); rig.add(head);
    const HR = 0.37, HS = [1.1, 1.0, 0.95];
    const skull = sph(HR, fur, ...HS); head.add(skull);
    const faceTex = new THREE.Texture(); faceTex.encoding = THREE.sRGBEncoding;
    {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas"); c.width = c.height = 384; const g = c.getContext("2d");
        g.drawImage(img, 0, 0, 384, 384);
        // Feather the edges into the fur.
        g.globalCompositeOperation = "destination-in";
        g.save(); g.translate(190, 212); g.scale(1, 1.03);
        const m = g.createRadialGradient(0, 0, 120, 0, 0, 172);
        m.addColorStop(0, "rgba(0,0,0,1)"); m.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = m; g.fillRect(-200, -220, 400, 440); g.restore();
        faceTex.image = c; faceTex.needsUpdate = true;
      };
      img.src = CAT_FACE_SRC;
    }
    {
      const geo = new THREE.SphereGeometry(HR * 1.012, 48, 36, Math.PI / 2 - 1.3, 2.6, 0.2, 2.5);
      const pos = geo.attributes.position, uv = geo.attributes.uv;
      for (let i = 0; i < pos.count; i++) uv.setXY(i, 0.495 + pos.getX(i) / HR * 0.456, 0.466 + pos.getY(i) / HR * 0.47);
      uv.needsUpdate = true;
      const face = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: faceTex, transparent: true, roughness: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      face.scale.set(...HS); face.renderOrder = 2; head.add(face);
    }
    [-1, 1].forEach(s => {
      const g = new THREE.Group(); g.position.set(s * 0.24, 0.27, -0.02); g.rotation.z = -s * 0.3; head.add(g);
      const ear = mesh(new THREE.ConeGeometry(0.13, 0.3, 4), fur); ear.position.y = 0.12; ear.rotation.y = Math.PI / 4; ear.scale.z = 0.55; g.add(ear);
      const inner = mesh(new THREE.ConeGeometry(0.08, 0.2, 4), earIn); inner.position.set(0, 0.1, 0.035); inner.rotation.y = Math.PI / 4; inner.scale.z = 0.4; g.add(inner);
    });
    // Tail
    const tail = [];
    {
      let parent = new THREE.Group(); parent.position.set(0, 0.2, -0.62); parent.rotation.x = -0.7; rig.add(parent);
      for (let k = 0; k < 9; k++) {
        const seg = new THREE.Group(); seg.position.y = k ? 0.1 : 0; parent.add(seg);
        const m = mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.11, 10), fur); m.position.y = 0.05; seg.add(m);
        tail.push(seg); parent = seg;
      }
    }

    let angle = 0, vel = 0, hop = 0;
    const look = new THREE.Vector3();
    let wiggleUntil = 0;
    function update(dt, now, mode, faceYaw = 0) {
      const t = now / 1000;
      // Face the viewer; while idle, glance around now and then.
      const yawTo = mode === "idle" ? faceYaw * 0.6 + Math.sin(t * 0.4) * 0.35 : mode === "closet" ? faceYaw + Math.sin(t * 0.8) * 0.12 : faceYaw;
      const want = { spin: 16, triple: 26, double: 20, wave: 7 }[mode] || 0;
      if (want) {
        vel = lerp(vel, want, 1 - Math.exp(-dt * 3));
        angle += vel * dt;
      } else {
        vel *= Math.exp(-dt * 5);
        angle += vel * dt;
        if (vel < 3) {
          const face = yawTo + Math.PI * 2 * Math.round((angle - yawTo) / (Math.PI * 2));
          angle = lerp(angle, face, 1 - Math.exp(-dt * 6));
        }
      }
      spinner.rotation.y = angle;
      // Spinning wobble and bob; trembles in suspense; hops when celebrating.
      const spinning = clamp(vel / 16, 0, 1);
      const jump = mode === "triple" || mode === "double" ? Math.abs(Math.sin(t * 7)) * (mode === "triple" ? 0.45 : 0.3)
        : now < wiggleUntil ? Math.abs(Math.sin((wiggleUntil - now) / 1000 * 9)) * 0.18 : 0;
      hop = lerp(hop, jump, 1 - Math.exp(-dt * 12));
      root.position.set(
        BASE.x + (mode === "suspense" ? randf(-0.01, 0.01) : 0),
        BASE.y + (hop + Math.abs(Math.sin(t * 9)) * 0.03 * spinning) * S,
        BASE.z);
      rig.rotation.z = Math.sin(t * 11) * 0.05 * spinning;
      const crouch = mode === "suspense" ? 0.86 : 1;
      rig.scale.y = lerp(rig.scale.y, crouch * (1 + Math.sin(t * 2.2) * 0.015), 1 - Math.exp(-dt * 10));
      head.rotation.x = mode === "suspense" ? 0.12 : 0;
      head.rotation.z = mode === "closet" ? Math.sin(t * 1.6) * 0.08 : 0;
      legs.forEach(l => (l.rotation.x = 0));
      const tailAmp = mode === "suspense" ? 0.05 : 0.25 + spinning * 0.5, tailSpd = mode === "suspense" ? 30 : 2 + spinning * 8;
      tail.forEach((seg, i) => { seg.rotation.z = Math.sin(t * tailSpd - i * 0.6) * tailAmp; seg.rotation.x = i ? -0.1 - spinning * 0.05 : 0; });
    }
    // ---- Wardrobe: hats, glasses and neckwear, all built from simple shapes ----
    const wear = { hat: {}, glasses: {}, neck: {} };
    const tinted = []; // materials that take the chosen accessory colour
    // toneMapped off so accessory colours stay as rich as the swatches.
    const tint = (o, glow = false) => { const m = std(Object.assign({ roughness: 0.55, toneMapped: false }, o)); m.userData.glow = glow; tinted.push(m); return m; };
    const gold = std({ color: 0xffc83d, metalness: 0.85, roughness: 0.25 });
    const blackGloss = std({ color: 0x0c0c10, roughness: 0.15, metalness: 0.3 });
    const whiteM = std({ color: 0xffffff, roughness: 0.6 });
    const add = (slot, id, build) => { const g = new THREE.Group(); build(g); g.visible = false; head.add(g); wear[slot][id] = g; };
    const m = (geo, mat, x = 0, y = 0, z = 0) => { const o = mesh(geo, mat); o.position.set(x, y, z); return o; };
    let partyTex = null;
    const partyMat = std({ roughness: 0.6, toneMapped: false });
    add("hat", "party", g => {
      g.position.set(0.07, 0.4, 0.0); g.rotation.z = -0.28;
      g.add(m(new THREE.ConeGeometry(0.15, 0.38, 28), partyMat, 0, 0.17, 0));
      g.add(m(new THREE.SphereGeometry(0.055, 14, 10), whiteM, 0, 0.37, 0));
    });
    add("hat", "crown", g => {
      g.position.set(0, 0.36, 0.02);
      g.add(m(new THREE.CylinderGeometry(0.18, 0.17, 0.09, 28, 1, true), Object.assign(gold.clone(), { side: THREE.DoubleSide })));
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * Math.PI * 2;
        g.add(m(new THREE.ConeGeometry(0.035, 0.1, 8), gold, Math.sin(a) * 0.17, 0.09, Math.cos(a) * 0.17));
        g.add(m(new THREE.SphereGeometry(0.022, 10, 8), tint({ metalness: 0.3, roughness: 0.2 }), Math.sin(a) * 0.182, 0.0, Math.cos(a) * 0.182));
      }
    });
    add("hat", "tophat", g => {
      g.position.set(0.02, 0.35, 0); g.rotation.z = -0.12;
      g.add(m(new THREE.CylinderGeometry(0.27, 0.27, 0.025, 32), blackGloss));
      g.add(m(new THREE.CylinderGeometry(0.15, 0.155, 0.28, 32), blackGloss, 0, 0.15, 0));
      g.add(m(new THREE.CylinderGeometry(0.158, 0.158, 0.055, 32), tint({}), 0, 0.04, 0));
    });
    add("hat", "cowboy", g => {
      g.position.set(0, 0.34, 0); g.rotation.x = -0.12;
      const brown = std({ color: 0x5e3a1a, roughness: 0.85 });
      const brim = m(new THREE.CylinderGeometry(0.36, 0.36, 0.02, 36), brown); brim.scale.z = 0.85; g.add(brim);
      g.add(m(new THREE.CylinderGeometry(0.15, 0.18, 0.18, 32), brown, 0, 0.09, 0));
      g.add(m(new THREE.SphereGeometry(0.15, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), brown, 0, 0.17, 0));
      g.add(m(new THREE.CylinderGeometry(0.182, 0.182, 0.04, 32), tint({}), 0, 0.03, 0));
    });
    add("hat", "beanie", g => {
      g.position.set(0, 0.17, -0.02);
      const ribTex = canvasTex(64, 64, (c, w, h) => { c.fillStyle = "#fff"; c.fillRect(0, 0, w, h); c.fillStyle = "rgba(0,0,0,.18)"; for (let x = 0; x < w; x += 8) c.fillRect(x, 0, 3, h); }, { repeat: [6, 1] });
      const dome = m(new THREE.SphereGeometry(0.34, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), tint({ map: ribTex, roughness: 0.95 }));
      dome.scale.set(1.12, 0.82, 1.02); g.add(dome);
      const cuff = m(new THREE.TorusGeometry(0.36, 0.04, 10, 40), tint({ roughness: 0.95 }), 0, 0.02, 0); cuff.rotation.x = Math.PI / 2; cuff.scale.set(1.1, 1, 1); g.add(cuff);
      g.add(m(new THREE.SphereGeometry(0.075, 14, 10), whiteM, 0, 0.3, 0));
    });
    add("glasses", "shades", g => {
      g.position.set(0, 0.05, 0.37);
      [-1, 1].forEach(s => {
        const lens = m(new THREE.CylinderGeometry(0.1, 0.1, 0.02, 28), blackGloss, s * 0.16, 0, 0); lens.rotation.x = Math.PI / 2; lens.scale.set(1.15, 1, 0.85); g.add(lens);
        const rim = m(new THREE.TorusGeometry(0.105, 0.012, 8, 28), tint({ metalness: 0.4, roughness: 0.3 }), s * 0.16, 0, 0.005); rim.scale.set(1.15, 0.85, 1); g.add(rim);
        const arm = m(new THREE.BoxGeometry(0.015, 0.015, 0.3), blackGloss, s * 0.29, 0.02, -0.15); g.add(arm);
      });
      g.add(m(new THREE.BoxGeometry(0.08, 0.015, 0.015), blackGloss, 0, 0.02, 0));
    });
    add("glasses", "hearts", g => {
      g.position.set(0, 0.06, 0.37);
      const sh = new THREE.Shape();
      sh.moveTo(0, -0.09); sh.bezierCurveTo(-0.02, -0.06, -0.12, -0.02, -0.11, 0.04); sh.bezierCurveTo(-0.1, 0.1, -0.03, 0.1, 0, 0.05);
      sh.bezierCurveTo(0.03, 0.1, 0.1, 0.1, 0.11, 0.04); sh.bezierCurveTo(0.12, -0.02, 0.02, -0.06, 0, -0.09);
      const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.02, bevelEnabled: false });
      [-1, 1].forEach(s => { g.add(m(geo, tint({ roughness: 0.2, metalness: 0.1, emissiveIntensity: 0.25 }, true), s * 0.16, 0, 0)); g.add(m(new THREE.BoxGeometry(0.015, 0.015, 0.3), blackGloss, s * 0.28, 0.02, -0.15)); });
      g.add(m(new THREE.BoxGeometry(0.08, 0.015, 0.015), blackGloss, 0, 0.03, 0.01));
    });
    add("neck", "bowtie", g => {
      g.position.set(0, -0.35, 0.21); g.rotation.x = -0.35;
      const mat = tint({ roughness: 0.5 });
      [-1, 1].forEach(s => { const c = m(new THREE.ConeGeometry(0.075, 0.15, 4), mat, s * 0.075, 0, 0); c.rotation.z = s * Math.PI / 2; c.scale.z = 0.5; g.add(c); });
      g.add(m(new THREE.SphereGeometry(0.035, 12, 10), mat));
    });
    add("neck", "bandana", g => {
      g.position.set(0, -0.3, 0.24); g.rotation.x = -0.5;
      const tri = new THREE.Shape(); tri.moveTo(-0.24, 0.05); tri.lineTo(0.24, 0.05); tri.lineTo(0, -0.2); tri.lineTo(-0.24, 0.05);
      const dotTex = canvasTex(128, 128, (c, w) => { c.fillStyle = "#fff"; c.fillRect(0, 0, w, w); c.fillStyle = "rgba(0,0,0,.25)"; for (let y = 8; y < w; y += 22) for (let x = (y / 22 % 2) * 11 + 6; x < w; x += 22) { c.beginPath(); c.arc(x, y, 4, 0, 7); c.fill(); } });
      const tm = tint({ map: dotTex, roughness: 0.9, side: THREE.DoubleSide });
      const cloth = m(new THREE.ShapeGeometry(tri), tm); g.add(cloth);
      const knotL = m(new THREE.SphereGeometry(0.045, 10, 8), tm, -0.22, 0.05, -0.08); g.add(knotL);
    });
    add("neck", "chain", g => {
      g.position.set(0, -0.31, 0.04);
      const ring = m(new THREE.TorusGeometry(0.26, 0.016, 8, 48), gold); ring.rotation.x = Math.PI / 2 - 0.35; ring.scale.set(1.05, 1, 1); g.add(ring);
      const medal = m(new THREE.CylinderGeometry(0.06, 0.06, 0.015, 24), gold, 0, -0.08, 0.25); medal.rotation.x = Math.PI / 2 - 0.3; g.add(medal);
      g.add(m(new THREE.SphereGeometry(0.025, 10, 8), tint({ metalness: 0.3, roughness: 0.2 }), 0, -0.08, 0.262));
    });

    function setOutfit(o) {
      for (const slot of ["hat", "glasses", "neck"]) for (const id in wear[slot]) wear[slot][id].visible = id === o[slot];
      const col = new THREE.Color(o.color).multiplyScalar(0.78); // a touch deeper under the stall lights
      tinted.forEach(mt => { mt.color.copy(col); if (mt.userData.glow) mt.emissive.copy(col); });
      // Party hat: chosen colour with white swirls.
      if (partyTex) partyTex.dispose();
      partyTex = canvasTex(128, 128, (c, w) => {
        c.fillStyle = o.color; c.fillRect(0, 0, w, w);
        c.strokeStyle = "rgba(255,255,255,.85)"; c.lineWidth = 10;
        for (let i = -w; i < w * 2; i += 34) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i + w, w); c.stroke(); }
        c.fillStyle = "rgba(255,230,120,.9)"; for (let i = 0; i < 14; i++) c.fillRect(randf(0, w), randf(0, w), 5, 5);
      });
      partyMat.map = partyTex; partyMat.needsUpdate = true;
    }
    function wiggle() { wiggleUntil = performance.now() + 700; }
    return { update, root, setOutfit, wiggle };
  })();
  let catMode = "idle", catUntil = 0, closetOpen = false;
  const camLocal = new THREE.Vector3();

  // ---------- Physics ----------
  const world = new CANNON.World();
  world.gravity.set(0, -30, 0);
  world.broadphase = new CANNON.NaiveBroadphase();
  world.solver.iterations = 14;
  world.allowSleep = true;
  const mDie = new CANNON.Material("die"), mFloor = new CANNON.Material("floor"), mWall = new CANNON.Material("wall"), mChute = new CANNON.Material("chute");
  world.addContactMaterial(new CANNON.ContactMaterial(mDie, mFloor, { friction: 0.35, restitution: 0.38 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mDie, mWall, { friction: 0.1, restitution: 0.5 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mDie, mDie, { friction: 0.2, restitution: 0.4 }));
  world.addContactMaterial(new CANNON.ContactMaterial(mDie, mChute, { friction: 0.02, restitution: 0.15 }));
  {
    const floor = new CANNON.Body({ mass: 0, material: mFloor });
    floor.addShape(new CANNON.Plane()); floor.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -Math.PI / 2);
    world.addBody(floor);
    const wall = (hx, hy, hz, x, y, z) => { const b = new CANNON.Body({ mass: 0, material: mWall }); b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz))); b.position.set(x, y, z); world.addBody(b); };
    wall(0.5, 6, IN_Z + 1, -IN_X - 0.5, 6, 0);
    wall(0.5, 6, IN_Z + 1, IN_X + 0.5, 6, 0);
    wall(IN_X + 1, 6, 0.5, 0, 6, IN_Z + 0.5);
    wall(IN_X + 1, RAIL_H / 2, 0.5, 0, RAIL_H / 2, -IN_Z - 0.5);
    const ch = new CANNON.Body({ mass: 0, material: mChute });
    ch.addShape(new CANNON.Box(new CANNON.Vec3(CHUTE_HW, 0.1, chuteLen / 2)));
    ch.addShape(new CANNON.Box(new CANNON.Vec3(0.08, 1.6, chuteLen / 2)), new CANNON.Vec3(-CHUTE_HW - 0.08, 1.4, 0));
    ch.addShape(new CANNON.Box(new CANNON.Vec3(0.08, 1.6, chuteLen / 2)), new CANNON.Vec3(CHUTE_HW + 0.08, 1.4, 0));
    ch.position.set(chuteMid.x, chuteMid.y, chuteMid.z);
    ch.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), chuteAngle);
    world.addBody(ch);
  }
  let rec = null; // the recording being written by the simulation
  const bodies = [0, 1, 2].map(i => {
    const b = new CANNON.Body({ mass: 1, material: mDie, linearDamping: 0.08, angularDamping: 0.08 });
    b.addShape(new CANNON.Box(new CANNON.Vec3(0.5, 0.5, 0.5)));
    b.sleepSpeedLimit = 0.15; b.sleepTimeLimit = 0.3;
    b.addEventListener("collide", e => {
      if (!rec) return;
      const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (v < 1.2) return;
      const last = rec.lastHit[i];
      if (rec.frame - last < 4) return;
      rec.lastHit[i] = rec.frame;
      rec.hits.push({ f: rec.frame, i, v, die: bodies.includes(e.body) });
    });
    world.addBody(b); return b;
  });

  const tmpQ = new THREE.Quaternion(), tmpV = new THREE.Vector3();
  function upFace(q) {
    let best = 0, bestY = -2;
    FACE_N.forEach((n, i) => { const y = tmpV.copy(n).applyQuaternion(q).y; if (y > bestY) { bestY = y; best = i; } });
    return { face: best, flat: bestY };
  }

  // Run the whole throw ahead of time and record it at 60 fps.
  // starts: where each die leaves the cup ({p, q, v}), so playback continues the pour seamlessly.
  function simulate(power, starts) {
    let fallback = null;
    for (let attempt = 0; attempt < 16; attempt++) {
      bodies.forEach((b, i) => {
        const st = starts[i];
        b.position.set(st.p.x, st.p.y, st.p.z);
        b.quaternion.set(st.q.x, st.q.y, st.q.z, st.q.w);
        b.velocity.set(st.v.x + randf(-0.5, 0.5), st.v.y + randf(-0.4, 0.4), st.v.z + randf(-0.4, 0.6));
        const s = 5 + power * 10;
        b.angularVelocity.set(randf(-s, s), randf(-s, s), randf(-s, s));
        b.force.set(0, 0, 0); b.torque.set(0, 0, 0);
        b.wakeUp();
      });
      rec = { frames: [], hits: [], frame: 0, lastHit: [-9, -9, -9] };
      const dt = 1 / 120;
      let ok = true;
      for (let step = 0; step < 120 * 9; step++) {
        world.step(dt);
        bodies.forEach(b => { if (b.position.y > 1.3 && b.sleepState !== CANNON.Body.AWAKE) b.wakeUp(); });
        if (step % 2 === 0) {
          const f = new Float32Array(21);
          bodies.forEach((b, i) => { f.set([b.position.x, b.position.y, b.position.z, b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w], i * 7); });
          rec.frames.push(f); rec.frame++;
        }
        if (bodies.some(b => b.position.y < -1 || Math.abs(b.position.x) > IN_X + 1 || b.position.z > IN_Z + 1)) { ok = false; break; }
        if (step > 120 && bodies.every(b => b.sleepState === CANNON.Body.SLEEPING)) break;
        if (step === 120 * 5 && bodies.some(b => b.position.y > 1.3)) { ok = false; break; } // stuck on the chute
      }
      const r = rec; rec = null;
      if (!ok) continue;
      const last = r.frames[r.frames.length - 1];
      const ups = bodies.map((_, i) => upFace(tmpQ.set(last[i * 7 + 3], last[i * 7 + 4], last[i * 7 + 5], last[i * 7 + 6])));
      const resting = bodies.every((b, i) => b.sleepState === CANNON.Body.SLEEPING && Math.abs(last[i * 7 + 1] - 0.5) < 0.08);
      const onFelt = r.frames.length > 0 && bodies.every((_, i) => Math.abs(last[i * 7]) < IN_X - 0.3 && Math.abs(last[i * 7 + 2]) < IN_Z - 0.3);
      if (!onFelt) continue;
      // Remember a usable throw in case no perfectly flat one turns up.
      const finishRec = () => {
      // Settle frame per die: the last frame it was still visibly moving.
      r.settle = bodies.map((_, i) => {
        for (let f = r.frames.length - 1; f > 0; f--) {
          const a = r.frames[f], b = r.frames[f - 1];
          if (Math.hypot(a[i * 7] - b[i * 7], a[i * 7 + 1] - b[i * 7 + 1], a[i * 7 + 2] - b[i * 7 + 2]) > 0.004) return f;
        }
        return 0;
      });
        r.up = ups.map(u => u.face);
        return r;
      };
      if (!resting || ups.some(u => u.flat < 0.985)) { if (!fallback) fallback = finishRec(); continue; }
      return finishRec();
    }
    if (fallback) return fallback;
    // Last resort: place the dice flat in a row so a roll always completes.
    const f = new Float32Array(21);
    [0, 1, 2].forEach(i => f.set([-1.6 + i * 1.6, 0.5, 0.5, 0, 0, 0, 1], i * 7));
    return { frames: [f], hits: [], settle: [0, 0, 0], up: [2, 2, 2] };
  }

  // ---------- Particles: dust puffs and confetti ----------
  const dustPool = Array.from({ length: 40 }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xd9f5e2, transparent: true, opacity: 0, depthWrite: false }));
    s.visible = false; scene.add(s); return { s, v: new THREE.Vector3(), life: 0 };
  });
  function dust(pos, strength) {
    const n = Math.round(3 + strength * 5);
    for (let k = 0; k < n; k++) {
      const p = dustPool.find(d => d.life <= 0); if (!p) return;
      p.life = 1; p.s.visible = true; p.s.position.set(pos.x + randf(-0.3, 0.3), 0.15, pos.z + randf(-0.3, 0.3));
      const a = randf(0, Math.PI * 2); p.v.set(Math.cos(a) * randf(0.6, 1.8), randf(0.2, 0.8), Math.sin(a) * randf(0.6, 1.8));
      p.s.scale.setScalar(0.3);
    }
  }
  const CONF_N = 420;
  const confetti = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.16, 0.1), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), CONF_N);
  confetti.frustumCulled = false; scene.add(confetti);
  const confData = Array.from({ length: CONF_N }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), life: 0 }));
  const dummy = new THREE.Object3D(), confCol = new THREE.Color();
  confData.forEach((c, i) => { dummy.scale.setScalar(0); dummy.updateMatrix(); confetti.setMatrixAt(i, dummy.matrix); confetti.setColorAt(i, confCol.set(COLORS[i % 6].hex)); });
  function burst(center, n) {
    let spawned = 0;
    for (const c of confData) {
      if (spawned >= n) break;
      if (c.life > 0) continue;
      c.life = randf(2.5, 4); c.p.set(center.x + randf(-0.5, 0.5), center.y, center.z + randf(-0.5, 0.5));
      const a = randf(0, Math.PI * 2), s = randf(2, 6);
      c.v.set(Math.cos(a) * s, randf(7, 13), Math.sin(a) * s);
      c.r.set(randf(0, 6), randf(0, 6), randf(0, 6)); c.w.set(randf(-8, 8), randf(-8, 8), randf(-8, 8));
      spawned++;
    }
  }

  // ---------- Camera rig ----------
  const cam = { theta: 0, phi: 1.08, radius: 16, target: new THREE.Vector3(0, 1, -0.6) };
  const want = { theta: 0, phi: 1.08, radius: 16, target: new THREE.Vector3(0, 1, -0.6) };
  const user = { theta: 0, phi: 0, zoom: 1 };
  let baseRadius = 16, portrait = false, shakeAmp = 0, camMode = "idle", resultUntil = 0;

  function fitCamera() {
    const w = innerWidth, h = innerHeight, aspect = w / h;
    renderer.setSize(w, h, false);
    camera.aspect = aspect;
    camera.fov = aspect < 0.8 ? 62 : aspect < 1.2 ? 52 : 44;
    camera.updateProjectionMatrix();
    const halfH = THREE.MathUtils.degToRad(camera.fov / 2), halfW = Math.atan(Math.tan(halfH) * aspect);
    portrait = aspect < 0.8;
    baseRadius = clamp((portrait ? 7.3 : 8.2) / Math.tan(halfW), 14, 34);
  }
  addEventListener("resize", fitCamera); fitCamera();

  // Drag to orbit, wheel or pinch to zoom.
  {
    const pts = new Map(); let pinch0 = 0, zoom0 = 1;
    canvas.addEventListener("pointerdown", e => { canvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); canvas.classList.add("dragging"); if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = Math.hypot(a.x - b.x, a.y - b.y); zoom0 = user.zoom; } });
    canvas.addEventListener("pointermove", e => {
      const p = pts.get(e.pointerId); if (!p) return;
      if (pts.size === 1) {
        user.theta = clamp(user.theta - (e.clientX - p.x) * 0.005, -1.2, 1.2);
        user.phi = clamp(user.phi - (e.clientY - p.y) * 0.004, -0.6, 0.35);
      }
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 2) { const [a, b] = [...pts.values()]; user.zoom = clamp(zoom0 * pinch0 / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), 0.55, 1.4); }
    });
    const up = e => { pts.delete(e.pointerId); if (!pts.size) canvas.classList.remove("dragging"); };
    canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", e => { e.preventDefault(); user.zoom = clamp(user.zoom * (1 + e.deltaY * 0.001), 0.55, 1.4); }, { passive: false });
  }

  const tmpCat = new THREE.Vector3(), tmpRight = new THREE.Vector3();
  function updateCamera(dt, now) {
    const dicePos = dice.map(d => d.mesh.position);
    const centroid = new THREE.Vector3(); dicePos.forEach(p => centroid.add(p)); centroid.multiplyScalar(1 / 3);
    if (camMode === "result" && now > resultUntil) camMode = "idle";
    if (closetOpen && !state.rolling) camMode = "closet";
    else if (camMode === "closet") camMode = "idle";
    switch (camMode) {
      case "shake":
        // Look down into the cup so the rattling dice are visible.
        want.target.set(0, 7.3, -9.6); want.radius = Math.max(8, baseRadius * 0.52); want.phi = 0.78; want.theta = 0.3; break;
      case "roll":
        want.target.set(centroid.x * 0.6, Math.max(0.6, centroid.y * 0.5), centroid.z * 0.6 - 0.5); want.radius = baseRadius * 0.8; want.phi = 1.0; want.theta = 0.12; break;
      case "suspense": {
        const p = dice[play?.suspenseDie ?? 0].mesh.position;
        want.target.set(p.x, 0.6, p.z); want.radius = Math.max(6.5, baseRadius * 0.42); want.phi = 0.92; want.theta += dt * 0.25; break;
      }
      case "closet": {
        // Close-up on the cat, shifted so the dressing-room panel doesn't cover it.
        const c = catScene.localToWorld(tmpCat.set(0, 0.85, 0));
        want.theta = catScene.rotation.y; want.phi = 1.2; want.radius = portrait ? 9 : 6.2;
        want.target.copy(c);
        if (portrait) want.target.y -= 2.3;
        else { want.target.addScaledVector(tmpRight.set(Math.cos(want.theta), 0, -Math.sin(want.theta)), -1.25); want.target.y -= 0.45; }
        break;
      }
      case "result":
        want.target.set(centroid.x, 0.4, centroid.z); want.radius = Math.max(8, baseRadius * (portrait ? 0.62 : 0.52)); want.phi = portrait ? 0.5 : 0.62; want.theta = 0; break;
      default:
        want.target.set(0, portrait ? 0.4 : 1, portrait ? -0.2 : -0.6); want.radius = baseRadius; want.phi = portrait ? 0.82 : 1.08; want.theta = Math.sin(now / 9000) * 0.12;
    }
    const free = camMode === "idle" || camMode === "result" || camMode === "closet";
    const k = 1 - Math.exp(-dt * (camMode === "suspense" ? 2 : camMode === "shake" ? 4 : 2.6));
    cam.theta = lerp(cam.theta, want.theta + (free ? user.theta : 0), k);
    cam.phi = lerp(cam.phi, clamp(want.phi + (free ? user.phi : 0), 0.35, 1.42), k);
    cam.radius = lerp(cam.radius, want.radius * (free ? user.zoom : 1), k);
    cam.target.lerp(want.target, k);
    const sp = Math.sin(cam.phi);
    camera.position.set(cam.target.x + cam.radius * sp * Math.sin(cam.theta), cam.target.y + cam.radius * Math.cos(cam.phi), cam.target.z + cam.radius * sp * Math.cos(cam.theta));
    if (REDUCED) shakeAmp = 0;
    if (shakeAmp > 0.001) { camera.position.x += randf(-1, 1) * shakeAmp; camera.position.y += randf(-1, 1) * shakeAmp; shakeAmp *= Math.exp(-dt * 9); }
    camera.lookAt(cam.target);
  }

  // ---------- HUD ----------
  const els = {
    roll: $("#btnRoll"), label: $("#rollLabel"), power: $("#power"), announce: $("#announce"),
    lastChips: $("#lastChips"), lastLabel: $("#lastLabel"), sound: $("#btnSound"), hint: $("#hint"),
    drawer: $("#drawer"), btnHistory: $("#btnHistory"), summary: $("#logSummary"), list: $("#logList"), meta: $("#logMeta"),
  };
  let announceTimer;
  function announce(big, small, cls = "", ms = 2600) {
    clearTimeout(announceTimer);
    const a = els.announce;
    a.querySelector("b").textContent = big; a.querySelector("small").textContent = small;
    a.className = "announce"; void a.offsetWidth; a.classList.add("show"); if (cls) a.classList.add(cls);
    if (ms) announceTimer = setTimeout(() => { a.classList.remove("show"); a.classList.add("hide"); }, ms);
  }
  const chipHTML = i => `<span class="chip3" style="--hc:${COLORS[i].hex}" title="${COLORS[i].name}">${COLORS[i].sym}</span>`;
  function describe(d) {
    const counts = COLORS.map((_, i) => d.filter(x => x === i).length), top = Math.max(...counts), c = counts.indexOf(top);
    return top === 3 ? `Triple ${COLORS[c].name}` : top === 2 ? `Double ${COLORS[c].name}` : "All different";
  }
  function renderLast() {
    const r = state.history[0];
    els.lastChips.innerHTML = r ? r.d.map(chipHTML).join("") : "";
    els.lastLabel.textContent = r ? `Roll #${r.n} · ${describe(r.d)}` : "Hold ROLL to shake the cup";
    els.sound.textContent = state.muted ? "🔇" : "🔊";
  }

  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  COLORS.forEach((c, i) => {
    const b = document.createElement("button");
    b.className = "log-color"; b.style.setProperty("--hc", c.hex); b.setAttribute("aria-pressed", "false");
    b.innerHTML = `<span class="lc-sym">${c.sym}</span><span class="lc-top"><span class="lc-name">${c.name}</span><strong class="lc-count">0</strong></span><small class="lc-since"></small>`;
    b.addEventListener("click", () => { state.filter = state.filter === i ? null : i; Sound.click(); renderLog(); });
    els.summary.appendChild(b);
  });
  function renderLog() {
    const h = state.history;
    els.summary.querySelectorAll(".log-color").forEach((b, i) => {
      const wins = h.filter(r => r.d.includes(i)).length, since = h.findIndex(r => r.d.includes(i));
      b.querySelector(".lc-count").textContent = wins;
      b.querySelector(".lc-since").textContent = !h.length ? "–" : since === 0 ? "last roll" : since < 0 ? `not in ${h.length}` : `${since} ago`;
      b.classList.toggle("cold", h.length >= 8 && (since < 0 || since >= 8));
      b.setAttribute("aria-pressed", String(state.filter === i));
      b.title = `${COLORS[i].name} came up in ${wins} of ${h.length} rolls. Click to filter.`;
    });
    els.summary.classList.toggle("filtering", state.filter !== null);
    const rows = state.filter === null ? h : h.filter(r => r.d.includes(state.filter));
    els.meta.textContent = !h.length ? "No rolls yet." : state.filter === null
      ? `Last ${h.length} roll${h.length > 1 ? "s" : ""}, newest first. Tap a colour to filter.`
      : `${COLORS[state.filter].name} came up in ${rows.length} of the last ${h.length} rolls.`;
    if (!h.length) { els.list.innerHTML = `<li class="log-empty">Roll the dice and every result lands here.</li>`; return; }
    els.list.innerHTML = rows.map(r => {
      const label = describe(r.d), tag = label.startsWith("Triple") ? `<span class="tag triple">Triple</span>` : label.startsWith("Double") ? `<span class="tag double">Double</span>` : "<span></span>";
      const dice = r.d.map(i => `<span class="lg-die${i === state.filter ? " match" : ""}" style="--hc:${COLORS[i].hex}" title="${COLORS[i].name}">${COLORS[i].sym}</span>`).join("");
      return `<li class="log-row"><span class="lg-n">#${r.n}</span><span class="lg-dice">${dice}</span>${tag}<time class="lg-t">${r.t ? timeFmt.format(r.t) : ""}</time></li>`;
    }).join("");
  }
  function setDrawer(open) {
    if (open) setCloset(false);
    els.drawer.classList.toggle("open", open);
    els.drawer.setAttribute("aria-hidden", String(!open));
    els.btnHistory.setAttribute("aria-expanded", String(open));
    if (open) renderLog();
  }

  // Glowing ring under each die after it lands, in the colour it shows.
  const rings = [0, 1, 2].map(() => {
    const r = new THREE.Mesh(new THREE.RingGeometry(0.66, 0.86, 48), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }));
    r.rotation.x = -Math.PI / 2; r.visible = false; scene.add(r); return r;
  });

  // ---------- Cat dressing room ----------
  const CLOSET = {
    hat: [["none", "🚫", "None"], ["party", "🎉", "Party"], ["crown", "👑", "Crown"], ["tophat", "🎩", "Top hat"], ["cowboy", "🤠", "Cowboy"], ["beanie", "🧶", "Beanie"]],
    glasses: [["none", "🚫", "None"], ["shades", "🕶️", "Shades"], ["hearts", "💖", "Hearts"]],
    neck: [["none", "🚫", "None"], ["bowtie", "🎀", "Bow tie"], ["bandana", "🧣", "Bandana"], ["chain", "⛓️", "Gold chain"]],
  };
  const SWATCHES = [["#e11d48", "Red"], ["#f59e0b", "Gold"], ["#16a34a", "Green"], ["#2563eb", "Blue"], ["#db2777", "Pink"], ["#7c3aed", "Purple"], ["#111827", "Black"], ["#f8fafc", "White"]];
  const closetEl = $("#closet"), btnCloset = $("#btnCloset");
  function renderCloset() {
    [["hat", "#optHat"], ["glasses", "#optGlasses"], ["neck", "#optNeck"]].forEach(([slot, sel]) =>
      $(sel).querySelectorAll(".opt").forEach(b => b.setAttribute("aria-checked", String(b.dataset.id === state.outfit[slot]))));
    $("#optColor").querySelectorAll(".sw").forEach(b => b.setAttribute("aria-checked", String(b.dataset.c === state.outfit.color)));
  }
  function wearOutfit(change) {
    Object.assign(state.outfit, change);
    Cat.setOutfit(state.outfit); Cat.wiggle(); renderCloset(); save();
    Sound.unlock(); Sound.meow(0, randf(1.05, 1.35), 0.3);
  }
  [["hat", "#optHat"], ["glasses", "#optGlasses"], ["neck", "#optNeck"]].forEach(([slot, sel]) => {
    CLOSET[slot].forEach(([id, emoji, label]) => {
      const b = document.createElement("button");
      b.className = "opt"; b.dataset.id = id; b.setAttribute("role", "radio");
      b.innerHTML = `<b aria-hidden="true">${emoji}</b>${label}`;
      b.addEventListener("click", () => wearOutfit({ [slot]: id }));
      $(sel).appendChild(b);
    });
  });
  SWATCHES.forEach(([c, name]) => {
    const b = document.createElement("button");
    b.className = "sw"; b.dataset.c = c; b.style.setProperty("--c", c); b.setAttribute("role", "radio"); b.setAttribute("aria-label", name); b.title = name;
    b.addEventListener("click", () => wearOutfit({ color: c }));
    $("#optColor").appendChild(b);
  });
  $("#btnSurprise").addEventListener("click", () => {
    const pick = a => a[rand(a.length)];
    wearOutfit({ hat: pick(CLOSET.hat.slice(1))[0], glasses: pick(CLOSET.glasses)[0], neck: pick(CLOSET.neck)[0], color: pick(SWATCHES)[0] });
  });
  function setCloset(open) {
    if (open && state.rolling) return;
    closetOpen = open;
    if (open) { els.drawer.classList.remove("open"); els.drawer.setAttribute("aria-hidden", "true"); els.btnHistory.setAttribute("aria-expanded", "false"); user.theta = user.phi = 0; user.zoom = 1; renderCloset(); }
    closetEl.classList.toggle("open", open);
    closetEl.setAttribute("aria-hidden", String(!open));
    btnCloset.setAttribute("aria-expanded", String(open));
  }
  btnCloset.addEventListener("click", () => setCloset(!closetOpen));
  $("#btnCloseCloset").addEventListener("click", () => setCloset(false));

  // ---------- Roll flow: shake → throw → playback → result ----------
  let shake = null, pour = null, play = null, cupTip = 0, cupTipWant = 0;

  function resetPanels() {
    panels.forEach(p => { if (p.count) { p.count = 0; drawPanel(p); } });
    winLight.intensity = 0;
  }

  const tmpM = new THREE.Vector3(), cupQ = new THREE.Quaternion();
  // Put each die in the cup: its slot, plus jiggle while shaking and a slide toward the mouth while pouring.
  function placeInCup(d, i, jig, slide) {
    tmpM.copy(IN_CUP[i]);
    tmpM.x += d.jx * jig; tmpM.z += d.jz * jig; tmpM.y += Math.abs(d.jy) * jig + slide;
    cup.localToWorld(tmpM);
    cup.getWorldQuaternion(cupQ);
    return { p: tmpM.clone(), q: cupQ.clone().multiply(d.cupQ) };
  }

  function startShake() {
    if (state.rolling) return;
    Sound.unlock();
    state.rolling = true;
    resetPanels();
    rings.forEach(r => (r.visible = false));
    if (closetOpen) setCloset(false);
    els.announce.classList.remove("show");
    shake = { t0: performance.now(), power: 0, released: false, last: 0, gather: 0 };
    camMode = "shake"; user.theta = user.phi = 0; user.zoom = 1;
    // Scoop the dice off the felt into the cup.
    dice.forEach(d => {
      d.mesh.visible = true;
      d.from = d.mesh.position.clone(); d.fromQ = d.mesh.quaternion.clone();
      d.cupQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(randf(-0.15, 0.15), randf(0, 6.3), randf(-0.15, 0.15)));
      d.jx = d.jy = d.jz = 0;
    });
    Sound.whoosh();
    Sound.music("party");
    els.label.textContent = "RELEASE!"; els.roll.classList.add("charging"); els.roll.classList.remove("ready");
    els.lastLabel.textContent = "Shaking… let go to throw";
  }
  function endShake() { if (shake) shake.released = true; }
  function updateShake(now) {
    if (!shake) return;
    const held = (now - shake.t0) / 1000;
    shake.power = Math.min(1, held / 1.5);
    const a = 0.35 + shake.power * 0.65;
    cup.position.set(Math.sin(now / 27) * 0.12 * a, Math.abs(Math.sin(now / 45)) * 0.25 * a, Math.cos(now / 21) * 0.1 * a);
    cup.rotation.set(Math.sin(now / 31) * 0.22 * a, 0, Math.cos(now / 37) * 0.22 * a);
    cup.updateMatrixWorld(true);
    shake.gather = Math.min(1, held / 0.45);
    const g = 1 - Math.pow(1 - shake.gather, 3);
    dice.forEach((d, i) => {
      // Dice rattle around inside: small hops and spins, harder the longer you shake.
      if (Math.random() < 0.35) { d.jx = randf(-0.12, 0.12); d.jy = randf(0, 0.35) * a; d.jz = randf(-0.12, 0.12); }
      d.cupQ.multiply(tmpQ.setFromEuler(new THREE.Euler(randf(-0.08, 0.08) * a, randf(-0.3, 0.3) * a, randf(-0.08, 0.08) * a)));
      const t = placeInCup(d, i, g, 0);
      if (g < 1) {
        d.mesh.position.lerpVectors(d.from, t.p, g); d.mesh.position.y += Math.sin(g * Math.PI) * 2.5;
        d.mesh.quaternion.copy(d.fromQ).slerp(t.q, g);
      } else { d.mesh.position.copy(t.p); d.mesh.quaternion.copy(t.q); }
    });
    els.power.style.transform = `scaleX(${shake.power})`;
    if (now - shake.last > 95 - shake.power * 55) { Sound.shakeTick(shake.power); shake.last = now; }
    if ((shake.released && held >= 0.7) || held >= 3) {
      const p = shake.power; shake = null;
      cup.position.set(0, 0, 0); cup.rotation.set(0, 0, 0);
      els.roll.classList.remove("charging"); els.label.textContent = "ROLL"; els.power.style.transform = "scaleX(0)";
      els.roll.disabled = true;
      pour = { power: p, results: [rand(6), rand(6), rand(6)] };
      cupTipWant = 1;
      Sound.whoosh(); navigator.vibrate?.(15);
      els.lastLabel.textContent = "Pouring…";
    }
  }

  // The cup tips forward; the dice ride along and slide to the mouth, then fall out onto the chute.
  const HANDOVER_TIP = 0.62;
  function updatePour() {
    if (!pour) return;
    cupPivot.updateMatrixWorld(true);
    const slide = cupTip * 0.5;
    dice.forEach((d, i) => { const t = placeInCup(d, i, 0, slide); d.mesh.position.copy(t.p); d.mesh.quaternion.copy(t.q); });
    if (cupTip < HANDOVER_TIP) return;
    // Hand over to physics from exactly where the dice are, moving the way the cup flings them.
    const fling = new THREE.Vector3(0, 1, 0).applyQuaternion(cupQ).multiplyScalar(2 + pour.power * 3);
    const starts = dice.map(d => ({ p: d.mesh.position.clone(), q: d.mesh.quaternion.clone(), v: new THREE.Vector3(fling.x, Math.min(fling.y, 0) - 1, fling.z + 1 + pour.power * 2) }));
    const { power, results } = pour; pour = null;
    throwDice(power, results, starts);
  }

  function throwDice(power, results, starts) {
    const r = simulate(power, starts);
    // Recolour each die so the face that lands on top shows its drawn colour.
    dice.forEach((d, i) => {
      const up = r.up[i], j = d.map.indexOf(results[i]);
      [d.map[up], d.map[j]] = [d.map[j], d.map[up]];
      d.mesh.material = d.map.map(c => faceMats[c]);
    });
    setTimeout(() => Sound.slide(), 120);
    els.lastLabel.textContent = "Rolling…";
    camMode = "roll";
    play = { r, results, t: 0, hit: 0, speed: 1, delay: 0, suspense: false, suspenseDie: -1, started: false };
  }

  function applyFrame(f) {
    const fr = play.r.frames, i0 = Math.min(fr.length - 1, Math.floor(f)), i1 = Math.min(fr.length - 1, i0 + 1), k = f - i0;
    const a = fr[i0], b = fr[i1];
    dice.forEach((d, i) => {
      const o = i * 7;
      d.mesh.position.set(lerp(a[o], b[o], k), lerp(a[o + 1], b[o + 1], k), lerp(a[o + 2], b[o + 2], k));
      d.mesh.quaternion.set(a[o + 3], a[o + 4], a[o + 5], a[o + 6]);
      tmpQ.set(b[o + 3], b[o + 4], b[o + 5], b[o + 6]);
      d.mesh.quaternion.slerp(tmpQ, k);
    });
  }

  function updatePlay(dt) {
    if (!play) return;
    if (play.delay > 0) { play.delay -= dt; if (play.delay > 0) return; }
    if (!play.started) { play.started = true; dice.forEach(d => (d.mesh.visible = true)); }
    const r = play.r, end = r.frames.length - 1;

    // Suspense: two settled dice share a colour while the third is still moving.
    if (!play.suspense) {
      const settled = [0, 1, 2].filter(i => r.settle[i] <= play.t);
      if (settled.length === 2 && play.results[settled[0]] === play.results[settled[1]]) {
        const odd = [0, 1, 2].find(i => !settled.includes(i));
        if (r.settle[odd] - play.t > 25) {
          play.suspense = true; play.suspenseDie = odd; camMode = "suspense";
          const c = COLORS[play.results[settled[0]]];
          announce(`TWO ${c.name.toUpperCase()}S…`, "and the last one?", "suspense", 0);
          Sound.music(null); Sound.ooh(); Sound.drumroll(Math.max(0.6, (r.settle[odd] - play.t) / 60 / 0.32));
        }
      }
    }
    const targetSpeed = play.suspense && play.t < r.settle[play.suspenseDie] ? 0.32 : 1;
    play.speed = lerp(play.speed, targetSpeed, 1 - Math.exp(-dt * 6));
    const prev = play.t;
    play.t = Math.min(end, play.t + dt * 60 * play.speed);
    applyFrame(play.t);

    while (play.hit < r.hits.length && r.hits[play.hit].f <= play.t) {
      const h = r.hits[play.hit++];
      if (h.f < prev - 2) continue;
      if (h.die) Sound.clack(h.v); else Sound.thud(h.v);
      const p = dice[h.i].mesh.position;
      if (p.y < 1.2 && h.v > 3) { dust(p, clamp(h.v / 12, 0, 1)); shakeAmp = Math.max(shakeAmp, clamp(h.v / 120, 0, 0.12)); }
    }
    if (play.t >= end) finish();
  }

  function finish() {
    const results = play.results, wasSuspense = play.suspense;
    play = null; cupTipWant = 0;
    const counts = COLORS.map((_, i) => results.filter(r => r === i).length);
    const top = Math.max(...counts), main = counts.indexOf(top);

    state.rounds++;
    state.history.unshift({ n: state.rounds, d: results, t: Date.now() });
    state.history = state.history.slice(0, HISTORY_MAX);
    save();

    panels.forEach((p, i) => { p.count = counts[i]; drawPanel(p); });
    dice.forEach((d, i) => { const r = rings[i]; r.position.set(d.mesh.position.x, 0.02, d.mesh.position.z); r.material.color.set(DIE_HEX[COLORS[results[i]].id]); r.visible = true; });
    const centroid = new THREE.Vector3(); dice.forEach(d => centroid.add(d.mesh.position)); centroid.multiplyScalar(1 / 3);
    winLight.color.set(COLORS[main].hex); winLight.position.set(centroid.x, 2.2, centroid.z); winLight.intensity = top > 1 ? 2.2 : 1.2;
    camMode = "result"; resultUntil = performance.now() + 4200;
    Sound.cymbal();

    const names = results.map(i => COLORS[i].name);
    if (top === 3) {
      announce(`TRIPLE ${COLORS[main].name.toUpperCase()}!`, "all three dice match", "triple", 3600);
      Sound.jackpot(); Sound.cheer(true); burst(new THREE.Vector3(centroid.x, 1, centroid.z), 360); shakeAmp = 0.25;
      celebrate = 3.2; navigator.vibrate?.([60, 40, 60, 40, 120]);
    } else if (top === 2) {
      const other = counts.findIndex(k => k === 1);
      announce(`DOUBLE ${COLORS[main].name.toUpperCase()}!`, `plus ${COLORS[other].name}`, "", 2800);
      Sound.fanfare(); Sound.cheer(false); burst(new THREE.Vector3(centroid.x, 1, centroid.z), 140);
      celebrate = 2;
    } else {
      announce(names.join(" · ").toUpperCase(), "three different colours", "", 2400);
      Sound.chord(); Sound.claps();
    }
    if (wasSuspense && top === 2) Sound.ooh();

    Sound.music("party");
    setTimeout(() => { if (!state.rolling) Sound.music("chill"); }, top > 1 ? 3400 : 1800);
    catMode = top === 3 ? "triple" : top === 2 ? "double" : "wave";
    catUntil = performance.now() + (top === 3 ? 3400 : top === 2 ? 2400 : 1600);
    if (top === 3) { Sound.meow(0.3, 1); Sound.meow(0.9, 1.25); } else if (top === 2) Sound.meow(0.35, 1.1); else Sound.meow(0.4, 1.3, 0.3);
    state.rolling = false;
    els.roll.disabled = false; els.roll.classList.add("ready");
    renderLast(); if (els.drawer.classList.contains("open")) renderLog();
  }

  // ---------- Animation loop ----------
  let last = performance.now(), celebrate = 0, chase = 0;
  function tick(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;

    updateShake(now);
    updatePlay(dt);

    // Cup tips forward to pour, then rights itself.
    cupTip = cupTipWant ? Math.min(1, cupTip + dt * 1.9) : Math.max(0, cupTip - dt * 1.2);
    cupPivot.rotation.x = Math.sin(cupTip * Math.PI / 2) * 1.9;
    updatePour();

    // Marquee chase; faster while rolling, rainbow after a double or triple.
    chase += dt * (state.rolling ? 14 : 3);
    celebrate = Math.max(0, celebrate - dt);
    bulbs.forEach((b, i) => {
      const on = (Math.floor(chase) + i) % 3 !== 0;
      if (celebrate > 0) { b.glow.material.color.setHSL((i / 24 + now / 900) % 1, 0.9, 0.62); b.glow.material.opacity = on ? 1 : 0.3; }
      else { b.glow.material.color.copy(b.col); b.glow.material.opacity = on ? 0.8 : 0.2; }
      b.core.material.color.copy(b.glow.material.color);
    });
    twinklers.forEach(s => { s.material.opacity = 0.45 + 0.4 * Math.sin(now / 600 + s.userData.phase); });
    wheel.rotation.z -= dt * 0.06;

    // Panels glow when their colour came up.
    panels.forEach(p => {
      p.level = lerp(p.level, p.count ? 1 : 0, 1 - Math.exp(-dt * 5));
      const pulse = p.count ? 0.85 + 0.15 * Math.sin(now / 160) : 1;
      p.mat.emissiveIntensity = 0.12 + p.level * 0.9 * pulse;
      p.glow.material.opacity = p.level * 0.75 * pulse;
    });
    winLight.intensity *= Math.exp(-dt * 0.25);
    rings.forEach((r, i) => { if (r.visible) { r.material.opacity = 0.55 + 0.35 * Math.sin(now / 220 + i); r.scale.setScalar(1 + 0.04 * Math.sin(now / 220 + i)); } });

    dustPool.forEach(d => {
      if (d.life <= 0) return;
      d.life -= dt * 1.6; d.s.position.addScaledVector(d.v, dt); d.v.multiplyScalar(Math.exp(-dt * 3));
      d.s.scale.setScalar(0.3 + (1 - d.life) * 0.9); d.s.material.opacity = Math.max(0, d.life) * 0.35;
      if (d.life <= 0) d.s.visible = false;
    });
    let anyConf = false;
    confData.forEach((c, i) => {
      if (c.life <= 0) return;
      anyConf = true; c.life -= dt;
      c.v.y -= 14 * dt; c.v.multiplyScalar(Math.exp(-dt * 1.6));
      c.p.addScaledVector(c.v, dt);
      if (c.p.y < 0.03) { c.p.y = 0.03; c.v.set(0, 0, 0); c.w.multiplyScalar(0.9); }
      c.r.x += c.w.x * dt; c.r.y += c.w.y * dt; c.r.z += c.w.z * dt;
      dummy.position.copy(c.p); dummy.rotation.copy(c.r); dummy.scale.setScalar(c.life > 0 ? Math.min(1, c.life) : 0);
      dummy.updateMatrix(); confetti.setMatrixAt(i, dummy.matrix);
    });
    if (anyConf) confetti.instanceMatrix.needsUpdate = true;

    const catState = shake || pour || (play && !play.suspense) ? "spin" : play ? "suspense" : now < catUntil ? catMode : "idle";
    camLocal.copy(camera.position); catScene.worldToLocal(camLocal);
    Cat.update(dt, now, closetOpen && catState === "idle" ? "closet" : catState, Math.atan2(camLocal.x, camLocal.z));
    updateCamera(dt, now);
    const above = camera.position.y - 7.2, roofOp = clamp(1 - above / 1.2, 0.05, 1);
    fadeWhenAbove.forEach(m => { m.opacity = roofOp; m.transparent = true; m.depthWrite = roofOp > 0.95; });
    bulbs.forEach(b => {
      const near = clamp((b.glow.position.distanceTo(camera.position) - 1.5) / 3, 0, 1);
      b.glow.material.opacity *= near; b.core.visible = near > 0.05;
    });
    renderer.render(scene, camera);
    requestAnimationFrame(tick);
  }

  // ---------- Wiring ----------
  els.roll.addEventListener("pointerdown", e => { if (e.button === 0) { e.preventDefault(); startShake(); } });
  ["pointerup", "pointercancel", "blur"].forEach(ev => addEventListener(ev, endShake));
  els.roll.addEventListener("click", e => { if (e.detail === 0) { startShake(); endShake(); } });
  els.roll.addEventListener("contextmenu", e => e.preventDefault());
  els.sound.addEventListener("click", () => { state.muted = !state.muted; Sound.setMuted(state.muted); renderLast(); save(); if (!state.muted) Sound.click(); });
  $("#btnHelp").addEventListener("click", () => $("#help").showModal());
  const btnMusic = $("#btnMusic");
  const syncMusicBtn = () => { btnMusic.setAttribute("aria-pressed", String(state.music)); btnMusic.title = state.music ? "Music on (N)" : "Music off (N)"; };
  btnMusic.addEventListener("click", () => { state.music = !state.music; Sound.unlock(); Sound.setMusicOn(state.music); syncMusicBtn(); save(); });
  // Start the lounge music with the first tap (browsers block audio before that).
  const firstTap = () => { Sound.gestureUnlock(); if (!state.rolling) Sound.music("chill"); };
  ["touchend", "click", "keydown"].forEach(ev => addEventListener(ev, firstTap, { once: true, passive: true }));
  els.btnHistory.addEventListener("click", () => setDrawer(!els.drawer.classList.contains("open")));
  $("#btnCloseDrawer").addEventListener("click", () => setDrawer(false));
  $("#btnClearHist").addEventListener("click", () => { if (state.history.length) $("#confirmClear").showModal(); });
  $("#btnConfirmClear").addEventListener("click", () => {
    state.history = []; state.rounds = 0; state.filter = null;
    renderLog(); renderLast(); save();
  });
  addEventListener("keydown", e => {
    if (document.querySelector("dialog[open]") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === " ") { e.preventDefault(); if (!e.repeat) startShake(); }
    else if (k === "enter") { if (e.target.closest?.("button")) return; e.preventDefault(); startShake(); endShake(); }
    else if (k === "l") setDrawer(!els.drawer.classList.contains("open"));
    else if (k === "escape") { setDrawer(false); setCloset(false); }
    else if (k === "c") btnCloset.click();
    else if (k === "m") els.sound.click();
    else if (k === "n") btnMusic.click();
    else if (k === "h" || k === "?") $("#help").showModal();
  });
  addEventListener("keyup", e => { if (e.key === " ") { e.preventDefault(); endShake(); } });

  // ---------- Boot ----------
  const returning = load();
  renderLast(); renderLog(); syncMusicBtn();
  Cat.setOutfit(state.outfit);
  els.roll.classList.add("ready");
  requestAnimationFrame(t => { last = t; tick(t); requestAnimationFrame(() => $("#loading").classList.add("done")); });
  if (!returning) setTimeout(() => $("#help").showModal(), 600);
  setTimeout(() => els.hint.style.opacity = "0", 9000);
})();
