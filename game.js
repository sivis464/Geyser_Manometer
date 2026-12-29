(() => {
  "use strict";

  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  const WIDTH = 1000;
  const HEIGHT = 600;
  const MAX_PSI = 120;
  const SAFE_MIN_PSI = 20;
  const SAFE_MAX_PSI = 88;
  const CRITICAL_PSI = 106;
  const EQUALIZE_THRESHOLD_PSI = 4.0;
  const STORAGE_KEY = "geyser_manometer_best_v1";
  const UNLOCK_KEY = "geyser_manometer_unlocked_v1";

  // External toolbar elements
  const btnModeGame = document.getElementById("btn-mode-game");
  const btnModeLab = document.getElementById("btn-mode-lab");
  const btnAudio = document.getElementById("btn-audio");
  const audioLabel = document.getElementById("audio-label");
  const btnReset = document.getElementById("btn-reset");
  const btnGuide = document.getElementById("btn-guide");
  const tutorialModal = document.getElementById("tutorial-modal");
  const btnTutorialClose = document.getElementById("btn-tutorial-close");
  const btnMenu = document.getElementById("btn-menu");
  const mainMenu = document.getElementById("main-menu");
  const menuHomeView = document.getElementById("menu-home-view");
  const menuLevelsView = document.getElementById("menu-levels-view");
  const menuCreditsView = document.getElementById("menu-credits-view");
  const btnMenuPlay = document.getElementById("btn-menu-play");
  const btnMenuLevels = document.getElementById("btn-menu-levels");
  const btnMenuInstructions = document.getElementById("btn-menu-instructions");
  const btnMenuCredits = document.getElementById("btn-menu-credits");
  const btnLevelsBack = document.getElementById("btn-levels-back");
  const btnCreditsBack = document.getElementById("btn-credits-back");
  const levelSelectButtons = document.querySelectorAll(".lvl-btn");
  const hudLevel = document.getElementById("hud-level");
  const hudLevelBar = document.getElementById("hud-level-bar");
  const hudLevelStatus = document.getElementById("hud-level-status");
  const hudModeTag = document.getElementById("hud-mode-tag");

  // Layout constants (shared between rendering and hit-testing)
  const UI = {
    heatTrack: { x: 726, y: 392, w: 18, h: 128 },
    heatHit: { x: 688, y: 374, w: 94, h: 168 },
    valve: { cx: 888, cy: 444, r: 48 },
    eruptBtn: { x: 822, y: 518, w: 132, h: 36 },
    startBtn: { x: 390, y: 356, w: 220, h: 52 },
    retryBtn: { x: 390, y: 392, w: 220, h: 50 },
    resumeBtn: { x: 390, y: 332, w: 220, h: 48 },
    dial: { cx: 821, cy: 196, r: 86 },
    uTube: {
      leftX: 452,
      rightX: 566,
      topY: 162,
      bendY: 478,
      innerR: 13,
      tubeW: 26,
      curveR: 57,
      scaleTop: 188,
      scaleBottom: 468,
    },
    chamber: { x: 76, y: 274, w: 232, h: 204 },
    nozzle: { x: 192, y: 192 },
  };

  // Clamp helper
  const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
  const lerp = (a, b, t) => a + (b - a) * t;

  // Procedural Web Audio synthesizer (no external files)
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.enabled = true;
      this.noiseBuffer = null;
      this.hissGain = null;
      this.rumbleGain = null;
      this.rumbleOsc = null;
      this.lastTick = 0;
    }

    init() {
      if (this.ctx) {
        if (this.ctx.state === "suspended") {
          this.ctx.resume().catch(() => {});
        }
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;

      try {
        this.ctx = new AudioCtx();

        // Shared white noise buffer for steam hiss & eruption
        const sampleRate = this.ctx.sampleRate;
        const length = sampleRate * 2;
        this.noiseBuffer = this.ctx.createBuffer(1, length, sampleRate);
        const data = this.noiseBuffer.getChannelData(0);
        for (let i = 0; i < length; i++) {
          data[i] = Math.random() * 2 - 1;
        }

        // Continuous steam hiss loop (modulated by valve & pressure)
        const hissSrc = this.ctx.createBufferSource();
        hissSrc.buffer = this.noiseBuffer;
        hissSrc.loop = true;

        const hissFilter = this.ctx.createBiquadFilter();
        hissFilter.type = "bandpass";
        hissFilter.frequency.value = 1850;
        hissFilter.Q.value = 0.85;

        this.hissGain = this.ctx.createGain();
        this.hissGain.gain.value = 0;

        hissSrc.connect(hissFilter);
        hissFilter.connect(this.hissGain);
        this.hissGain.connect(this.ctx.destination);
        hissSrc.start();

        // Continuous subtle boiler rumble
        this.rumbleOsc = this.ctx.createOscillator();
        this.rumbleOsc.type = "triangle";
        this.rumbleOsc.frequency.value = 44;

        const rumbleFilter = this.ctx.createBiquadFilter();
        rumbleFilter.type = "lowpass";
        rumbleFilter.frequency.value = 120;

        this.rumbleGain = this.ctx.createGain();
        this.rumbleGain.gain.value = 0;

        this.rumbleOsc.connect(rumbleFilter);
        rumbleFilter.connect(this.rumbleGain);
        this.rumbleGain.connect(this.ctx.destination);
        this.rumbleOsc.start();
      } catch {
        this.ctx = null;
      }
    }

    setEnabled(flag) {
      this.enabled = flag;
      if (!flag && this.ctx) {
        const now = this.ctx.currentTime;
        if (this.hissGain) this.hissGain.gain.setTargetAtTime(0, now, 0.05);
        if (this.rumbleGain) this.rumbleGain.gain.setTargetAtTime(0, now, 0.05);
      }
    }

    updateLoops(pressureNorm, valveOpen, erupting, active) {
      if (!this.ctx || !this.enabled || !active) {
        if (this.ctx && this.hissGain && this.rumbleGain) {
          const now = this.ctx.currentTime;
          this.hissGain.gain.setTargetAtTime(0, now, 0.08);
          this.rumbleGain.gain.setTargetAtTime(0, now, 0.08);
        }
        return;
      }
      const now = this.ctx.currentTime;
      const targetHiss =
        (valveOpen ? 0.095 + pressureNorm * 0.08 : 0) +
        (erupting ? 0.14 : Math.max(0, pressureNorm - 0.72) * 0.06);
      const targetRumble = 0.015 + pressureNorm * 0.06 + (erupting ? 0.08 : 0);

      this.hissGain.gain.setTargetAtTime(clamp(targetHiss, 0, 0.24), now, 0.05);
      this.rumbleGain.gain.setTargetAtTime(clamp(targetRumble, 0, 0.16), now, 0.08);
      this.rumbleOsc.frequency.setTargetAtTime(38 + pressureNorm * 34 + (erupting ? 20 : 0), now, 0.12);
    }

    playChime(freq = 587.33, dur = 0.22, gainVal = 0.09) {
      if (!this.ctx || !this.enabled) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.18, now + dur * 0.7);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(gainVal, now + 0.018);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    playWarningTick() {
      if (!this.ctx || !this.enabled) return;
      const nowMs = performance.now();
      if (nowMs - this.lastTick < 320) return;
      this.lastTick = nowMs;

      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(760, now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.032, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.09);
    }

    playEruption() {
      if (!this.ctx || !this.enabled || !this.noiseBuffer) return;
      const now = this.ctx.currentTime;

      // Low boom
      const osc = this.ctx.createOscillator();
      const og = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(115, now);
      osc.frequency.exponentialRampToValueAtTime(32, now + 0.9);
      og.gain.setValueAtTime(0.24, now);
      og.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
      osc.connect(og);
      og.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 1.05);

      // Steam blast
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(2400, now);
      filter.frequency.exponentialRampToValueAtTime(420, now + 1.5);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.2, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 1.6);
      src.connect(filter);
      filter.connect(ng);
      ng.connect(this.ctx.destination);
      src.start(now);
      src.stop(now + 1.65);
    }

    playShiftUp() {
      this.playChime(523.25, 0.16, 0.08);
      setTimeout(() => this.playChime(659.25, 0.18, 0.08), 85);
      setTimeout(() => this.playChime(783.99, 0.28, 0.09), 175);
    }
  }

  const sfx = new SoundEngine();

  // Game / simulation state
  const state = {
    mode: "game", // "game" | "lab"
    phase: "title", // "title" | "playing" | "paused" | "win" | "gameover"
    playerStatus: "ready", // "ready" | "active" | "paused" | "won" | "lost"
    time: 0,
    timer: 0, // Active shift elapsed timer (seconds)
    pressure: 44, // PSI (0..120)
    pressureDiff: 0, // ΔP between geyser chamber and tank manifold (PSI)
    pressureSafe: true,
    equalized: false,
    equalizedBonusCooldown: 0,
    pressureVel: 0,
    temperature: 145, // °C (computed from pressure & heat)
    tanks: [
      { id: "T1", level: 35, max: 100, pressure: 42, status: "safe" },
      { id: "T2", level: 25, max: 100, pressure: 38, status: "safe" },
      { id: "T3", level: 20, max: 100, pressure: 34, status: "safe" },
    ],
    displayPsi: 44, // damped spring value for U-tube slosh
    displayPsiVel: 0,
    needlePsi: 44,
    needleVel: 0,
    heat: 0.48, // 0..1
    valveOpen: false,
    valveAngle: 0,
    valveOpenAnim: 0,
    integrity: 100, // 0..100
    score: 0,
    bestScore: loadBestScore(),
    combo: 1,
    comboTimer: 0,
    inZoneTime: 0,
    shift: 1,
    level: 1,
    unlockedLevel: loadUnlockedLevel(),
    maxLevel: 5,
    surveyProgress: 0, // 0..100 per shift
    targetCenter: 58,
    targetNextCenter: 58,
    targetHalfWidth: 11,
    targetShiftTimer: 7.5,
    surgeState: "idle", // "idle" | "warning" | "active"
    surgeTimer: 12,
    surgePower: 0,
    ambientPhase: "expansion", // "expansion" | "contraction"
    ambientCycleTimer: 14,
    ambientTempOffset: 0,
    eruptionTimer: 0,
    purgeCooldown: 0,
    shake: 0,
    bannerText: "",
    bannerTimer: 0,
    bannerTone: "teal",
    inZone: false,
    critical: false,
  };

  // Input state
  const input = {
    keys: new Set(),
    draggingHeat: false,
    holdingValve: false,
    pointerX: 0,
    pointerY: 0,
    hover: null, // "heat" | "valve" | "erupt" | "start" | "retry" | "resume" | null
  };

  // Particle pools
  const steamParticles = [];
  const valveParticles = [];
  const bubbles = [];
  const pipePulses = [];
  const embers = [];

  // Static decorative rock ridges & cracks
  const strataCracks = [
    { x1: 42, y1: 238, x2: 72, y2: 266 },
    { x1: 318, y1: 222, x2: 344, y2: 248 },
    { x1: 38, y1: 365, x2: 68, y2: 382 },
    { x1: 314, y1: 432, x2: 348, y2: 458 },
    { x1: 46, y1: 492, x2: 96, y2: 518 },
    { x1: 278, y1: 504, x2: 334, y2: 526 },
  ];

  // Seed initial bubbles & pipe pulses
  for (let i = 0; i < 28; i++) {
    bubbles.push({
      x: UI.chamber.x + 14 + Math.random() * (UI.chamber.w - 28),
      y: UI.chamber.y + 80 + Math.random() * (UI.chamber.h - 90),
      r: 2 + Math.random() * 5.2,
      speed: 22 + Math.random() * 48,
      wobble: Math.random() * Math.PI * 2,
    });
  }
  for (let i = 0; i < 4; i++) {
    pipePulses.push({ t: i / 4 });
  }
  for (let i = 0; i < 18; i++) {
    embers.push({
      x: 92 + Math.random() * 200,
      y: 484 + Math.random() * 46,
      vy: 18 + Math.random() * 34,
      r: 1.2 + Math.random() * 2.2,
      alpha: 0.4 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
    });
  }

  function loadBestScore() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? Math.max(0, parseInt(saved, 10) || 0) : 0;
    } catch {
      return 0;
    }
  }

  function saveBestScore(value) {
    try {
      localStorage.setItem(STORAGE_KEY, String(Math.floor(value)));
    } catch {
      // Ignore storage errors
    }
  }

  function loadUnlockedLevel() {
    try {
      const saved = parseInt(localStorage.getItem(UNLOCK_KEY), 10);
      return Number.isFinite(saved) ? clamp(saved, 1, 5) : 1;
    } catch {
      return 1;
    }
  }

  function saveUnlockedLevel(lvl) {
    try {
      localStorage.setItem(UNLOCK_KEY, String(clamp(lvl, 1, 5)));
    } catch {
      // Ignore storage errors
    }
  }

  function syncLevelSelectLocks() {
    levelSelectButtons.forEach((btn) => {
      const lvl = parseInt(btn.getAttribute("data-level"), 10) || 1;
      const locked = lvl > state.unlockedLevel;
      btn.disabled = locked;
      btn.classList.toggle("locked", locked);
    });
  }

  function showBanner(text, tone = "teal", duration = 2.4) {
    state.bannerText = text;
    state.bannerTone = tone;
    state.bannerTimer = duration;
  }

  function resetSimulation(nextPhase) {
    state.pressure = 42;
    state.pressureVel = 0;
    state.temperature = 142;
    state.timer = 0;
    state.tanks = [
      { id: "T1", level: 32, max: 100, status: "normal" },
      { id: "T2", level: 24, max: 100, status: "normal" },
      { id: "T3", level: 18, max: 100, status: "normal" },
    ];
    state.displayPsi = 42;
    state.displayPsiVel = 0;
    state.needlePsi = 42;
    state.needleVel = 0;
    state.heat = 0.46;
    state.valveOpen = false;
    state.valveOpenAnim = 0;
    state.integrity = 100;
    state.score = 0;
    state.combo = 1;
    state.comboTimer = 0;
    state.inZoneTime = 0;
    state.shift = 1;
    state.level = 1;
    state.surveyProgress = 0;
    state.targetCenter = 56;
    state.targetNextCenter = 56;
    state.targetHalfWidth = 14;
    state.ambientCycleTimer = 22;
    state.targetShiftTimer = 7.5;
    state.surgeState = "idle";
    state.surgeTimer = 11;
    state.surgePower = 0;
    state.eruptionTimer = 0;
    state.purgeCooldown = 0;
    state.shake = 0;
    state.inZone = false;
    state.critical = false;
    state.bannerTimer = 0;
    input.draggingHeat = false;
    input.holdingValve = false;
    steamParticles.length = 0;
    valveParticles.length = 0;

    if (nextPhase) {
      state.phase = nextPhase;
    } else if (state.mode === "lab") {
      state.phase = "playing";
    } else {
      state.phase = "title";
    }
    state.playerStatus = state.phase === "playing" ? "active" : state.phase === "paused" ? "paused" : state.phase === "win" ? "won" : state.phase === "gameover" ? "lost" : "ready";
  }

  // Explicit state transition helpers
  function initGame() {
    resetSimulation("title");
  }

  function togglePause() {
    if (state.phase === "playing") {
      state.phase = "paused";
      state.playerStatus = "paused";
    } else if (state.phase === "paused") {
      state.phase = "playing";
      state.playerStatus = "active";
    }
  }

  function restartGame() {
    resetSimulation("playing");
    sfx.playChime(523.25, 0.2, 0.09);
  }

  function winGame() {
    state.phase = "win";
    state.playerStatus = "won";
    state.score += 500;
    if (state.score > state.bestScore) state.bestScore = Math.floor(state.score);
    saveBestScore(state.bestScore);
    sfx.playShiftUp();
    showBanner("ALL LEVELS STABILIZED!", "teal", 3.0);
  }

  function loseGame() {
    state.integrity = 0;
    state.phase = "gameover";
    state.playerStatus = "lost";
    saveBestScore(state.bestScore);
    triggerEruption(true);
  }

  function setMode(mode) {
    state.mode = mode;
    btnModeGame.classList.toggle("active", mode === "game");
    btnModeLab.classList.toggle("active", mode === "lab");
    if (mode === "lab") {
      resetSimulation("playing");
      showBanner("LAB SANDBOX ONLINE", "teal", 2.2);
    } else {
      resetSimulation("title");
    }
  }

  function triggerEruption(isBlowout = false) {
    sfx.init();
    sfx.playEruption();
    state.eruptionTimer = isBlowout ? 3.2 : 1.75;
    state.shake = Math.max(state.shake, isBlowout ? 18 : 11);

    // Burst of high-velocity steam plumes from the geyser nozzle
    const count = isBlowout ? 52 : 34;
    for (let i = 0; i < count; i++) {
      steamParticles.push({
        x: UI.nozzle.x + (Math.random() - 0.5) * 26,
        y: UI.nozzle.y - 6,
        vx: (Math.random() - 0.5) * (isBlowout ? 165 : 105),
        vy: -(160 + Math.random() * (isBlowout ? 240 : 170)),
        r: 9 + Math.random() * 14,
        grow: 24 + Math.random() * 28,
        life: 0,
        maxLife: 1.0 + Math.random() * 1.15,
        tint: isBlowout ? "warm" : "steam",
      });
    }

    if (!isBlowout) {
      state.pressure = Math.max(16, state.pressure - 34);
      state.displayPsiVel -= 40;
      if (state.mode === "game") {
        state.purgeCooldown = 12;
        showBanner("EMERGENCY PURGE VENT", "amber", 2.0);
      } else {
        showBanner("GEYSER ERUPTION!", "amber", 1.9);
      }
    }
  }

  // Coordinate mapping from client event to 1000x600 canvas space
  function getCanvasCoords(evt) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = WIDTH / rect.width;
    const scaleY = HEIGHT / rect.height;
    return {
      x: (evt.clientX - rect.left) * scaleX,
      y: (evt.clientY - rect.top) * scaleY,
    };
  }

  function pointInRect(px, py, r) {
    return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
  }

  function pointInCircle(px, py, cx, cy, r) {
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy <= r * r;
  }

  function setHeatFromPointer(py) {
    const t = 1 - (py - UI.heatTrack.y) / UI.heatTrack.h;
    state.heat = clamp(t, 0, 1);
  }

  function updateHover() {
    const { pointerX: x, pointerY: y } = input;
    input.hover = null;

    if (state.phase === "title" && state.mode === "game") {
      if (pointInRect(x, y, UI.startBtn)) input.hover = "start";
    } else if (state.phase === "win") {
      roundRect(cx, 172, cw, 298, 14);
      ctx.fillStyle = "rgba(12, 32, 36, 0.95)";
      ctx.fill();
      ctx.strokeStyle = "rgba(73, 214, 179, 0.8)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = "#64f5cf";
      ctx.font = "800 30px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("STATION STABILIZED!", 500, 228);

      ctx.fillStyle = "#ffd147";
      ctx.font = "700 13px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText(`COMPLETED ALL ${state.maxLevel} LEVELS`, 500, 256);

      const stats = [
        { label: "FINAL SCORE", val: String(Math.floor(state.score)) },
        { label: "BEST", val: String(state.bestScore) },
        { label: "TIME", val: `${state.timer.toFixed(1)}s` },
      ];
      stats.forEach((s, idx) => {
        const sx = cx + 96 + idx * 144;
        ctx.fillStyle = "#99abb8";
        ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(s.label, sx, 308);
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 22px ui-monospace, Menlo, Consolas, monospace";
        ctx.fillText(s.val, sx, 336);
      });

      drawCanvasButton(UI.retryBtn, "PLAY AGAIN", input.hover === "retry");
    } else if (state.phase === "gameover") {
      if (pointInRect(x, y, UI.retryBtn)) input.hover = "retry";
    } else if (state.phase === "paused") {
      if (pointInRect(x, y, UI.resumeBtn)) input.hover = "resume";
    } else {
      if (pointInRect(x, y, UI.heatHit)) input.hover = "heat";
      else if (pointInCircle(x, y, UI.valve.cx, UI.valve.cy, UI.valve.r + 8)) input.hover = "valve";
      else if (pointInRect(x, y, UI.eruptBtn)) input.hover = "erupt";
    }

    canvas.style.cursor = input.hover ? "pointer" : input.draggingHeat ? "ns-resize" : "default";
  }

  // Event listeners
  canvas.addEventListener("pointerdown", (e) => {
    sfx.init();
    const { x, y } = getCanvasCoords(e);
    input.pointerX = x;
    input.pointerY = y;

    if (state.phase === "title" && state.mode === "game") {
      if (pointInRect(x, y, UI.startBtn)) {
        state.phase = "playing";
        sfx.playChime(523.25, 0.2, 0.09);
        showBanner("SHIFT 1 · HOLD TARGET ZONE", "teal", 2.5);
      }
      return;
    }

    if (state.phase === "gameover" || state.phase === "win") {
      if (pointInRect(x, y, UI.retryBtn)) {
        restartGame();
      }
      return;
    }

    if (state.phase === "paused") {
      if (pointInRect(x, y, UI.resumeBtn)) {
        state.phase = "playing";
      }
      return;
    }

    if (pointInRect(x, y, UI.heatHit)) {
      input.draggingHeat = true;
      setHeatFromPointer(y);
      canvas.setPointerCapture?.(e.pointerId);
    } else if (pointInCircle(x, y, UI.valve.cx, UI.valve.cy, UI.valve.r + 8)) {
      input.holdingValve = true;
      canvas.setPointerCapture?.(e.pointerId);
    } else if (pointInRect(x, y, UI.eruptBtn)) {
      if (state.mode === "lab" || state.purgeCooldown <= 0) {
        triggerEruption(false);
      } else {
        sfx.playWarningTick();
      }
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const { x, y } = getCanvasCoords(e);
    input.pointerX = x;
    input.pointerY = y;
    if (input.draggingHeat && state.phase === "playing") {
      setHeatFromPointer(y);
    }
    updateHover();
  });

  const releasePointers = () => {
    input.draggingHeat = false;
    input.holdingValve = false;
  };
  canvas.addEventListener("pointerup", releasePointers);
  canvas.addEventListener("pointercancel", releasePointers);
  window.addEventListener("pointerup", releasePointers);

  window.addEventListener("keydown", (e) => {
    const code = e.code;
    if (["ArrowUp", "ArrowDown", "Space"].includes(code)) {
      e.preventDefault();
    }
    if (!input.keys.has(code)) {
      input.keys.add(code);
      sfx.init();

      if (code === "Enter" || code === "Space") {
        if (state.phase === "title" && state.mode === "game" && code === "Enter") {
          state.phase = "playing";
          sfx.playChime(523.25, 0.2, 0.09);
          showBanner("SHIFT 1 · HOLD TARGET ZONE", "teal", 2.5);
        } else if (state.phase === "gameover" && code === "Enter") {
          resetSimulation("playing");
        }
      }
      if (code === "KeyP" && state.phase === "playing") {
        state.phase = "paused";
      } else if (code === "KeyP" && state.phase === "paused") {
        state.phase = "playing";
      }
      if (code === "KeyR") {
        resetSimulation(state.mode === "lab" ? "playing" : "playing");
      }
      if (code === "KeyM") {
        toggleAudio();
      }
      if (code === "KeyE" && state.phase === "playing") {
        if (state.mode === "lab" || state.purgeCooldown <= 0) {
          triggerEruption(false);
        }
      }
    }
  });

  window.addEventListener("keyup", (e) => {
    input.keys.delete(e.code);
  });

  function toggleAudio() {
    const next = !sfx.enabled;
    sfx.init();
    sfx.setEnabled(next);
    btnAudio.setAttribute("aria-pressed", String(next));
    audioLabel.textContent = next ? "SFX On" : "SFX Off";
  }

  btnModeGame.addEventListener("click", () => {
    sfx.init();
    setMode("game");
  });
  btnModeLab.addEventListener("click", () => {
    sfx.init();
    setMode("lab");
  });
  btnAudio.addEventListener("click", toggleAudio);
  btnReset.addEventListener("click", () => {
    sfx.init();
    resetSimulation(state.mode === "lab" ? "playing" : "playing");
    if (state.mode === "game") {
      showBanner("SHIFT 1 · STATION RESET", "teal", 2.0);
    }
  });

  if (btnGuide && tutorialModal) {
    btnGuide.addEventListener("click", () => {
      tutorialModal.classList.remove("hidden");
    });
  }
  if (btnTutorialClose && tutorialModal) {
    btnTutorialClose.addEventListener("click", () => {
      sfx.init();
      tutorialModal.classList.add("hidden");
    });
  }

  // Main menu navigation helpers
  function showMenuSubview(view) {
    if (!menuHomeView || !menuLevelsView || !menuCreditsView) return;
    menuHomeView.classList.toggle("hidden", view !== "home");
    menuLevelsView.classList.toggle("hidden", view !== "levels");
    menuCreditsView.classList.toggle("hidden", view !== "credits");
  }

  if (btnMenu && mainMenu) {
    btnMenu.addEventListener("click", () => {
      showMenuSubview("home");
      mainMenu.classList.remove("hidden");
      if (state.phase === "playing") togglePause();
    });
  }
  if (btnMenuPlay && mainMenu) {
    btnMenuPlay.addEventListener("click", () => {
      sfx.init();
      mainMenu.classList.add("hidden");
      setMode("game");
      resetSimulation("playing");
      showBanner("LEVEL 1 · HOLD TARGET ZONE", "teal", 2.4);
    });
  }
  if (btnMenuLevels) {
    btnMenuLevels.addEventListener("click", () => {
      syncLevelSelectLocks();
      showMenuSubview("levels");
    });
  }
  if (btnMenuInstructions && tutorialModal) {
    btnMenuInstructions.addEventListener("click", () => {
      tutorialModal.classList.remove("hidden");
    });
  }
  if (btnMenuCredits) {
    btnMenuCredits.addEventListener("click", () => showMenuSubview("credits"));
  }
  if (btnLevelsBack) {
    btnLevelsBack.addEventListener("click", () => showMenuSubview("home"));
  }
  if (btnCreditsBack) {
    btnCreditsBack.addEventListener("click", () => showMenuSubview("home"));
  }
  levelSelectButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const lvl = clamp(parseInt(btn.getAttribute("data-level"), 10) || 1, 1, state.maxLevel);
      if (lvl > state.unlockedLevel) return;
      sfx.init();
      mainMenu?.classList.add("hidden");
      state.mode = "game";
      btnModeGame.classList.add("active");
      btnModeLab.classList.remove("active");
      resetSimulation("playing");
      state.shift = lvl;
      state.level = lvl;
      state.targetHalfWidth = Math.max(6.5, 11.5 - (lvl - 1) * 0.8);
      showBanner(`LEVEL ${lvl} · TOLERANCE ±${state.targetHalfWidth.toFixed(0)} PSI`, "teal", 2.4);
    });
  });

  // Simulation update loop
  function update(dt) {
    state.time += dt;

    // Gentle ambient idle animation while on title screen
    if (state.phase === "title") {
      state.heat = 0.44 + Math.sin(state.time * 0.7) * 0.08;
      state.pressure = 48 + Math.sin(state.time * 1.1) * 9 + Math.sin(state.time * 2.3) * 2.5;
      updateSprings(dt);
      updateParticles(dt, 0.5);
      sfx.updateLoops(0.4, false, false, false);
      return;
    }

    if (state.phase === "paused") {
      sfx.updateLoops(0, false, false, false);
      return;
    }

    if (state.phase === "gameover") {
      state.eruptionTimer = Math.max(0, state.eruptionTimer - dt);
      state.shake = Math.max(0, state.shake - dt * 10);
      updateSprings(dt);
      updateParticles(dt, 0.9);
      sfx.updateLoops(0.2, false, state.eruptionTimer > 0.3, true);
      return;
    }

    // Active controls
    const heatUp = input.keys.has("KeyW") || input.keys.has("ArrowUp");
    const heatDown = input.keys.has("KeyS") || input.keys.has("ArrowDown");
    if (heatUp) state.heat = clamp(state.heat + dt * 0.72, 0, 1);
    if (heatDown) state.heat = clamp(state.heat - dt * 0.72, 0, 1);

    state.valveOpen = input.holdingValve || input.keys.has("Space");
    state.valveOpenAnim = lerp(state.valveOpenAnim, state.valveOpen ? 1 : 0, Math.min(1, dt * 12));
    if (state.valveOpen) {
      state.valveAngle += dt * 4.6;
    }

    if (state.purgeCooldown > 0) {
      state.purgeCooldown = Math.max(0, state.purgeCooldown - dt);
    }

    // Thermal surges (only active in Shift Game mode)
    let surgeBoost = 0;
    if (state.mode === "game") {
      state.surgeTimer -= dt;
      if (state.surgeState === "idle" && state.surgeTimer <= 0) {
        state.surgeState = "warning";
        state.surgeTimer = 2.6;
        showBanner("THERMAL SURGE INCOMING", "amber", 2.4);
        sfx.playChime(392, 0.25, 0.08);
      } else if (state.surgeState === "warning" && state.surgeTimer <= 0) {
        state.surgeState = "active";
        state.surgeTimer = 4.2 + Math.min(2.2, state.shift * 0.35);
        state.surgePower = 11 + state.shift * 1.9;
        showBanner("MAGMA SURGE ACTIVE!", "danger", 2.2);
      } else if (state.surgeState === "active") {
        surgeBoost = state.surgePower * (0.7 + 0.3 * Math.sin(state.time * 6));
        if (state.surgeTimer <= 0) {
          state.surgeState = "idle";
          state.surgePower = 0;
          state.surgeTimer = Math.max(8.5, 16 - state.shift * 1.15);
        }
      }
    } else {
      state.surgeState = "idle";
      state.surgePower = 0;
    }

    // Physical pressure dynamics
    // Base equilibrium grows with heat; higher pressure naturally bleeds slightly through micro-fissures
    const heatGeneration = Math.pow(state.heat, 1.12) * 34;
    const naturalLoss = 3.2 + (state.pressure / MAX_PSI) * 20.5;
    const valveLoss = state.valveOpen ? 16 + (state.pressure / MAX_PSI) * 44 : 0;
    const tremor = Math.sin(state.time * 3.1) * 1.2 + Math.sin(state.time * 7.4) * 0.6;
    const eruptLoss = state.eruptionTimer > 0 ? 18 : 0;

    // Update ambient temperature expansion/contraction cycle
    updateAmbientCycle(dt);

    const dP = heatGeneration + surgeBoost + tremor - naturalLoss - valveLoss - eruptLoss;
    state.pressure = clamp(state.pressure + dP * dt, 0, MAX_PSI);
    state.temperature = 100 + (state.pressure / MAX_PSI) * 105 + state.heat * 18 + state.ambientTempOffset;
    state.timer += dt;

    // Update geothermal containment tanks & calculate pressure difference (ΔP)
    updateTankPressureSystem(dt);

    // Damped spring physics for U-tube mercury & analog needle
    updateSprings(dt);

    // Target zone shifting & scoring (Shift Game mode)
    const dist = Math.abs(state.pressure - state.targetCenter);
    state.inZone = dist <= state.targetHalfWidth;
    state.critical = state.pressure >= CRITICAL_PSI;

    if (state.mode === "game") {
      // Smoothly move target toward next preset
      state.targetCenter = lerp(state.targetCenter, state.targetNextCenter, Math.min(1, dt * 1.1));
      state.targetShiftTimer -= dt;
      if (state.targetShiftTimer <= 0) {
        const minTarget = 28;
        const maxTarget = 84;
        let next = minTarget + Math.random() * (maxTarget - minTarget);
        if (Math.abs(next - state.targetNextCenter) < 16) {
          next = next > 56 ? next - 22 : next + 22;
        }
        state.targetNextCenter = clamp(next, minTarget, maxTarget);
        state.targetShiftTimer = Math.max(4.6, 8.2 - state.shift * 0.48);
        sfx.playChime(440, 0.14, 0.045);
      }

      if (state.inZone) {
        state.inZoneTime += dt;
        state.comboTimer += dt;
        state.combo = clamp(1 + Math.floor(state.comboTimer / 3.2), 1, 5);
        state.score += dt * (28 + state.shift * 6) * state.combo;
        state.surveyProgress += dt * (11.5 - Math.min(4.2, state.shift * 0.45));
        state.integrity = Math.min(100, state.integrity + dt * 3.8);
      } else {
        state.comboTimer = Math.max(0, state.comboTimer - dt * 1.8);
        state.combo = clamp(1 + Math.floor(state.comboTimer / 3.2), 1, 5);
      }

      if (state.score > state.bestScore) {
        state.bestScore = Math.floor(state.score);
      }

      // Advance shift/level when Survey Meter completes
      if (state.surveyProgress >= 100) {
        if (state.shift >= state.maxLevel) {
          winGame();
          return;
        }
        state.surveyProgress = 0;
        state.shift += 1;
        state.level = state.shift;
        if (state.level > state.unlockedLevel) {
          state.unlockedLevel = state.level;
          saveUnlockedLevel(state.unlockedLevel);
          syncLevelSelectLocks();
        }
        state.score += 200 * state.shift;
        if (state.score > state.bestScore) {
          state.bestScore = Math.floor(state.score);
        }
        saveBestScore(state.bestScore);
        state.targetHalfWidth = Math.max(6.5, 11.5 - (state.shift - 1) * 0.8);
        state.integrity = Math.min(100, state.integrity + 18);
        sfx.playShiftUp();
        showBanner(`LEVEL ${state.level} UNLOCKED · +${200 * state.shift} PTS`, "teal", 2.8);
      }

      // Critical overpressure damage
      if (state.critical) {
        state.integrity -= dt * (17 + (state.pressure - CRITICAL_PSI) * 1.8);
        state.shake = Math.max(state.shake, 3 + (state.pressure - CRITICAL_PSI) * 0.32);
        sfx.playWarningTick();
        if (state.integrity <= 0) {
          loseGame();
          return;
        }
      } else if (state.pressure >= 90) {
        state.shake = Math.max(state.shake, (state.pressure - 90) * 0.1);
      }
    } else {
      // Lab mode gentle target guide & auto-safety shake
      if (state.pressure >= CRITICAL_PSI) {
        state.shake = Math.max(state.shake, 3.2);
      }
    }

    // Decay timers
    state.eruptionTimer = Math.max(0, state.eruptionTimer - dt);
    state.shake = Math.max(0, state.shake - dt * 14);
    if (state.bannerTimer > 0) {
      state.bannerTimer = Math.max(0, state.bannerTimer - dt);
    }

    updateParticles(dt, state.pressure / MAX_PSI);
    sfx.updateLoops(state.pressure / MAX_PSI, state.valveOpen, state.eruptionTimer > 0, true);
  }

  function getActiveTankCount() {
    if (state.mode === "lab") return state.tanks.length;
    if (state.level <= 1) return 1;
    if (state.level === 2) return 2;
    return state.tanks.length; // Level 3+ (Eruption Zone): all 3 tanks active
  }

  function updateAmbientCycle(dt) {
    state.ambientCycleTimer -= dt;
    if (state.ambientCycleTimer <= 0) {
      state.ambientPhase = state.ambientPhase === "expansion" ? "contraction" : "expansion";
      state.ambientCycleTimer = state.level <= 1 ? 22 : state.level === 2 ? 11 : 6 + Math.random() * 5;
      if (state.phase === "playing") {
        showBanner(
          state.ambientPhase === "expansion"
            ? "AMBIENT EXPANSION · +PRESSURE"
            : "AMBIENT CONTRACTION · −PRESSURE",
          state.ambientPhase === "expansion" ? "amber" : "teal",
          2.0
        );
      }
    }
    const targetOffset = state.ambientPhase === "expansion" ? (state.level <= 1 ? 12 : 18) : (state.level <= 1 ? -10 : -14);
    state.ambientTempOffset = lerp(state.ambientTempOffset, targetOffset, Math.min(1, dt * 1.1));
  }

  function updateTankPressureSystem(dt) {
    let sumPressure = 0;
    const activeCount = getActiveTankCount();
    const tempFactor = 0.85 + (state.temperature - 100) / 320;
    const ambientPressureRate = state.ambientPhase === "expansion"
      ? (state.level <= 1 ? 1.4 : 2.4)
      : (state.level <= 1 ? -1.2 : -2.0);

    for (let i = 0; i < activeCount; i++) {
      const tank = state.tanks[i];
      const indieVent =
        (i === 0 && input.keys.has("KeyQ")) ||
        (i === 1 && input.keys.has("KeyD")) ||
        (i === 2 && input.keys.has("KeyF"));
      // Rapid alternating tank pressure spikes on Level 3+ Eruption Zone
      const spikePeriod = state.level >= 3 ? 1.3 : 2.2;
      const altTargetIdx = Math.floor(state.time / spikePeriod) % activeCount;
      const spikeBoost =
        state.level >= 2 && state.surgeState === "active" && i === altTargetIdx
          ? (state.level >= 3 ? 9.0 : 6.5)
          : 0;
      const flowDelta = state.valveOpen || indieVent
        ? -(indieVent ? 20 : 15) * dt
        : ((state.pressure / MAX_PSI - 0.34) * (5.2 + i * 1.3) + ambientPressureRate + spikeBoost) * dt;
      tank.level = clamp(tank.level + flowDelta, 0, tank.max);

      // Tank pressure scales with fill level, thermal expansion, and slight manifold lag
      const targetTankPsi = (tank.level / tank.max) * MAX_PSI * tempFactor * (0.94 + i * 0.03);
      tank.pressure = clamp(lerp(tank.pressure || targetTankPsi, targetTankPsi, Math.min(1, dt * 3.5)), 0, MAX_PSI);
      sumPressure += tank.pressure;

      // Individual safety limit per tank (generous on Level 1, tighter on Level 2 Split Basin)
      const safetyLimit = state.level <= 1 ? 96 : state.level === 2 ? 84 + i * 4 : SAFE_MAX_PSI + i * 4;
      tank.safetyLimit = safetyLimit;

      // Safe pressure limit classification & individual tank shaking
      if (tank.pressure >= CRITICAL_PSI) {
        tank.status = "critical";
        tank.shake = 2.6;
        if (state.mode === "game" && state.phase === "playing") {
          state.integrity -= dt * 5.5;
          if (state.integrity <= 0) {
            loseGame();
            return;
          }
        }
      } else if (tank.pressure > safetyLimit) {
        tank.status = "warning";
        tank.shake = 1.1;
      } else if (tank.pressure < SAFE_MIN_PSI) {
        tank.status = "low";
        tank.shake = 0;
      } else {
        tank.status = "safe";
        tank.shake = 0;
      }
    }

    const avgTankPsi = sumPressure / activeCount;
    state.pressureDiff = state.pressure - avgTankPsi;
    state.pressureSafe = state.pressure >= SAFE_MIN_PSI && state.pressure <= SAFE_MAX_PSI;

    // Equalization mechanic: detect when both U-tube columns balance within safe ΔP threshold
    state.equalizedBonusCooldown = Math.max(0, state.equalizedBonusCooldown - dt);
    const wasEqualized = state.equalized;
    state.equalized = state.pressureSafe && Math.abs(state.pressureDiff) <= EQUALIZE_THRESHOLD_PSI;

    if (state.equalized && !wasEqualized && state.phase === "playing" && state.equalizedBonusCooldown <= 0) {
      state.equalizedBonusCooldown = 6;
      if (state.mode === "game") {
        state.score += 75;
        if (state.score > state.bestScore) state.bestScore = Math.floor(state.score);
        showBanner("✓ COLUMNS EQUALIZED · +75", "teal", 2.1);
      } else {
        showBanner("✓ COLUMNS EQUALIZED", "teal", 1.8);
      }
      sfx.playChime(783.99, 0.24, 0.085);
    }
  }

  function updateSprings(dt) {
    // Fluid in glass U-tube has inertia and slight slosh
    const k = 34;
    const damp = 5.4;
    const force = (state.pressure - state.displayPsi) * k - state.displayPsiVel * damp;
    state.displayPsiVel += force * dt;
    state.displayPsi = clamp(state.displayPsi + state.displayPsiVel * dt, 0, MAX_PSI);

    // Analog dial needle responds crisply with minimal overshoot
    const nk = 85;
    const nd = 12;
    const jitter = (Math.random() - 0.5) * (state.critical ? 2.4 : 0.45);
    const nForce = (state.pressure + jitter - state.needlePsi) * nk - state.needleVel * nd;
    state.needleVel += nForce * dt;
    state.needlePsi = clamp(state.needlePsi + state.needleVel * dt, 0, MAX_PSI);
  }

  function updateParticles(dt, pNorm) {
    // Nozzle steam wisps & eruption plume
    const emitChance = state.eruptionTimer > 0 ? 1 : 0.18 + pNorm * 0.65;
    if (Math.random() < emitChance) {
      const count = state.eruptionTimer > 0 ? 3 : 1;
      for (let i = 0; i < count; i++) {
        const erupt = state.eruptionTimer > 0;
        steamParticles.push({
          x: UI.nozzle.x + (Math.random() - 0.5) * (erupt ? 24 : 14),
          y: UI.nozzle.y - 4,
          vx: (Math.random() - 0.5) * (erupt ? 78 : 22) + Math.sin(state.time * 1.4) * 10,
          vy: -(erupt ? 150 + Math.random() * 140 : 32 + pNorm * 58 + Math.random() * 24),
          r: erupt ? 9 + Math.random() * 10 : 5 + Math.random() * 7,
          grow: erupt ? 26 : 11,
          life: 0,
          maxLife: erupt ? 1.1 + Math.random() * 0.6 : 1.0 + Math.random() * 0.8,
          tint: state.critical || state.phase === "gameover" ? "warm" : "steam",
        });
      }
    }

    for (let i = steamParticles.length - 1; i >= 0; i--) {
      const pt = steamParticles[i];
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        steamParticles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= 0.98;
      pt.r += pt.grow * dt;
    }

    // Relief valve steam jet
    if (state.valveOpen && pNorm > 0.04) {
      for (let i = 0; i < 2; i++) {
        valveParticles.push({
          x: UI.valve.cx + 46,
          y: UI.valve.cy - 10 + (Math.random() - 0.5) * 6,
          vx: 85 + Math.random() * 95 * (0.4 + pNorm),
          vy: -40 + (Math.random() - 0.5) * 34,
          r: 3 + Math.random() * 4.5,
          life: 0,
          maxLife: 0.35 + Math.random() * 0.25,
        });
      }
    }
    for (let i = valveParticles.length - 1; i >= 0; i--) {
      const vp = valveParticles[i];
      vp.life += dt;
      if (vp.life >= vp.maxLife) {
        valveParticles.splice(i, 1);
        continue;
      }
      vp.x += vp.vx * dt;
      vp.y += vp.vy * dt;
      vp.r += 16 * dt;
    }

    // Boiling bubbles inside geyser chamber
    const boilRate = 0.6 + state.heat * 1.45 + pNorm * 1.3;
    const waterTop = getWaterTopY();
    for (const b of bubbles) {
      b.y -= b.speed * boilRate * dt;
      b.wobble += dt * 4;
      b.x += Math.sin(b.wobble) * 14 * dt;
      if (b.y < waterTop + 2) {
        b.y = UI.chamber.y + UI.chamber.h - 10 - Math.random() * 14;
        b.x = UI.chamber.x + 14 + Math.random() * (UI.chamber.w - 28);
      }
    }

    // Embers above magma bed
    for (const em of embers) {
      em.y -= em.vy * (0.5 + state.heat * 1.3) * dt;
      em.phase += dt * 5;
      em.x += Math.sin(em.phase) * 10 * dt;
      if (em.y < 476) {
        em.y = 532 + Math.random() * 18;
        em.x = 88 + Math.random() * 208;
      }
    }

    // Pipe pressure pulse rings
    const flowSpeed = 0.16 + state.heat * 0.32 + (state.surgeState === "active" ? 0.35 : 0);
    for (const p of pipePulses) {
      p.t = (p.t + flowSpeed * dt) % 1;
    }
  }

  function getWaterTopY() {
    // Slightly compress water level downward as steam headspace expands at higher pressure
    const pNorm = state.pressure / MAX_PSI;
    return UI.chamber.y + 72 + pNorm * 34;
  }

  function psiToScaleY(psi) {
    const t = clamp(psi / MAX_PSI, 0, 1);
    return lerp(UI.uTube.scaleBottom, UI.uTube.scaleTop, t);
  }

  // Drawing helpers
  function roundRect(x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawRivet(x, y, r = 3.2) {
    const grad = ctx.createRadialGradient(x - 1, y - 1, 0.5, x, y, r);
    grad.addColorStop(0, "#f3d7a3");
    grad.addColorStop(0.65, "#9c743e");
    grad.addColorStop(1, "#3b2912");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawPanelFrame(x, y, w, h, title) {
    const bg = ctx.createLinearGradient(x, y, x, y + h);
    bg.addColorStop(0, "#1c252e");
    bg.addColorStop(1, "#131920");
    roundRect(x, y, w, h, 10);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "rgba(214, 173, 108, 0.34)";
    ctx.stroke();

    // Inner subtle bezel
    roundRect(x + 4, y + 4, w - 8, h - 8, 7);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.045)";
    ctx.stroke();

    // Corner rivets
    drawRivet(x + 12, y + 12, 2.8);
    drawRivet(x + w - 12, y + 12, 2.8);
    drawRivet(x + 12, y + h - 12, 2.8);
    drawRivet(x + w - 12, y + h - 12, 2.8);

    if (title) {
      ctx.save();
      ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
      ctx.letterSpacing = "1.4px";
      ctx.fillStyle = "#c9a56b";
      ctx.textAlign = "center";
      ctx.fillText(title, x + w / 2, y + 23);
      ctx.restore();
    }
  }

  function drawBackground() {
    const bg = ctx.createLinearGradient(0, 0, 0, HEIGHT);
    bg.addColorStop(0, "#121a21");
    bg.addColorStop(0.5, "#0e141a");
    bg.addColorStop(1, "#090d11");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    // Subtle industrial grid lines
    ctx.strokeStyle = "rgba(255, 255, 255, 0.025)";
    ctx.lineWidth = 1;
    for (let x = 40; x < WIDTH; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 56);
      ctx.lineTo(x, HEIGHT);
      ctx.stroke();
    }
    for (let y = 80; y < HEIGHT; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(WIDTH, y);
      ctx.stroke();
    }
  }

  function drawTopHUD() {
    // Brushed metal header strip
    const bar = ctx.createLinearGradient(0, 0, 0, 58);
    bar.addColorStop(0, "#242e38");
    bar.addColorStop(1, "#161d24");
    ctx.fillStyle = bar;
    ctx.fillRect(0, 0, WIDTH, 58);

    ctx.fillStyle = "rgba(214, 173, 108, 0.45)";
    ctx.fillRect(0, 57, WIDTH, 2);

    // Status lamp
    const lampColor = state.critical
      ? "#ff523d"
      : state.inZone
        ? "#45e0b8"
        : state.surgeState === "active"
          ? "#ff9b3d"
          : "#d6ad6c";
    ctx.save();
    ctx.shadowColor = lampColor;
    ctx.shadowBlur = state.critical || state.inZone ? 12 : 6;
    ctx.fillStyle = lampColor;
    ctx.beginPath();
    ctx.arc(28, 29, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = "#f2e8d5";
    ctx.font = "700 13px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "left";
    const statusLabel = state.mode === "lab"
      ? "SANDBOX LAB"
      : state.critical
        ? "OVERPRESSURE!"
        : state.surgeState === "active"
          ? "MAGMA SURGE"
          : state.inZone
            ? "IN TARGET SYNC"
            : `SHIFT ${state.shift}`;
    ctx.fillText(statusLabel, 45, 25);

    ctx.fillStyle = "#96a8b7";
    ctx.font = "600 11px ui-monospace, Menlo, Consolas, monospace";
    if (state.mode === "game") {
      ctx.fillText(`SCORE ${Math.floor(state.score).toString().padStart(5, "0")}   BEST ${state.bestScore}`, 45, 43);
    } else {
      const tempC = (100 + (state.pressure / MAX_PSI) * 105).toFixed(0);
      ctx.fillText(`FREE SIMULATION · TEMP ${tempC}°C`, 45, 43);
    }

    // Center Survey Meter / Mode readout
    if (state.mode === "game") {
      const bx = 370;
      const by = 22;
      const bw = 260;
      const bh = 16;
      ctx.textAlign = "center";
      ctx.fillStyle = "#cbb07e";
      ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText(`SHIFT ${state.shift} SURVEY PROGRESS`, bx + bw / 2, 16);

      roundRect(bx, by, bw, bh, 8);
      ctx.fillStyle = "#0d1216";
      ctx.fill();
      ctx.strokeStyle = "rgba(214, 173, 108, 0.35)";
      ctx.lineWidth = 1;
      ctx.stroke();

      const fillW = Math.max(0, (bw - 4) * clamp(state.surveyProgress / 100, 0, 1));
      if (fillW > 2) {
        const fg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
        fg.addColorStop(0, "#2f9f92");
        fg.addColorStop(0.65, "#49d6b3");
        fg.addColorStop(1, "#f2cf91");
        roundRect(bx + 2, by + 2, fillW, bh - 4, 6);
        ctx.fillStyle = fg;
        ctx.fill();
      }
      ctx.fillStyle = "#f4ede0";
      ctx.font = "700 10px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText(`${Math.floor(state.surveyProgress)}%`, bx + bw / 2, by + 11.5);

      ctx.fillStyle = "#8ea0ae";
      ctx.font = "600 10px ui-monospace, Menlo, Consolas, monospace";
      const minT = Math.round(state.targetCenter - state.targetHalfWidth);
      const maxT = Math.round(state.targetCenter + state.targetHalfWidth);
      ctx.fillText(`TARGET WINDOW: ${minT}–${maxT} PSI`, bx + bw / 2, 50);
    } else {
      ctx.textAlign = "center";
      ctx.fillStyle = "#49d6b3";
      ctx.font = "700 13px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText("LIVE GEOTHERMAL TELEMETRY", 500, 26);
      ctx.fillStyle = "#8ea0ae";
      ctx.font = "600 10px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText("NO OVERPRESSURE SHUTDOWN · PRESS [E] TO ERUPT", 500, 43);
    }

    // Right: Integrity Bar & Combo
    const ix = 768;
    const iy = 22;
    const iw = 196;
    const ih = 16;

    // Combo badge
    if (state.mode === "game") {
      roundRect(674, 15, 76, 30, 7);
      ctx.fillStyle = state.combo > 1 ? "rgba(73, 214, 179, 0.16)" : "rgba(255,255,255,0.04)";
      ctx.fill();
      ctx.strokeStyle = state.combo > 1 ? "#49d6b3" : "rgba(255,255,255,0.12)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = state.combo > 1 ? "#67f0cd" : "#96a8b7";
      ctx.font = "700 14px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText(`${state.combo}×`, 712, 35);
    }

    ctx.textAlign = "right";
    ctx.fillStyle = state.integrity < 35 ? "#ff6d59" : "#cbb07e";
    ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(state.mode === "game" ? "CASING INTEGRITY" : "CASING STATUS", ix + iw, 16);

    roundRect(ix, iy, iw, ih, 8);
    ctx.fillStyle = "#0d1216";
    ctx.fill();
    ctx.strokeStyle = "rgba(214, 173, 108, 0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();

    const intFrac = state.mode === "game" ? clamp(state.integrity / 100, 0, 1) : 1;
    if (intFrac > 0.01) {
      const ig = ctx.createLinearGradient(ix, 0, ix + iw, 0);
      if (intFrac > 0.5) {
        ig.addColorStop(0, "#d6ad6c");
        ig.addColorStop(1, "#55d3a7");
      } else if (intFrac > 0.25) {
        ig.addColorStop(0, "#e26a3b");
        ig.addColorStop(1, "#f2b85c");
      } else {
        ig.addColorStop(0, "#b82d20");
        ig.addColorStop(1, "#ff6148");
      }
      roundRect(ix + 2, iy + 2, (iw - 4) * intFrac, ih - 4, 6);
      ctx.fillStyle = ig;
      ctx.fill();
    }
    ctx.textAlign = "center";
    ctx.fillStyle = "#f4ede0";
    ctx.font = "700 10px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText(state.mode === "game" ? `${Math.round(state.integrity)}%` : "NOMINAL", ix + iw / 2, iy + 11.5);

    ctx.textAlign = "right";
    ctx.fillStyle = "#8ea0ae";
    ctx.font = "600 10px ui-monospace, Menlo, Consolas, monospace";
    const statusRight = state.critical ? "BLEED STEAM [SPACE]!" : state.valveOpen ? "VALVE OPEN" : "VALVE SEALED";
    ctx.fillText(statusRight, ix + iw, 50);
  }

  function drawCopperPipe(points, width = 14) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Shadow
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y + 3);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y + 3);
    ctx.strokeStyle = "rgba(0,0,0,0.45)";
    ctx.lineWidth = width + 4;
    ctx.stroke();

    // Outer dark copper
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.strokeStyle = "#6c3920";
    ctx.lineWidth = width;
    ctx.stroke();

    // Mid warm copper
    ctx.strokeStyle = "#b5693f";
    ctx.lineWidth = width - 4;
    ctx.stroke();

    // Specular highlight
    ctx.strokeStyle = "rgba(255, 224, 178, 0.45)";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.restore();
  }

  function drawPipes() {
    // Left manifold: chamber -> left U-tube top
    const mainPts = [
      { x: UI.chamber.x + UI.chamber.w - 4, y: 342 },
      { x: 392, y: 342 },
      { x: 392, y: 152 },
      { x: UI.uTube.leftX, y: 152 },
      { x: UI.uTube.leftX, y: UI.uTube.topY + 4 },
    ];
    drawCopperPipe(mainPts, 15);

    // Animated pressure pulses moving from chamber to U-tube
    const pNorm = state.pressure / MAX_PSI;
    for (const pulse of pipePulses) {
      const seg = pulse.t;
      let px = 0;
      let py = 0;
      if (seg < 0.34) {
        const u = seg / 0.34;
        px = lerp(310, 392, u);
        py = 342;
      } else if (seg < 0.8) {
        const u = (seg - 0.34) / 0.46;
        px = 392;
        py = lerp(342, 152, u);
      } else {
        const u = (seg - 0.8) / 0.2;
        px = lerp(392, UI.uTube.leftX, u);
        py = 152;
      }
      ctx.fillStyle = state.critical
        ? `rgba(255, 110, 82, ${0.55 + pNorm * 0.4})`
        : `rgba(248, 212, 134, ${0.3 + pNorm * 0.5})`;
      ctx.beginPath();
      ctx.arc(px, py, 3.2 + pNorm * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Flange collars
    const drawFlange = (x, y, vertical = false) => {
      ctx.fillStyle = "#c99d59";
      if (vertical) {
        roundRect(x - 10, y - 4, 20, 8, 2);
      } else {
        roundRect(x - 4, y - 10, 8, 20, 2);
      }
      ctx.fill();
      ctx.strokeStyle = "#4d3519";
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    drawFlange(334, 342, false);
    drawFlange(392, 248, true);

    // Right branch pipe: U-tube atmosphere vent / gauge tap to right panel
    const gaugePts = [
      { x: 392, y: 196 },
      { x: 666, y: 196 },
    ];
    // Draw subtle background tap pipe behind U-tube frame
    drawCopperPipe(gaugePts, 10);

    // Relief valve pipe to right edge exhaust
    const ventPts = [
      { x: UI.valve.cx - 26, y: UI.valve.cy },
      { x: UI.valve.cx + 48, y: UI.valve.cy - 10 },
    ];
    drawCopperPipe(ventPts, 11);
  }

  // Dedicated 2D Geothermal Basin rendering helpers
  function drawBasinPlatforms() {
    const drawRockLedge = (x, y, w, h, topColor, bodyColor) => {
      ctx.fillStyle = bodyColor;
      ctx.beginPath();
      ctx.moveTo(x, y + h);
      ctx.lineTo(x + 6, y + 4);
      ctx.lineTo(x + w - 8, y);
      ctx.lineTo(x + w, y + h);
      ctx.closePath();
      ctx.fill();

      // Sun/magma-lit top crust
      ctx.fillStyle = topColor;
      ctx.beginPath();
      ctx.moveTo(x + 4, y + 6);
      ctx.lineTo(x + w - 6, y + 2);
      ctx.lineTo(x + w - 2, y + 8);
      ctx.lineTo(x + 2, y + 11);
      ctx.closePath();
      ctx.fill();
    };

    // Left & right stepped rocky platforms
    drawRockLedge(30, 174, 68, 30, "#9b876a", "#3d3129");
    drawRockLedge(94, 186, 44, 20, "#8f7b61", "#312823");
    drawRockLedge(248, 186, 48, 20, "#8f7b61", "#312823");
    drawRockLedge(290, 172, 64, 32, "#9b876a", "#3d3129");
  }

  function drawBasinWaterPools() {
    const pools = [
      { x: 36, y: 192, w: 72, h: 11, phase: 0.4 },
      { x: 266, y: 192, w: 78, h: 11, phase: 2.1 },
    ];

    for (const pool of pools) {
      // Glowing geothermal blue-teal pool surface
      const pg = ctx.createLinearGradient(pool.x, pool.y, pool.x + pool.w, pool.y);
      pg.addColorStop(0, "rgba(28, 128, 168, 0.92)");
      pg.addColorStop(0.5, "rgba(56, 204, 232, 0.95)");
      pg.addColorStop(1, "rgba(24, 112, 152, 0.92)");
      roundRect(pool.x, pool.y, pool.w, pool.h, 5);
      ctx.fillStyle = pg;
      ctx.fill();

      // Shimmering ripple line
      ctx.strokeStyle = "rgba(205, 248, 255, 0.55)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      const ry = pool.y + 4;
      for (let rx = pool.x + 4; rx < pool.x + pool.w - 4; rx += 6) {
        const wy = ry + Math.sin(rx * 0.25 + state.time * 4.2 + pool.phase) * 1.4;
        if (rx === pool.x + 4) ctx.moveTo(rx, wy);
        else ctx.lineTo(rx, wy);
      }
      ctx.stroke();

      // Animated bubbling water on pool surface
      for (let i = 0; i < 4; i++) {
        const cycle = (state.time * (1.2 + state.heat * 0.8) + i * 0.37 + pool.phase) % 1;
        const bx = pool.x + 12 + (i / 3) * (pool.w - 24) + Math.sin(state.time * 3 + i) * 3;
        const by = pool.y + 5 - cycle * 9;
        const br = 1.4 + Math.sin(cycle * Math.PI) * 2.4;
        ctx.fillStyle = `rgba(215, 250, 255, ${(1 - cycle) * 0.72})`;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function drawBasinSteamVents() {
    const vents = [
      { x: 64, y: 174, rate: 0.9, phase: 0.2 },
      { x: 122, y: 185, rate: 1.15, phase: 1.6 },
      { x: 266, y: 185, rate: 1.0, phase: 2.8 },
      { x: 322, y: 172, rate: 0.85, phase: 4.1 },
    ];

    for (const v of vents) {
      // Mineral-crusted vent cone
      ctx.fillStyle = "#5b4837";
      ctx.beginPath();
      ctx.moveTo(v.x - 9, v.y + 4);
      ctx.lineTo(v.x - 4, v.y - 5);
      ctx.lineTo(v.x + 4, v.y - 5);
      ctx.lineTo(v.x + 9, v.y + 4);
      ctx.closePath();
      ctx.fill();

      // Warm sulfur-orange vent rim
      ctx.fillStyle = "rgba(255, 168, 72, 0.78)";
      ctx.fillRect(v.x - 3.5, v.y - 5.5, 7, 2);

      // Animated rising steam clouds
      for (let i = 0; i < 4; i++) {
        const life = (state.time * v.rate * (0.45 + state.heat * 0.4) + i * 0.25 + v.phase) % 1;
        const cx = v.x + Math.sin(life * 5 + v.phase) * 7 + life * 6;
        const cy = v.y - 8 - life * 48;
        const r = 3.5 + life * 10;
        const alpha = (1 - life) * (0.28 + state.heat * 0.2);
        ctx.fillStyle = `rgba(218, 240, 248, ${alpha})`;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function drawBasinMiniGeysers() {
    const minis = [
      { x: 86, baseY: 176, phase: 0.5 },
      { x: 304, baseY: 174, phase: 3.1 },
    ];
    for (const g of minis) {
      const pulse = Math.max(0, Math.sin(state.time * 1.15 + g.phase));
      if (pulse < 0.15) continue;
      const h = 14 + pulse * 36;
      const grad = ctx.createLinearGradient(g.x, g.baseY, g.x, g.baseY - h);
      grad.addColorStop(0, "rgba(180, 238, 250, 0.55)");
      grad.addColorStop(1, "rgba(180, 238, 250, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(g.x - 4, g.baseY);
      ctx.quadraticCurveTo(g.x - 10, g.baseY - h * 0.6, g.x - 14, g.baseY - h);
      ctx.lineTo(g.x + 14, g.baseY - h);
      ctx.quadraticCurveTo(g.x + 10, g.baseY - h * 0.6, g.x + 4, g.baseY);
      ctx.closePath();
      ctx.fill();
    }
  }

  function drawGeyserPanel() {
    const px = 22;
    const py = 74;
    const pw = 340;
    const ph = 502;
    drawPanelFrame(px, py, pw, ph, "SUBTERRANEAN GEYSER CHAMBER");

    // Clip interior cutaway scene
    ctx.save();
    roundRect(px + 8, py + 32, pw - 16, ph - 40, 6);
    ctx.clip();

    // Twilight volcanic sky at top of panel
    const sky = ctx.createLinearGradient(0, py + 32, 0, 200);
    sky.addColorStop(0, "#10202b");
    sky.addColorStop(0.65, "#1f3542");
    sky.addColorStop(1, state.critical ? "#64332a" : "#3a4649");
    ctx.fillStyle = sky;
    ctx.fillRect(px + 8, py + 32, pw - 16, 104);

    // Distant volcanic ridge silhouette
    ctx.fillStyle = "#141f27";
    ctx.beginPath();
    ctx.moveTo(px + 8, 204);
    ctx.lineTo(74, 154);
    ctx.lineTo(132, 178);
    ctx.lineTo(192, 146);
    ctx.lineTo(258, 172);
    ctx.lineTo(318, 148);
    ctx.lineTo(px + pw - 8, 204);
    ctx.closePath();
    ctx.fill();

    // 2D Geothermal basin layers: background mini geysers, rocky platforms, steam vents, and bubbling water pools
    drawBasinMiniGeysers();
    drawBasinPlatforms();
    drawBasinSteamVents();
    drawBasinWaterPools();

    // Billowing steam particles rising behind/above collar
    for (const pt of steamParticles) {
      const t = pt.life / pt.maxLife;
      const alpha = (1 - t) * (pt.tint === "warm" ? 0.62 : 0.48);
      ctx.fillStyle = pt.tint === "warm"
        ? `rgba(255, ${Math.round(lerp(205, 110, t))}, ${Math.round(lerp(170, 90, t))}, ${alpha})`
        : `rgba(222, 236, 240, ${alpha})`;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subterranean basalt strata
    const rock = ctx.createLinearGradient(0, 198, 0, py + ph);
    rock.addColorStop(0, "#4c3e35");
    rock.addColorStop(0.22, "#352c27");
    rock.addColorStop(0.6, "#252020");
    rock.addColorStop(1, "#1e1210");
    ctx.fillStyle = rock;
    ctx.fillRect(px + 8, 198, pw - 16, ph - 124);

    // Horizontal mineral bands
    const bands = [
      { y: 214, h: 16, c: "rgba(182, 146, 108, 0.14)" },
      { y: 256, h: 20, c: "rgba(116, 140, 134, 0.11)" },
      { y: 318, h: 14, c: "rgba(168, 118, 86, 0.12)" },
      { y: 392, h: 24, c: "rgba(92, 82, 78, 0.2)" },
      { y: 454, h: 16, c: "rgba(214, 96, 48, 0.16)" },
    ];
    for (const b of bands) {
      ctx.fillStyle = b.c;
      ctx.fillRect(px + 8, b.y, pw - 16, b.h);
    }

    // Rock fracture lines (glow amber/crimson during magma surges!)
    const crackGlow = state.surgeState === "active"
      ? 0.55 + Math.sin(state.time * 10) * 0.35
      : state.surgeState === "warning"
        ? 0.3 + Math.sin(state.time * 7) * 0.25
        : 0;
    for (const cr of strataCracks) {
      ctx.beginPath();
      ctx.moveTo(cr.x1, cr.y1);
      ctx.lineTo(cr.x2, cr.y2);
      ctx.strokeStyle = crackGlow > 0
        ? `rgba(255, 118, 48, ${crackGlow})`
        : "rgba(0, 0, 0, 0.35)";
      ctx.lineWidth = crackGlow > 0 ? 2.6 : 1.5;
      ctx.stroke();
    }

    // Travertine surface mound
    const mound = ctx.createLinearGradient(0, 184, 0, 212);
    mound.addColorStop(0, "#b79e7c");
    mound.addColorStop(1, "#5c4a39");
    ctx.fillStyle = mound;
    ctx.beginPath();
    ctx.moveTo(px + 8, 206);
    ctx.quadraticCurveTo(106, 198, 148, 186);
    ctx.lineTo(236, 186);
    ctx.quadraticCurveTo(276, 198, px + pw - 8, 206);
    ctx.lineTo(px + pw - 8, 218);
    ctx.lineTo(px + 8, 218);
    ctx.closePath();
    ctx.fill();

    // Brass surface collar nozzle
    const collar = ctx.createLinearGradient(156, 178, 228, 178);
    collar.addColorStop(0, "#7b5225");
    collar.addColorStop(0.35, "#f0cf91");
    collar.addColorStop(0.7, "#b6803e");
    collar.addColorStop(1, "#623f1a");
    roundRect(156, 178, 72, 18, 4);
    ctx.fillStyle = collar;
    ctx.fill();
    ctx.strokeStyle = "#3a2410";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Inner dark throat
    ctx.fillStyle = state.eruptionTimer > 0 ? "#e8f8f5" : "#151a1e";
    roundRect(166, 181, 52, 6, 3);
    ctx.fill();

    // Vertical geyser conduit shaft
    const cGrad = ctx.createLinearGradient(164, 0, 220, 0);
    cGrad.addColorStop(0, "#10161c");
    cGrad.addColorStop(0.5, state.eruptionTimer > 0 ? "#5ad8c4" : "#22343f");
    cGrad.addColorStop(1, "#0d1216");
    ctx.fillStyle = cGrad;
    ctx.fillRect(164, 196, 56, 86);

    // Rising glow inside conduit during eruption
    if (state.eruptionTimer > 0) {
      ctx.fillStyle = `rgba(210, 250, 245, ${clamp(state.eruptionTimer * 0.45, 0, 0.72)})`;
      ctx.fillRect(172, 196, 40, 86);
    }

    // Chamber cutaway cavity
    const ch = UI.chamber;
    const pNorm = state.pressure / MAX_PSI;
    roundRect(ch.x, ch.y, ch.w, ch.h, 28);
    const vaporGrad = ctx.createLinearGradient(ch.x, ch.y, ch.x, ch.y + ch.h);
    vaporGrad.addColorStop(0, state.critical ? "#6d251d" : pNorm > 0.7 ? "#4d3124" : "#1a2f3b");
    vaporGrad.addColorStop(0.55, "#15232b");
    vaporGrad.addColorStop(1, "#0f191e");
    ctx.fillStyle = vaporGrad;
    ctx.fill();

    // Clip water & bubbles inside chamber
    ctx.save();
    roundRect(ch.x + 2, ch.y + 2, ch.w - 4, ch.h - 4, 26);
    ctx.clip();

    // Superheated water body with wavy animated surface
    const waterTop = getWaterTopY();
    const waveAmp = 2.5 + state.heat * 4.5 + pNorm * 3.5;
    const waterGrad = ctx.createLinearGradient(0, waterTop, 0, ch.y + ch.h);
    if (state.critical) {
      waterGrad.addColorStop(0, "#ff9961");
      waterGrad.addColorStop(0.45, "#b94635");
      waterGrad.addColorStop(1, "#5d1f19");
    } else {
      waterGrad.addColorStop(0, "#5ad1c1");
      waterGrad.addColorStop(0.35, "#267e82");
      waterGrad.addColorStop(1, "#123c45");
    }
    ctx.fillStyle = waterGrad;
    ctx.beginPath();
    ctx.moveTo(ch.x, ch.y + ch.h);
    for (let x = ch.x; x <= ch.x + ch.w; x += 8) {
      const y = waterTop + Math.sin(x * 0.065 + state.time * (5 + state.heat * 6)) * waveAmp;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(ch.x + ch.w, ch.y + ch.h);
    ctx.closePath();
    ctx.fill();

    // Boiling foam crest
    ctx.strokeStyle = state.critical ? "rgba(255, 224, 194, 0.85)" : "rgba(205, 250, 245, 0.7)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let x = ch.x; x <= ch.x + ch.w; x += 8) {
      const y = waterTop + Math.sin(x * 0.065 + state.time * (5 + state.heat * 6)) * waveAmp;
      if (x === ch.x) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Bubbles
    for (const b of bubbles) {
      ctx.strokeStyle = "rgba(230, 255, 250, 0.55)";
      ctx.fillStyle = "rgba(230, 255, 250, 0.16)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Subtle rising steam shimmer inside vapor headspace
    const vaporAlpha = 0.08 + pNorm * 0.22;
    ctx.strokeStyle = state.critical
      ? `rgba(255, 168, 120, ${vaporAlpha})`
      : `rgba(182, 234, 232, ${vaporAlpha})`;
    ctx.lineWidth = 2;
    for (let i = 0; i < 5; i++) {
      const lx = ch.x + 34 + i * 40;
      const shift = Math.sin(state.time * 4 + i * 1.4) * 5;
      ctx.beginPath();
      ctx.moveTo(lx + shift, waterTop - 6);
      ctx.quadraticCurveTo(lx - shift, waterTop - 28, lx + shift * 0.5, ch.y + 18);
      ctx.stroke();
    }

    ctx.restore();

    // Chamber riveted iron liner rim
    roundRect(ch.x, ch.y, ch.w, ch.h, 28);
    ctx.strokeStyle = state.critical ? "#e45c44" : "#8c693d";
    ctx.lineWidth = 4;
    ctx.stroke();

    // Telemetry tag inside chamber top
    const tempC = 100 + pNorm * 105 + state.heat * 18;
    ctx.fillStyle = "rgba(255, 245, 224, 0.85)";
    ctx.font = "700 12px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText(`STEAM ${tempC.toFixed(0)}°C`, ch.x + ch.w / 2, ch.y + 30);

    // Magma burner bed below chamber
    const magmaIntensity = clamp(state.heat + (state.surgeState === "active" ? 0.35 : 0), 0.12, 1.3);
    const bedGlow = ctx.createRadialGradient(192, 528, 14, 192, 528, 130);
    bedGlow.addColorStop(0, `rgba(255, 128, 42, ${0.45 * magmaIntensity})`);
    bedGlow.addColorStop(0.55, `rgba(214, 62, 26, ${0.26 * magmaIntensity})`);
    bedGlow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = bedGlow;
    ctx.fillRect(px + 8, 444, pw - 16, 126);

    // Magma floor mound
    const lava = ctx.createLinearGradient(0, 512, 0, 566);
    lava.addColorStop(0, `rgba(255, ${Math.round(lerp(110, 195, clamp(state.heat, 0, 1)))}, 62, 0.95)`);
    lava.addColorStop(0.5, "#b8361c");
    lava.addColorStop(1, "#45150e");
    ctx.fillStyle = lava;
    roundRect(66, 514, 252, 42, 14);
    ctx.fill();

    // Animated burner flame tongues
    const flameCount = 9;
    for (let i = 0; i < flameCount; i++) {
      const fx = 90 + i * 25.5;
      const flicker = Math.sin(state.time * 11 + i * 1.7) * 5;
      const fh = (12 + state.heat * 26 + (state.surgeState === "active" ? 12 : 0)) + flicker;
      const fg = ctx.createLinearGradient(fx, 516, fx, 516 - fh);
      fg.addColorStop(0, "rgba(255, 232, 138, 0.9)");
      fg.addColorStop(0.55, "rgba(255, 118, 38, 0.72)");
      fg.addColorStop(1, "rgba(255, 70, 20, 0)");
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.moveTo(fx - 10, 518);
      ctx.quadraticCurveTo(fx, 516 - fh * 1.15, fx + 10, 518);
      ctx.closePath();
      ctx.fill();
    }

    // Rising embers
    for (const em of embers) {
      ctx.fillStyle = `rgba(255, 210, 110, ${em.alpha * clamp(state.heat + 0.15, 0.2, 1)})`;
      ctx.beginPath();
      ctx.arc(em.x, em.y, em.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Heat readout label under magma bed
    ctx.fillStyle = "#f2cf91";
    ctx.font = "700 11px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText(`HEAT INPUT: ${Math.round(state.heat * 100)}%`, 192, 548);

    ctx.restore();
  }

  function drawManometerPanel() {
    const px = 382;
    const py = 74;
    const pw = 264;
    const ph = 502;
    drawPanelFrame(px, py, pw, ph, "U-TUBE MANOMETER");

    const ut = UI.uTube;
    const midX = (ut.leftX + ut.rightX) / 2;

    // Digital readout screen at top of panel
    roundRect(px + 42, py + 36, pw - 84, 38, 6);
    ctx.fillStyle = "#0b1115";
    ctx.fill();
    ctx.strokeStyle = state.critical ? "#ff5b45" : state.inZone ? "#49d6b3" : "rgba(214, 173, 108, 0.38)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = state.critical ? "#ff6d59" : state.inZone ? "#64f5cf" : "#f5d79b";
    ctx.font = "700 22px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText(`${state.pressure.toFixed(1)} PSI`, px + pw / 2, py + 63);

    // Highlighted target zone band along scale & right tube
    if (state.mode === "game" || state.phase === "title") {
      const yTop = psiToScaleY(state.targetCenter + state.targetHalfWidth);
      const yBot = psiToScaleY(state.targetCenter - state.targetHalfWidth);
      const bandH = Math.max(8, yBot - yTop);

      ctx.save();
      roundRect(midX - 28, yTop, ut.rightX - midX + 52, bandH, 6);
      ctx.fillStyle = state.inZone ? "rgba(73, 214, 179, 0.28)" : "rgba(73, 214, 179, 0.14)";
      ctx.fill();
      ctx.strokeStyle = state.inZone ? "#62f3ce" : "rgba(73, 214, 179, 0.72)";
      ctx.lineWidth = state.inZone ? 2 : 1.3;
      ctx.stroke();

      // Target arrow bracket
      ctx.fillStyle = "#62f3ce";
      ctx.beginPath();
      ctx.moveTo(ut.rightX + 26, (yTop + yBot) / 2);
      ctx.lineTo(ut.rightX + 36, (yTop + yBot) / 2 - 5);
      ctx.lineTo(ut.rightX + 36, (yTop + yBot) / 2 + 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Center etched scale plate
    ctx.strokeStyle = "rgba(232, 212, 176, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(midX, ut.scaleTop);
    ctx.lineTo(midX, ut.scaleBottom);
    ctx.stroke();

    for (let psi = 0; psi <= MAX_PSI; psi += 5) {
      const y = psiToScaleY(psi);
      const major = psi % 20 === 0;
      const tickW = major ? 10 : 5;
      ctx.strokeStyle = psi >= CRITICAL_PSI ? "rgba(255, 102, 82, 0.85)" : "rgba(232, 212, 176, 0.55)";
      ctx.lineWidth = major ? 1.6 : 1;
      ctx.beginPath();
      ctx.moveTo(midX - tickW, y);
      ctx.lineTo(midX + tickW, y);
      ctx.stroke();

      if (major) {
        ctx.fillStyle = psi >= CRITICAL_PSI ? "#ff826d" : "#c7b99e";
        ctx.font = "600 10px ui-monospace, Menlo, Consolas, monospace";
        ctx.textAlign = "center";
        ctx.fillText(String(psi), midX, y + 3.5);
      }
    }

    // Define U-Tube centerline path helper
    const traceUTubePath = () => {
      ctx.beginPath();
      ctx.moveTo(ut.leftX, ut.topY);
      ctx.lineTo(ut.leftX, ut.bendY);
      ctx.arc(midX, ut.bendY, ut.curveR, Math.PI, 0, true);
      ctx.lineTo(ut.rightX, ut.topY);
    };

    // Dark recessed glass backing
    ctx.save();
    ctx.lineCap = "butt";
    traceUTubePath();
    ctx.strokeStyle = "#0a1015";
    ctx.lineWidth = ut.tubeW + 8;
    ctx.stroke();

    // Inner hollow glass tint
    traceUTubePath();
    ctx.strokeStyle = "rgba(182, 224, 232, 0.14)";
    ctx.lineWidth = ut.tubeW;
    ctx.stroke();
    ctx.restore();

    // Dynamic manometer liquid levels (left drops as pressure pushes right arm UP)
    const rightY = psiToScaleY(state.displayPsi);
    const midY = (ut.scaleTop + ut.scaleBottom) / 2;
    const offset = midY - rightY;
    const leftY = clamp(midY + offset * 0.68, ut.topY + 12, ut.bendY - 8);

    // Clip to glass interior to draw mercury/thermal liquid cleanly
    ctx.save();
    traceUTubePath();
    ctx.lineWidth = ut.tubeW - 4;
    ctx.strokeStyle = "rgba(0,0,0,0)";
    // Fill U-tube liquid by clipping a shape spanning the tube width
    const liqGrad = ctx.createLinearGradient(0, rightY, 0, ut.bendY + ut.curveR);
    if (state.critical) {
      liqGrad.addColorStop(0, "#ff785a");
      liqGrad.addColorStop(0.45, "#e23d28");
      liqGrad.addColorStop(1, "#7d1912");
    } else if (state.inZone && state.mode === "game") {
      liqGrad.addColorStop(0, "#64f5cf");
      liqGrad.addColorStop(0.45, "#2db398");
      liqGrad.addColorStop(1, "#14574e");
    } else {
      liqGrad.addColorStop(0, "#f0a260");
      liqGrad.addColorStop(0.45, "#c95b32");
      liqGrad.addColorStop(1, "#6b2616");
    }

    // Left column liquid
    ctx.fillStyle = liqGrad;
    ctx.fillRect(ut.leftX - ut.innerR + 2, leftY, ut.tubeW - 4, ut.bendY - leftY + 2);
    // Right column liquid
    ctx.fillRect(ut.rightX - ut.innerR + 2, rightY, ut.tubeW - 4, ut.bendY - rightY + 2);
    // Bottom U-bend liquid
    ctx.beginPath();
    ctx.arc(midX, ut.bendY, ut.curveR, Math.PI, 0, true);
    ctx.strokeStyle = liqGrad;
    ctx.lineWidth = ut.tubeW - 4;
    ctx.stroke();

    // Bright curved menisci at top of each liquid column
    const drawMeniscus = (cx, y) => {
      ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
      ctx.beginPath();
      ctx.ellipse(cx, y + 1, ut.innerR - 3, 3.2, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    drawMeniscus(ut.leftX, leftY);
    drawMeniscus(ut.rightX, rightY);
    ctx.restore();

    // Glass wall specular highlights & subtle outer sheen
    ctx.save();
    ctx.strokeStyle = "rgba(220, 245, 252, 0.34)";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(ut.leftX - 8, ut.topY + 6);
    ctx.lineTo(ut.leftX - 8, ut.bendY);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(ut.rightX - 8, ut.topY + 6);
    ctx.lineTo(ut.rightX - 8, ut.bendY);
    ctx.stroke();

    // Crisp outer glass tube borders (left, right, and U-bend)
    ctx.strokeStyle = "rgba(235, 248, 255, 0.32)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ut.leftX - ut.innerR, ut.topY);
    ctx.lineTo(ut.leftX - ut.innerR, ut.bendY);
    ctx.arc(midX, ut.bendY, ut.curveR + ut.innerR, Math.PI, 0, true);
    ctx.lineTo(ut.rightX + ut.innerR, ut.topY);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(ut.leftX + ut.innerR, ut.topY);
    ctx.lineTo(ut.leftX + ut.innerR, ut.bendY);
    ctx.arc(midX, ut.bendY, ut.curveR - ut.innerR, Math.PI, 0, true);
    ctx.lineTo(ut.rightX - ut.innerR, ut.topY);
    ctx.stroke();
    ctx.restore();

    // Top brass end-caps
    const drawCap = (x, label) => {
      const capG = ctx.createLinearGradient(x - 19, 0, x + 19, 0);
      capG.addColorStop(0, "#754f22");
      capG.addColorStop(0.4, "#f0ce90");
      capG.addColorStop(1, "#6b471e");
      roundRect(x - 19, ut.topY - 12, 38, 16, 4);
      ctx.fillStyle = capG;
      ctx.fill();
      ctx.strokeStyle = "#3a250f";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#2c1c0b";
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(label, x, ut.topY - 1);
    };
    drawCap(ut.leftX, "INLET");
    drawCap(ut.rightX, "HEAD");

    // Redline marker across scale
    const critY = psiToScaleY(CRITICAL_PSI);
    ctx.strokeStyle = "rgba(255, 86, 66, 0.85)";
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(ut.leftX - 20, critY);
    ctx.lineTo(ut.rightX + 20, critY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Status plaque under U-tube
    ctx.fillStyle = "#b9a684";
    ctx.font = "600 10px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    const diffCm = ((state.displayPsi / MAX_PSI) * 184).toFixed(1);
    const deltaSign = state.pressureDiff >= 0 ? "+" : "";
    ctx.fillText(`Δh ${diffCm} cmHg  ·  ΔP ${deltaSign}${state.pressureDiff.toFixed(1)} PSI`, midX, 558);

    // Equalization success indicator pill on the manometer panel
    if (state.equalized && state.phase === "playing") {
      roundRect(px + 66, py + 79, pw - 132, 20, 10);
      ctx.fillStyle = "rgba(46, 184, 152, 0.24)";
      ctx.fill();
      ctx.strokeStyle = "#64f5cf";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = "#7afad8";
      ctx.font = "700 10px ui-monospace, Menlo, Consolas, monospace";
      ctx.textAlign = "center";
      ctx.fillText("EQUALIZED ✓", px + pw / 2, py + 93);
    }
  }

  function drawDialAndControlsPanel() {
    // Top Dial Panel
    drawPanelFrame(664, 74, 314, 258, "ANALOG PRESSURE DIAL");

    const { cx, cy, r } = UI.dial;

    // Brass bezel ring
    const bezel = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    bezel.addColorStop(0, "#f2cf91");
    bezel.addColorStop(0.5, "#9c6d33");
    bezel.addColorStop(1, "#513514");
    ctx.fillStyle = bezel;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 9, 0, Math.PI * 2);
    ctx.fill();

    // Ivory-enamel dark slate face
    const face = ctx.createRadialGradient(cx, cy - 18, 8, cx, cy, r);
    face.addColorStop(0, "#24303a");
    face.addColorStop(1, "#10161c");
    ctx.fillStyle = face;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // Arc mapping: 0 PSI = 135 deg, 120 PSI = 405 deg
    const startAng = Math.PI * 0.75;
    const sweepAng = Math.PI * 1.5;
    const psiToAng = (psi) => startAng + (clamp(psi, 0, MAX_PSI) / MAX_PSI) * sweepAng;

    const drawArcBand = (p1, p2, color, width = 9) => {
      ctx.beginPath();
      ctx.arc(cx, cy, r - 14, psiToAng(p1), psiToAng(p2));
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = "butt";
      ctx.stroke();
    };

    drawArcBand(0, 82, "rgba(116, 168, 182, 0.35)");
    drawArcBand(82, CRITICAL_PSI, "rgba(242, 184, 78, 0.55)");
    drawArcBand(CRITICAL_PSI, MAX_PSI, "rgba(242, 76, 56, 0.85)");

    // Dynamic green target arc overlay
    if (state.mode === "game" || state.phase === "title") {
      drawArcBand(
        state.targetCenter - state.targetHalfWidth,
        state.targetCenter + state.targetHalfWidth,
        state.inZone ? "#64f5cf" : "#3cc4a4",
        11
      );
    }

    // Dial tick marks & numbers
    for (let psi = 0; psi <= MAX_PSI; psi += 10) {
      const a = psiToAng(psi);
      const major = psi % 20 === 0;
      const r1 = r - (major ? 22 : 17);
      const r2 = r - 8;
      ctx.strokeStyle = psi >= CRITICAL_PSI ? "#ff6d59" : "#ead8b6";
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      ctx.stroke();

      if (major) {
        ctx.fillStyle = psi >= CRITICAL_PSI ? "#ff8b78" : "#d8ccb6";
        ctx.font = "700 11px ui-monospace, Menlo, Consolas, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const nr = r - 35;
        ctx.fillText(String(psi), cx + Math.cos(a) * nr, cy + Math.sin(a) * nr);
      }
    }
    ctx.textBaseline = "alphabetic";

    // Center unit label
    ctx.fillStyle = "#8ea0ae";
    ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("PSI / kPa", cx, cy + 32);

    // Needle
    const na = psiToAng(state.needlePsi);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(na);
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = 5;
    ctx.fillStyle = state.critical ? "#ff5c47" : "#f2cf91";
    ctx.beginPath();
    ctx.moveTo(-16, -3.5);
    ctx.lineTo(r - 16, -1.2);
    ctx.lineTo(r - 12, 0);
    ctx.lineTo(r - 16, 1.2);
    ctx.lineTo(-16, 3.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Pivot brass cap
    const cap = ctx.createRadialGradient(cx - 2, cy - 2, 1, cx, cy, 11);
    cap.addColorStop(0, "#ffe4ad");
    cap.addColorStop(1, "#6b481e");
    ctx.fillStyle = cap;
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fill();

    // Glass glare highlight
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2, Math.PI * 1.08, Math.PI * 1.92);
    ctx.quadraticCurveTo(cx, cy - 10, cx + Math.cos(Math.PI * 1.08) * (r - 2), cy + Math.sin(Math.PI * 1.08) * (r - 2));
    ctx.fill();

    // Mini kPa & temp readouts below dial
    const kpa = (state.pressure * 6.89476).toFixed(0);
    const tempC = state.temperature.toFixed(0);
    const phaseTag = state.ambientPhase === "expansion" ? "EXP" : "CON";
    ctx.fillStyle = "#b8c7d1";
    ctx.font = "600 10.5px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText(`${kpa} kPa | ${tempC}°C | ${phaseTag} ${Math.ceil(state.ambientCycleTimer)}s`, cx, 287);

    // Bottom Control Console Panel
    drawPanelFrame(664, 344, 314, 232, "STATION CONTROLS");

    // 1. Heat Throttle Lever
    const ht = UI.heatTrack;
    ctx.fillStyle = "#cbb07e";
    ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("HEAT THROTTLE", ht.x + ht.w / 2, ht.y - 10);

    // Track recess
    roundRect(ht.x, ht.y, ht.w, ht.h, 9);
    ctx.fillStyle = "#0b1014";
    ctx.fill();
    ctx.strokeStyle = input.hover === "heat" || input.draggingHeat ? "#f2cf91" : "rgba(214, 173, 108, 0.35)";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Glowing heat fill inside track
    const fillH = Math.max(0, (ht.h - 4) * state.heat);
    if (fillH > 2) {
      const hg = ctx.createLinearGradient(0, ht.y + ht.h, 0, ht.y);
      hg.addColorStop(0, "#6c361d");
      hg.addColorStop(0.55, "#e06d2e");
      hg.addColorStop(1, "#ffca64");
      roundRect(ht.x + 2, ht.y + ht.h - 2 - fillH, ht.w - 4, fillH, 7);
      ctx.fillStyle = hg;
      ctx.fill();
    }

    // Handle knob
    const knobY = ht.y + (1 - state.heat) * ht.h;
    const knobG = ctx.createLinearGradient(ht.x - 24, knobY - 12, ht.x + ht.w + 24, knobY + 12);
    knobG.addColorStop(0, "#f2cf91");
    knobG.addColorStop(0.5, "#be8642");
    knobG.addColorStop(1, "#6b471e");
    roundRect(ht.x - 20, knobY - 11, ht.w + 40, 22, 6);
    ctx.fillStyle = knobG;
    ctx.fill();
    ctx.strokeStyle = "#31200d";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#221609";
    ctx.font = "700 10px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText(`${Math.round(state.heat * 100)}%`, ht.x + ht.w / 2, knobY + 3.5);

    ctx.fillStyle = "#8ea0ae";
    ctx.font = "600 9.5px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText("[W / S]", ht.x + ht.w / 2, ht.y + ht.h + 24);

    // 2. Steam Relief Valve Handwheel
    const v = UI.valve;
    ctx.fillStyle = "#cbb07e";
    ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("RELIEF VALVE", v.cx, v.cy - v.r - 14);

    // Steam particles coming out of the right nozzle
    for (const vp of valveParticles) {
      const a = 1 - vp.life / vp.maxLife;
      ctx.fillStyle = `rgba(225, 245, 248, ${a * 0.65})`;
      ctx.beginPath();
      ctx.arc(vp.x, vp.y, vp.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active glow behind wheel
    if (state.valveOpen || state.critical) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(v.cx, v.cy, v.r + 6, 0, Math.PI * 2);
      ctx.strokeStyle = state.valveOpen ? "rgba(73, 214, 179, 0.75)" : "rgba(255, 92, 68, 0.7)";
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();
    }

    // Rotating spoked handwheel
    ctx.save();
    ctx.translate(v.cx, v.cy);
    ctx.rotate(state.valveAngle);

    // Outer wheel rim
    ctx.strokeStyle = input.hover === "valve" || state.valveOpen ? "#ff775c" : "#cf4934";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(0, 0, v.r - 8, 0, Math.PI * 2);
    ctx.stroke();

    // Inner specular highlight ring
    ctx.strokeStyle = "rgba(255, 215, 200, 0.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, v.r - 10, 0, Math.PI * 2);
    ctx.stroke();

    // 4 spokes
    ctx.strokeStyle = "#b53e2b";
    ctx.lineWidth = 7;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * (v.r - 10), Math.sin(a) * (v.r - 10));
      ctx.stroke();
    }

    // Center brass nut
    ctx.fillStyle = "#f2cf91";
    ctx.beginPath();
    ctx.arc(0, 0, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#4d3315";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = state.valveOpen ? "#64f5cf" : "#8ea0ae";
    ctx.font = "600 9.5px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText(state.valveOpen ? "VENTING!" : "HOLD [SPACE]", v.cx, v.cy + v.r + 14);

    // 3. Eruption / Emergency Purge button
    const eb = UI.eruptBtn;
    const ready = state.mode === "lab" || state.purgeCooldown <= 0;
    roundRect(eb.x, eb.y, eb.w, eb.h, 7);
    const eGrad = ctx.createLinearGradient(0, eb.y, 0, eb.y + eb.h);
    if (ready) {
      eGrad.addColorStop(0, input.hover === "erupt" ? "#f2c672" : "#d9a44f");
      eGrad.addColorStop(1, "#8c5f24");
    } else {
      eGrad.addColorStop(0, "#2c343d");
      eGrad.addColorStop(1, "#1e242b");
    }
    ctx.fillStyle = eGrad;
    ctx.fill();
    ctx.strokeStyle = ready ? "#ffe0a3" : "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = ready ? "#1a1106" : "#82919e";
    ctx.font = "700 11px 'Segoe UI', system-ui, sans-serif";
    const btnText = state.mode === "lab"
      ? "ERUPT GEYSER [E]"
      : ready
        ? "PURGE VENT [E]"
        : `COOLDOWN ${Math.ceil(state.purgeCooldown)}s`;
    ctx.fillText(btnText, eb.x + eb.w / 2, eb.y + 22);
  }

  function drawLinkedTanks() {
    const activeCount = getActiveTankCount();
    const y = 294;
    const gap = 10;
    const tw = activeCount === 1 ? 180 : 88;
    const th = 26;
    const totalW = activeCount * tw + (activeCount - 1) * gap;
    const startX = 821 - totalW / 2;

    for (let i = 0; i < activeCount; i++) {
      const tank = state.tanks[i];
      const shakeX = tank.shake ? (Math.random() - 0.5) * tank.shake * 2 : 0;
      const shakeY = tank.shake ? (Math.random() - 0.5) * tank.shake * 1.5 : 0;
      const tx = startX + i * (tw + gap) + shakeX;
      const ty = y + shakeY;

      const isCrit = tank.status === "critical";
      const isWarn = tank.status === "warning";
      const borderCol = isCrit ? "#ff5b45" : isWarn ? "#ffb838" : "rgba(46, 184, 255, 0.45)";
      const fillCol = isCrit ? "#ff5b45" : isWarn ? "#ff9b30" : "#2eb8ff";

      // Linking manifold pipe between tanks
      if (i < activeCount - 1) {
        ctx.fillStyle = "#8a5a33";
        ctx.fillRect(tx + tw, ty + th / 2 - 2, gap, 4);
      }

      // Tank body
      roundRect(tx, ty, tw, th, 6);
      ctx.fillStyle = "#0b1118";
      ctx.fill();
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = isCrit ? 1.8 : 1.2;
      ctx.stroke();

      // Liquid/pressure fill inside tank
      const frac = clamp(tank.pressure / MAX_PSI, 0, 1);
      if (frac > 0.02) {
        roundRect(tx + 2, ty + 2, (tw - 4) * frac, th - 4, 4);
        ctx.fillStyle = fillCol;
        ctx.globalAlpha = 0.65;
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Safety limit tick line
      const limitX = tx + 2 + (tw - 4) * clamp((tank.safetyLimit || SAFE_MAX_PSI) / MAX_PSI, 0, 1);
      ctx.strokeStyle = "rgba(255, 209, 71, 0.85)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(limitX, ty + 2);
      ctx.lineTo(limitX, ty + th - 2);
      ctx.stroke();

      // Warning indicator LED lamp
      ctx.fillStyle = isCrit ? "#ff4733" : isWarn ? "#ffd147" : "#45e0b8";
      ctx.beginPath();
      ctx.arc(tx + 10, ty + th / 2, 3, 0, Math.PI * 2);
      ctx.fill();

      // Tank ID & PSI readout (plus independent vent key hint on Level 2+)
      ctx.fillStyle = "#f4f7fb";
      ctx.font = "700 9.5px ui-monospace, Menlo, Consolas, monospace";
      ctx.textAlign = "right";
      const ventHint = activeCount >= 2 && i === 0 ? "[Q] " : activeCount >= 2 && i === 1 ? "[D] " : activeCount >= 3 && i === 2 ? "[F] " : "";
      ctx.fillText(`${ventHint}${tank.id} ${Math.round(tank.pressure)}`, tx + tw - 6, ty + 16.5);

      // Steam leakage puffs when warning or critical
      if (isWarn || isCrit) {
        const puffCount = isCrit ? 3 : 1;
        for (let p = 0; p < puffCount; p++) {
          const life = (state.time * (isCrit ? 2.4 : 1.4) + p * 0.35 + i * 0.7) % 1;
          const px = tx + tw / 2 + (p - 1) * 14 + Math.sin(life * 6 + i) * 4;
          const py = ty - 2 - life * (isCrit ? 24 : 14);
          ctx.fillStyle = isCrit
            ? `rgba(255, 210, 195, ${(1 - life) * 0.75})`
            : `rgba(220, 240, 250, ${(1 - life) * 0.5})`;
          ctx.beginPath();
          ctx.arc(px, py, 2.5 + life * 5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  function drawBanner() {
    if (state.bannerTimer <= 0 || !state.bannerText) return;
    const alpha = Math.min(1, state.bannerTimer * 2);
    ctx.save();
    ctx.globalAlpha = alpha;
    const bw = 320;
    const bh = 32;
    const bx = 500 - bw / 2;
    const by = 68;
    roundRect(bx, by, bw, bh, 16);
    const colorMap = {
      teal: { bg: "rgba(18, 48, 48, 0.92)", border: "#49d6b3", text: "#7afad8" },
      amber: { bg: "rgba(56, 36, 16, 0.92)", border: "#f2b85c", text: "#ffd88f" },
      danger: { bg: "rgba(66, 20, 16, 0.94)", border: "#ff6650", text: "#ff9b8c" },
    };
    const tone = colorMap[state.bannerTone] || colorMap.teal;
    ctx.fillStyle = tone.bg;
    ctx.fill();
    ctx.strokeStyle = tone.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = tone.text;
    ctx.font = "700 12px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(state.bannerText, 500, by + 20.5);
    ctx.restore();
  }

  function drawCanvasButton(rect, label, isHover) {
    roundRect(rect.x, rect.y, rect.w, rect.h, 10);
    const g = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.h);
    g.addColorStop(0, isHover ? "#ffe0a3" : "#e2b66c");
    g.addColorStop(1, isHover ? "#c48d3e" : "#9c6c2d");
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "#fff1cf";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#191107";
    ctx.font = "800 15px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(label, rect.x + rect.w / 2, rect.y + rect.h / 2 + 5.5);
  }

  function drawOverlay() {
    if (state.phase === "playing") return;

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 16, 0.62)";
    ctx.fillRect(0, 58, WIDTH, HEIGHT - 58);

    // Center dialog plaque
    const cw = 480;
    const cx = (WIDTH - cw) / 2;

    if (state.phase === "title" && state.mode === "game") {
      roundRect(cx, 178, cw, 260, 14);
      ctx.fillStyle = "rgba(21, 29, 36, 0.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(214, 173, 108, 0.6)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = "#f2cf91";
      ctx.font = "800 32px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("GEYSER MANOMETER", 500, 232);

      ctx.fillStyle = "#49d6b3";
      ctx.font = "700 12px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText("PRESSURE STABILIZATION SHIFT", 500, 256);

      ctx.fillStyle = "#cad5de";
      ctx.font = "400 14px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("Balance burner heat and the steam relief valve to keep", 500, 292);
      ctx.fillText("the mercury column inside the glowing target band.", 500, 314);
      ctx.fillStyle = "#95a7b6";
      ctx.font = "600 12px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText(`BEST SCORE: ${state.bestScore}`, 500, 340);

      drawCanvasButton(UI.startBtn, "START SHIFT", input.hover === "start");
    } else if (state.phase === "paused") {
      roundRect(cx, 212, cw, 198, 14);
      ctx.fillStyle = "rgba(21, 29, 36, 0.95)";
      ctx.fill();
      ctx.strokeStyle = "rgba(214, 173, 108, 0.55)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = "#f2cf91";
      ctx.font = "800 28px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("STATION PAUSED", 500, 274);
      ctx.fillStyle = "#9db0be";
      ctx.font = "500 13px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("Press P or click Resume to continue monitoring.", 500, 304);

      drawCanvasButton(UI.resumeBtn, "RESUME", input.hover === "resume");
    } else if (state.phase === "win") {
      roundRect(cx, 172, cw, 298, 14);
      ctx.fillStyle = "rgba(12, 32, 36, 0.95)";
      ctx.fill();
      ctx.strokeStyle = "rgba(73, 214, 179, 0.8)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = "#64f5cf";
      ctx.font = "800 30px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("STATION STABILIZED!", 500, 228);

      ctx.fillStyle = "#ffd147";
      ctx.font = "700 13px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText(`COMPLETED ALL ${state.maxLevel} LEVELS`, 500, 256);

      const stats = [
        { label: "FINAL SCORE", val: String(Math.floor(state.score)) },
        { label: "BEST", val: String(state.bestScore) },
        { label: "TIME", val: `${state.timer.toFixed(1)}s` },
      ];
      stats.forEach((s, idx) => {
        const sx = cx + 96 + idx * 144;
        ctx.fillStyle = "#99abb8";
        ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(s.label, sx, 308);
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 22px ui-monospace, Menlo, Consolas, monospace";
        ctx.fillText(s.val, sx, 336);
      });

      drawCanvasButton(UI.retryBtn, "PLAY AGAIN", input.hover === "retry");
    } else if (state.phase === "gameover") {
      roundRect(cx, 172, cw, 298, 14);
      ctx.fillStyle = "rgba(32, 18, 16, 0.95)";
      ctx.fill();
      ctx.strokeStyle = "rgba(242, 92, 70, 0.72)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = "#ff7661";
      ctx.font = "800 32px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("CASING BLOWOUT!", 500, 228);

      ctx.fillStyle = "#f2cf91";
      ctx.font = "700 13px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText(`REACHED SHIFT ${state.shift}`, 500, 256);

      // Summary stats row
      const stats = [
        { label: "SCORE", val: String(Math.floor(state.score)) },
        { label: "BEST", val: String(state.bestScore) },
        { label: "SYNC TIME", val: `${state.inZoneTime.toFixed(1)}s` },
      ];
      stats.forEach((s, idx) => {
        const sx = cx + 96 + idx * 144;
        ctx.fillStyle = "#99abb8";
        ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(s.label, sx, 308);
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 22px ui-monospace, Menlo, Consolas, monospace";
        ctx.fillText(s.val, sx, 336);
      });

      drawCanvasButton(UI.retryBtn, "PLAY AGAIN", input.hover === "retry");
    }

    ctx.restore();
  }

  function render() {
    ctx.save();

    // Subtle camera shake when critical or erupting
    if (state.shake > 0.2) {
      const sx = (Math.random() - 0.5) * state.shake;
      const sy = (Math.random() - 0.5) * state.shake;
      ctx.translate(sx, sy);
    }

    drawBackground();
    drawTopHUD();
    drawPipes();
    drawGeyserPanel();
    drawManometerPanel();
    drawDialAndControlsPanel();
    drawLinkedTanks();
    drawBanner();
    drawOverlay();

    ctx.restore();
  }

  function syncHudRibbon() {
    if (hudLevel) {
      hudLevel.textContent = state.mode === "lab" ? "LAB" : String(state.shift).padStart(2, "0");
    }
    if (hudLevelBar) {
      const pct = state.mode === "lab" ? Math.round((state.pressure / MAX_PSI) * 100) : Math.round(clamp(state.surveyProgress, 0, 100));
      hudLevelBar.style.width = `${pct}%`;
    }
    if (hudLevelStatus) {
      hudLevelStatus.textContent = state.mode === "lab"
        ? "SANDBOX TELEMETRY"
        : state.phase === "gameover"
          ? "CASING BLOWOUT"
          : state.phase === "win"
            ? "ALL LEVELS COMPLETE!"
            : state.phase === "paused"
              ? "PAUSED"
              : state.critical
                ? "WARNING: HOLD [SPACE] TO VENT STEAM!"
                : state.inZone
                  ? "GREAT! HOLD STEADY TO COMPLETE LEVEL"
                  : state.level === 1
                    ? "GOAL: KEEP COLUMN IN GREEN BAND → UNLOCK LVL 2"
                    : `GOAL: BALANCE ${getActiveTankCount()} TANKS & HOLD SYNC`;
    }
    if (hudModeTag) {
      hudModeTag.textContent = state.mode === "lab" ? "SANDBOX" : "SHIFT";
    }
  }

  // Main animation loop with delta-time clamping
  let lastTime = performance.now();
  function loop(now) {
    const dt = clamp((now - lastTime) / 1000, 0, 0.05);
    lastTime = now;
    update(dt);
    render();
    syncHudRibbon();
    requestAnimationFrame(loop);
  }

  // Boot
  syncLevelSelectLocks();
  initGame();
  requestAnimationFrame(loop);
})();
