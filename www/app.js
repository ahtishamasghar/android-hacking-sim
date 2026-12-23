const INTERMEDIATE_MAP = {
  "1-3": 2, "3-1": 2,
  "4-6": 5, "6-4": 5,
  "7-9": 8, "9-7": 8,
  "1-7": 4, "7-1": 4,
  "2-8": 5, "8-2": 5,
  "3-9": 6, "9-3": 6,
  "1-9": 5, "9-1": 5,
  "3-7": 5, "7-3": 5
};

const state = {
  locked: true,
  lockStage: "auth",
  screen: "lock-screen",
  navHistory: [],
  mode: "pin", // "pin" or "pattern"
  pinLength: 4, // 4 or 6
  targetPin: "0429",
  targetPattern: [1, 2, 5, 8],
  enteredPin: "",
  enteredPattern: [],
  timerEnabled: true,
  wrongAttempts: 0,
  lockoutStep: 0,
  lockoutUntil: 0,
  attackRunning: false,
  attackTimer: null,
  attemptCount: 0,
  currentCandidate: ""
};

const LIGHT_SCREENS = new Set([
  "settings-screen",
  "pin4-screen",
  "pin6-screen",
  "pattern-screen",
  "about-phone-screen"
]);

let toastTimeout = null;

function showToast(msg) {
  const el = document.getElementById("toast-banner");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    el.classList.remove("show");
  }, 1800);
}

function getRemainingLockoutSec() {
  const remMs = Math.max(0, state.lockoutUntil - Date.now());
  return Math.max(1, Math.ceil(remMs / 1000));
}

function loadSavedConfig() {
  try {
    let raw = "";
    if (window.AndroidBridge && typeof window.AndroidBridge.getStoredConfig === "function") {
      raw = window.AndroidBridge.getStoredConfig() || "";
    }
    if (!raw) raw = localStorage.getItem("android_shell_config") || "";
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.mode === "pin" || parsed.mode === "pattern") state.mode = parsed.mode;
      if (parsed.pinLength === 4 || parsed.pinLength === 6) state.pinLength = parsed.pinLength;
      if (typeof parsed.pin === "string" && parsed.pin.length) state.targetPin = parsed.pin;
      if (Array.isArray(parsed.pattern) && parsed.pattern.length) state.targetPattern = parsed.pattern;
      if (typeof parsed.timerEnabled === "boolean") state.timerEnabled = parsed.timerEnabled;
    }
  } catch (_) {}
}

function saveConfig() {
  const payload = {
    mode: state.mode,
    pinLength: state.pinLength,
    pin: state.targetPin,
    pattern: state.targetPattern,
    timerEnabled: state.timerEnabled
  };
  try {
    localStorage.setItem("android_shell_config", JSON.stringify(payload));
    if (window.AndroidBridge && typeof window.AndroidBridge.setStoredConfig === "function") {
      window.AndroidBridge.setStoredConfig(JSON.stringify(payload));
    }
  } catch (_) {}
  updateLockSubtitles();
}

function updateLockSubtitles() {
  const p4 = document.getElementById("sub-pin4");
  const p6 = document.getElementById("sub-pin6");
  const pat = document.getElementById("sub-pattern");
  if (p4) p4.textContent = state.mode === "pin" && state.pinLength === 4 ? "Active" : "Set 4-digit unlock PIN";
  if (p6) p6.textContent = state.mode === "pin" && state.pinLength === 6 ? "Active" : "Set 6-digit unlock PIN";
  if (pat) pat.textContent = state.mode === "pattern" ? "Active" : "3×3 connected pattern";
}

function setTimerEnabled(enabled) {
  state.timerEnabled = Boolean(enabled);
  if (!state.timerEnabled) {
    state.lockoutUntil = 0;
    clearLockoutCountdown();
  }
  saveConfig();
  syncNativeStatus();
}

function isTimerBlocked() {
  if (!state.timerEnabled) return false;
  return Date.now() < state.lockoutUntil;
}

function setLockMsg(text) {
  const el = document.getElementById("lock-status-msg");
  if (el) el.textContent = text;
}

let lockoutCountdownTimer = null;

function clearLockoutCountdown() {
  if (lockoutCountdownTimer) {
    clearInterval(lockoutCountdownTimer);
    lockoutCountdownTimer = null;
  }
}

function startLockoutCountdown() {
  clearLockoutCountdown();
  const tick = () => {
    if (!state.locked || !isTimerBlocked()) {
      clearLockoutCountdown();
      if (state.locked && !state.attackRunning) {
        setLockMsg(state.mode === "pattern" ? "Draw pattern" : `Enter ${state.pinLength}-digit PIN`);
      }
      syncNativeStatus();
      return;
    }
    setLockMsg(`Too many attempts (${getRemainingLockoutSec()}s)`);
  };
  tick();
  lockoutCountdownTimer = setInterval(tick, 1000);
}

function recordWrongAttempt(defaultLabel) {
  state.wrongAttempts += 1;
  if (state.timerEnabled && state.wrongAttempts % 5 === 0) {
    const sec = 15 * Math.pow(2, state.lockoutStep);
    state.lockoutStep += 1;
    state.lockoutUntil = Date.now() + sec * 1000;
    startLockoutCountdown();
    syncNativeStatus();
    return;
  }
  setLockMsg(defaultLabel);
  syncNativeStatus();
}

function renderPinDots() {
  const wrap = document.getElementById("pin-dots");
  if (!wrap) return;
  wrap.innerHTML = "";
  for (let i = 0; i < state.pinLength; i++) {
    const dot = document.createElement("span");
    dot.className = "dot" + (i < state.enteredPin.length ? " filled" : "");
    wrap.appendChild(dot);
  }
}

function applyActiveAuthMode() {
  const pinWrap = document.getElementById("pin-container");
  const patWrap = document.getElementById("pattern-container");
  if (state.mode === "pattern") {
    if (pinWrap) pinWrap.classList.remove("active");
    if (patWrap) patWrap.classList.add("active");
    if (!state.attackRunning && !isTimerBlocked()) {
      setLockMsg("Draw pattern");
    }
  } else {
    if (patWrap) patWrap.classList.remove("active");
    if (pinWrap) pinWrap.classList.add("active");
    renderPinDots();
    if (!state.attackRunning && !isTimerBlocked()) {
      setLockMsg(`Enter ${state.pinLength}-digit PIN`);
    }
  }
}

function verifyPin() {
  const expected =
    state.targetPin.length === state.pinLength
      ? state.targetPin
      : state.targetPin.slice(0, state.pinLength).padStart(state.pinLength, "0");

  if (state.enteredPin === expected) {
    unlockDevice();
  } else {
    const dots = document.getElementById("pin-dots");
    if (dots) {
      dots.classList.remove("shake");
      void dots.offsetWidth;
      dots.classList.add("shake");
    }
    recordWrongAttempt("Incorrect PIN");
    state.enteredPin = "";
    renderPinDots();
    setTimeout(() => {
      if (!state.attackRunning && !isTimerBlocked()) {
        setLockMsg(`Enter ${state.pinLength}-digit PIN`);
      }
    }, 350);
  }
}

function pressDigit(digit) {
  if (!state.locked || state.attackRunning) return;
  state.mode = "pin";
  if (isTimerBlocked()) {
    setLockMsg(`Too many attempts (${getRemainingLockoutSec()}s)`);
    return;
  }
  if (!digit || state.enteredPin.length >= state.pinLength) return;
  state.enteredPin += String(digit);
  renderPinDots();
  if (state.enteredPin.length === state.pinLength) {
    verifyPin();
  }
}

function syncShellAndStatusChrome(screenId) {
  const shell = document.getElementById("device-shell");
  const statusBar = document.getElementById("status-bar");
  const statusClock = document.getElementById("status-clock");
  const wifiLeft = document.getElementById("status-wifi-left");
  const wifiRight = document.getElementById("status-wifi-right");
  const navBar = document.getElementById("nav-bar");

  if (shell) {
    shell.classList.remove("lock-stage-clock", "lock-stage-auth", "unlocked");
    if (state.locked) {
      shell.classList.add("lock-stage-auth");
    } else {
      shell.classList.add("unlocked");
    }
  }

  const isLight = !state.locked && LIGHT_SCREENS.has(screenId);
  if (statusBar) {
    statusBar.classList.toggle("light-bar-status", isLight);
    statusBar.classList.toggle("dark-bar", !isLight);
  }

  if (wifiLeft) wifiLeft.classList.remove("hidden");
  if (wifiRight) wifiRight.classList.add("hidden");

  if (state.locked) {
    if (statusClock) statusClock.classList.add("hidden");
    if (navBar) navBar.classList.add("hidden");
  } else {
    if (statusClock) statusClock.classList.remove("hidden");
    if (navBar) {
      navBar.classList.remove("hidden");
      navBar.classList.toggle("light-nav", isLight);
      navBar.classList.toggle("dark-nav", !isLight);
    }
  }
}

function showScreen(screenId, pushHistory = true) {
  if (state.locked && screenId !== "lock-screen") {
    screenId = "lock-screen";
  }
  if (
    !pushHistory &&
    state.screen &&
    state.screen !== screenId &&
    !state.locked &&
    screenId !== "home-screen"
  ) {
    // keep stack clean
  }
  if (pushHistory && !state.locked && state.screen && state.screen !== screenId) {
    state.navHistory.push(state.screen);
  }

  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.remove("active");
    el.classList.remove("has-nav");
  });

  const target = document.getElementById(screenId);
  if (target) {
    target.classList.add("active");
    if (!state.locked) {
      target.classList.add("has-nav");
    }
  }
  state.screen = screenId;

  if (screenId === "about-phone-screen") {
    renderAboutPhone();
  } else if (screenId === "home-screen") {
    buildAnalogTicks();
    updateClocks();
  }

  syncShellAndStatusChrome(screenId);
  syncNativeStatus();
}

function getPatternCoords(nodeNum, spacing = 100, offset = 50) {
  const idx = nodeNum - 1;
  const col = idx % 3;
  const row = Math.floor(idx / 3);
  return { x: offset + col * spacing, y: offset + row * spacing };
}

function appendGeometricNodes(seq, nodeId) {
  const out = seq.slice();
  if (out.length > 0) {
    const prev = out[out.length - 1];
    const mid = INTERMEDIATE_MAP[`${prev}-${nodeId}`];
    if (mid && !out.includes(mid)) {
      out.push(mid);
    }
  }
  if (!out.includes(nodeId)) {
    out.push(nodeId);
  }
  return out;
}

function buildLockPatternSvg() {
  const g = document.getElementById("pattern-nodes");
  if (!g) return;
  g.innerHTML = "";
  for (let n = 1; n <= 9; n++) {
    const { x, y } = getPatternCoords(n, 100, 50);
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.setAttribute("class", "pattern-node");
    group.dataset.node = String(n);

    const ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    ring.setAttribute("class", "pattern-node-ring");
    ring.setAttribute("cx", x);
    ring.setAttribute("cy", y);
    ring.setAttribute("r", "24");

    const core = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    core.setAttribute("class", "pattern-node-core");
    core.setAttribute("cx", x);
    core.setAttribute("cy", y);
    core.setAttribute("r", "6.5");

    group.appendChild(ring);
    group.appendChild(core);
    g.appendChild(group);
  }

  const svg = document.getElementById("pattern-svg");
  if (!svg) return;
  let dragging = false;

  function clientToSvg(clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) * 300) / rect.width,
      y: ((clientY - rect.top) * 300) / rect.height
    };
  }

  function hitTestNode(pt, radius = 40) {
    for (let n = 1; n <= 9; n++) {
      const c = getPatternCoords(n, 100, 50);
      if (Math.hypot(pt.x - c.x, pt.y - c.y) <= radius) return n;
    }
    return null;
  }

  svg.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (!state.locked || state.attackRunning || isTimerBlocked()) return;
    state.mode = "pattern";
    try { svg.setPointerCapture(e.pointerId); } catch (_) {}
    dragging = true;
    state.enteredPattern = [];
    const pt = clientToSvg(e.clientX, e.clientY);
    const hit = hitTestNode(pt);
    if (hit) state.enteredPattern = appendGeometricNodes([], hit);
    renderLockPattern(pt);
  });

  svg.addEventListener("pointermove", (e) => {
    e.preventDefault();
    if (!dragging || state.attackRunning) return;
    const pt = clientToSvg(e.clientX, e.clientY);
    const hit = hitTestNode(pt);
    if (hit) {
      state.enteredPattern = appendGeometricNodes(state.enteredPattern, hit);
    }
    renderLockPattern(pt);
  });

  function finishDrag(e) {
    if (!dragging) return;
    dragging = false;
    try { svg.releasePointerCapture(e.pointerId); } catch (_) {}
    renderLockPattern(null);
    if (state.enteredPattern.length > 0) {
      verifyPattern(state.enteredPattern);
    }
  }

  svg.addEventListener("pointerup", finishDrag);
  svg.addEventListener("pointercancel", finishDrag);
}

function renderLockPattern(livePointerPt = null) {
  document.querySelectorAll(".pattern-node").forEach((nodeEl) => {
    const n = Number(nodeEl.dataset.node);
    nodeEl.classList.toggle("pattern-node-active", state.enteredPattern.includes(n));
  });

  const pts = state.enteredPattern.map((n) => {
    const { x, y } = getPatternCoords(n, 100, 50);
    return `${x},${y}`;
  });
  if (livePointerPt && state.enteredPattern.length > 0) {
    pts.push(`${livePointerPt.x.toFixed(1)},${livePointerPt.y.toFixed(1)}`);
  }
  const lineEl = document.getElementById("pattern-line");
  if (lineEl) lineEl.setAttribute("points", pts.join(" "));
}

function verifyPattern(candidateArr) {
  const match =
    candidateArr.length === state.targetPattern.length &&
    candidateArr.every((v, i) => v === state.targetPattern[i]);

  if (match) {
    unlockDevice();
  } else {
    recordWrongAttempt("Incorrect pattern");
    setTimeout(() => {
      state.enteredPattern = [];
      renderLockPattern(null);
      if (!state.attackRunning && !isTimerBlocked()) {
        setLockMsg("Draw pattern");
      }
    }, 320);
  }
}

function unlockDevice() {
  stopAttack();
  state.locked = false;
  state.lockStage = "auth";
  state.enteredPin = "";
  state.enteredPattern = [];
  state.navHistory = [];
  state.wrongAttempts = 0;
  state.lockoutStep = 0;
  state.lockoutUntil = 0;
  clearLockoutCountdown();
  renderPinDots();
  renderLockPattern(null);
  showScreen("home-screen", false);
}

function lockDevice() {
  stopAttack();
  state.locked = true;
  state.lockStage = "auth";
  state.enteredPin = "";
  state.enteredPattern = [];
  state.navHistory = [];
  const clockStage = document.getElementById("lock-clock-stage");
  const authStage = document.getElementById("lock-auth-stage");
  if (clockStage) clockStage.classList.remove("hidden");
  if (authStage) authStage.classList.remove("hidden");
  const navBar = document.getElementById("nav-bar");
  if (navBar) navBar.classList.add("hidden");
  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.remove("active");
    el.classList.remove("has-nav");
  });
  const lockEl = document.getElementById("lock-screen");
  if (lockEl) lockEl.classList.add("active");
  state.screen = "lock-screen";
  applyActiveAuthMode();
  syncShellAndStatusChrome("lock-screen");
  syncNativeStatus();
}

const CUSTOM_PATTERN_LIST = [
  // --- 6-node patterns (10) ---
  [1, 2, 3, 6, 5, 4],
  [1, 4, 7, 8, 9, 6],
  [1, 2, 5, 8, 9, 6],
  [3, 2, 1, 4, 5, 6],
  [7, 4, 1, 2, 3, 6],
  [9, 8, 7, 4, 5, 6],
  [1, 5, 9, 8, 7, 4],
  [2, 5, 8, 7, 4, 1],
  [3, 6, 9, 8, 5, 2],
  [4, 5, 6, 9, 8, 7],

  // --- 7-node patterns (10) ---
  [1, 2, 3, 6, 5, 4, 7],
  [1, 4, 7, 8, 9, 6, 5],
  [3, 2, 1, 4, 5, 6, 9],
  [7, 4, 1, 2, 3, 6, 9],
  [9, 8, 7, 4, 5, 6, 3],
  [1, 2, 5, 8, 7, 4, 9],
  [1, 5, 9, 6, 3, 2, 4],
  [7, 5, 3, 6, 9, 8, 4],
  [2, 1, 4, 5, 6, 9, 8],
  [3, 6, 9, 8, 7, 4, 5],

  // --- 8-node patterns (10) ---
  [1, 2, 3, 6, 5, 4, 7, 8],
  [1, 4, 7, 8, 9, 6, 5, 2],
  [3, 2, 1, 4, 5, 6, 9, 8],
  [7, 4, 1, 2, 3, 6, 9, 8],
  [9, 8, 7, 4, 5, 6, 3, 2],
  [1, 2, 5, 8, 9, 6, 3, 4],
  [1, 5, 9, 8, 7, 4, 2, 3],
  [7, 8, 9, 6, 5, 4, 1, 2],
  [3, 6, 9, 8, 5, 2, 1, 4],
  [2, 3, 6, 5, 4, 7, 8, 9],

  // --- 9-node patterns (10, yours at the very end) ---
  [1, 2, 3, 6, 5, 4, 7, 8, 9],
  [1, 4, 7, 8, 5, 2, 3, 6, 9],
  [3, 2, 1, 4, 5, 6, 9, 8, 7],
  [7, 4, 1, 2, 5, 8, 9, 6, 3],
  [9, 8, 7, 4, 1, 2, 3, 6, 5],
  [1, 2, 3, 6, 9, 8, 7, 4, 5],
  [7, 8, 9, 6, 3, 2, 1, 4, 5],
  [3, 6, 9, 8, 7, 4, 1, 2, 5],
  [1, 5, 9, 6, 3, 2, 4, 7, 8],
  [7, 4, 8, 6, 9, 5, 2, 3, 1]
];
function generatePatternCandidates() {
  const results = [];
  const visited = new Array(10).fill(false);

  function backtrack(path, maxLen) {
    if (results.length >= 4000) return;
    if (path.length >= 4) results.push([...path]);
    if (path.length === maxLen) return;
    const cur = path[path.length - 1];
    for (let n = 1; n <= 9; n++) {
      if (visited[n]) continue;
      const mid = INTERMEDIATE_MAP[`${cur}-${n}`];
      if (mid && !visited[mid]) continue;
      visited[n] = true;
      path.push(n);
      backtrack(path, maxLen);
      path.pop();
      visited[n] = false;
    }
  }

  for (let start = 1; start <= 9; start++) {
    visited[start] = true;
    backtrack([start], 5);
    visited[start] = false;
    if (results.length >= 4000) break;
  }

  for (const pat of CUSTOM_PATTERN_LIST) {
    results.push([...pat]);
  }
  return results;
}

function syncNativeStatus() {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.updateStatus === "function") {
      window.AndroidBridge.updateStatus(JSON.stringify(getAttackStatus()));
    }
  } catch (_) {}
}

function startAttack(options = {}) {
  if (!state.locked) {
    showToast("Device is already unlocked");
    syncNativeStatus();
    return;
  }
  stopAttack();
  state.lockStage = "auth";
  applyActiveAuthMode();

  state.attackRunning = true;
  state.attemptCount = 0;

  const delayMs = Number(options.delayMs) || 30;

  if (state.mode === "pin") {
    const maxVal = Math.pow(10, state.pinLength) - 1;
    let idx = 0;
    state.attackTimer = setInterval(() => {
      if (!state.attackRunning || idx > maxVal) {
        stopAttack();
        return;
      }
      if (isTimerBlocked()) {
        setLockMsg(`Too many attempts (${getRemainingLockoutSec()}s)`);
        syncNativeStatus();
        return;
      }
      const candidate = String(idx).padStart(state.pinLength, "0");
      idx++;
      state.attemptCount++;
      state.currentCandidate = candidate;
      state.enteredPin = candidate;
      renderPinDots();
      setLockMsg(`Trying ${candidate}`);
      syncNativeStatus();

      if (candidate === state.targetPin) {
        unlockDevice();
      } else {
        recordWrongAttempt(`Trying ${candidate}`);
      }
    }, delayMs);
  } else {
    const candidates = generatePatternCandidates();
    let idx = 0;
    state.attackTimer = setInterval(() => {
      if (!state.attackRunning || idx >= candidates.length) {
        stopAttack();
        return;
      }
      if (isTimerBlocked()) {
        setLockMsg(`Too many attempts (${getRemainingLockoutSec()}s)`);
        syncNativeStatus();
        return;
      }
      const candidate = candidates[idx++];
      state.attemptCount++;
      state.currentCandidate = candidate.join("-");
      state.enteredPattern = candidate;
      renderLockPattern(null);
      setLockMsg(`Trying ${candidate.join("-")}`);
      syncNativeStatus();

      const matched =
        candidate.length === state.targetPattern.length &&
        candidate.every((v, i) => v === state.targetPattern[i]);
      if (matched) {
        unlockDevice();
      } else {
        recordWrongAttempt(`Trying ${candidate.join("-")}`);
      }
    }, Math.max(delayMs, 60));
  }
  syncNativeStatus();
}

function stopAttack() {
  state.attackRunning = false;
  if (state.attackTimer) {
    clearInterval(state.attackTimer);
    state.attackTimer = null;
  }
  syncNativeStatus();
}

function getAttackStatus() {
  return {
    locked: state.locked,
    lockStage: state.lockStage,
    screen: state.screen,
    mode: state.mode,
    pinLength: state.pinLength,
    timerEnabled: state.timerEnabled,
    attackRunning: state.attackRunning,
    attemptCount: state.attemptCount,
    currentCandidate: state.currentCandidate
  };
}

function buildAnalogTicks() {
  const ticksG = document.getElementById("analog-ticks");
  if (!ticksG) return;
  ticksG.innerHTML = "";
  for (let i = 0; i < 12; i++) {
    const angle = (i * 30 * Math.PI) / 180;
    const inner = i % 3 === 0 ? 52 : 56;
    const outer = 61;
    const x1 = 70 + inner * Math.sin(angle);
    const y1 = 70 - inner * Math.cos(angle);
    const x2 = 70 + outer * Math.sin(angle);
    const y2 = 70 - outer * Math.cos(angle);
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("class", "analog-tick");
    line.setAttribute("x1", x1.toFixed(1));
    line.setAttribute("y1", y1.toFixed(1));
    line.setAttribute("x2", x2.toFixed(1));
    line.setAttribute("y2", y2.toFixed(1));
    ticksG.appendChild(line);
  }
}

function updateClocks() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const timeStr = `${hh}:${mm}`;
  const dateStr = now.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric"
  });

  const lockClock = document.getElementById("lock-clock");
  const lockDate = document.getElementById("lock-date");
  const homeDate = document.getElementById("home-date");
  const statusClock = document.getElementById("status-clock");

  if (lockClock) lockClock.textContent = timeStr;
  if (lockDate) lockDate.textContent = dateStr;
  if (homeDate) homeDate.textContent = dateStr;
  if (statusClock) statusClock.textContent = timeStr;

  const sec = now.getSeconds() + now.getMilliseconds() / 1000;
  const min = now.getMinutes() + sec / 60;
  const hr = (now.getHours() % 12) + min / 60;

  const secHand = document.getElementById("analog-second");
  const minHand = document.getElementById("analog-minute");
  const hrHand = document.getElementById("analog-hour");

  if (secHand) {
    secHand.removeAttribute("transform");
    secHand.style.transform = `rotate(${(sec * 6).toFixed(1)}deg)`;
  }
  if (minHand) {
    minHand.removeAttribute("transform");
    minHand.style.transform = `rotate(${(min * 6).toFixed(1)}deg)`;
  }
  if (hrHand) {
    hrHand.removeAttribute("transform");
    hrHand.style.transform = `rotate(${(hr * 30).toFixed(1)}deg)`;
  }
}

function initPatternPicker() {
  const pickerG = document.getElementById("picker-pattern-nodes");
  const pickerSvg = document.getElementById("picker-pattern-svg");
  const pickerLine = document.getElementById("picker-pattern-line");
  const preview = document.getElementById("pattern-preview-label");
  const feedback = document.getElementById("pattern-feedback");
  if (!pickerG || !pickerSvg || !pickerLine) return;

  let picked = [...state.targetPattern];

  for (let n = 1; n <= 9; n++) {
    const { x, y } = getPatternCoords(n, 75, 45);
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.setAttribute("class", "picker-node");
    group.dataset.node = String(n);

    const ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    ring.setAttribute("class", "picker-node-ring");
    ring.setAttribute("cx", x);
    ring.setAttribute("cy", y);
    ring.setAttribute("r", "18");

    const core = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    core.setAttribute("class", "picker-node-core");
    core.setAttribute("cx", x);
    core.setAttribute("cy", y);
    core.setAttribute("r", "5");

    group.appendChild(ring);
    group.appendChild(core);
    pickerG.appendChild(group);
  }

  function renderPicker(livePt = null) {
    pickerG.querySelectorAll(".picker-node").forEach((el) => {
      const n = Number(el.dataset.node);
      el.classList.toggle("picker-node-active", picked.includes(n));
    });
    const pts = picked.map((n) => {
      const { x, y } = getPatternCoords(n, 75, 45);
      return `${x},${y}`;
    });
    if (livePt && picked.length > 0) {
      pts.push(`${livePt.x.toFixed(1)},${livePt.y.toFixed(1)}`);
    }
    pickerLine.setAttribute("points", pts.join(" "));
    if (preview) {
      preview.textContent = picked.length ? `Selected: ${picked.join(" → ")}` : "Selected: —";
    }
  }

  let pickerDragging = false;
  function toPickerSvg(clientX, clientY) {
    const rect = pickerSvg.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) * 240) / rect.width,
      y: ((clientY - rect.top) * 240) / rect.height
    };
  }
  function hitPicker(pt) {
    for (let n = 1; n <= 9; n++) {
      const c = getPatternCoords(n, 75, 45);
      if (Math.hypot(pt.x - c.x, pt.y - c.y) <= 28) return n;
    }
    return null;
  }

  pickerSvg.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    try { pickerSvg.setPointerCapture(e.pointerId); } catch (_) {}
    pickerDragging = true;
    picked = [];
    const pt = toPickerSvg(e.clientX, e.clientY);
    const hit = hitPicker(pt);
    if (hit) picked = appendGeometricNodes([], hit);
    renderPicker(pt);
  });

  pickerSvg.addEventListener("pointermove", (e) => {
    e.preventDefault();
    if (!pickerDragging) return;
    const pt = toPickerSvg(e.clientX, e.clientY);
    const hit = hitPicker(pt);
    if (hit) picked = appendGeometricNodes(picked, hit);
    renderPicker(pt);
  });

  function endPickerDrag(e) {
    if (!pickerDragging) return;
    pickerDragging = false;
    try { pickerSvg.releasePointerCapture(e.pointerId); } catch (_) {}
    renderPicker(null);
  }
  pickerSvg.addEventListener("pointerup", endPickerDrag);
  pickerSvg.addEventListener("pointercancel", endPickerDrag);

  document.getElementById("clear-picker-btn")?.addEventListener("click", () => {
    picked = [];
    if (feedback) feedback.textContent = "";
    renderPicker(null);
  });

  document.getElementById("save-pattern-btn")?.addEventListener("click", () => {
    if (!feedback) return;
    if (picked.length < 4) {
      feedback.style.color = "#dc2626";
      feedback.textContent = "Connect at least 4 nodes.";
      return;
    }
    state.mode = "pattern";
    state.targetPattern = [...picked];
    saveConfig();
    applyActiveAuthMode();
    feedback.style.color = "#16a34a";
    feedback.textContent = "Pattern lock saved.";
  });

  renderPicker(null);
}

function renderAboutPhone() {
  const container = document.getElementById("about-details");
  if (!container) return;
  let nativeInfo = {};
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.getDeviceInfo === "function") {
      nativeInfo = JSON.parse(window.AndroidBridge.getDeviceInfo());
    }
  } catch (_) {}

  const rows = [
    ["Device name", nativeInfo.deviceName || "Huawei Y9s"],
    ["Model", nativeInfo.model || "STK-L21"],
    ["Android version", nativeInfo.androidVersion || "10"],
    ["Security patch", nativeInfo.securityPatch || "2020-05-01"],
    ["IP address", nativeInfo.ipAddress || "192.168.43.1"],
    ["Build number", nativeInfo.buildNumber || navigator.userAgent]
  ];

  container.innerHTML = rows
    .map(
      ([label, value]) =>
        `<div class="info-row"><span class="label">${label}</span><span class="value">${value}</span></div>`
    )
    .join("");
}

document.querySelectorAll("#keypad .key[data-digit]").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    pressDigit(btn.dataset.digit);
  });
});

document.getElementById("emergency-btn")?.addEventListener("click", (e) => {
  e.preventDefault();
});

document.getElementById("pin-right-btn")?.addEventListener("click", () => {
  if (state.attackRunning) return;
  if (state.enteredPin.length > 0) {
    state.enteredPin = state.enteredPin.slice(0, -1);
    renderPinDots();
  }
});

document.getElementById("google-search-bar")?.addEventListener("click", () => {
  showToast("Google Search unavailable");
});

document.querySelectorAll(".app-tile[data-app]").forEach((tile) => {
  tile.addEventListener("click", () => showToast(`${tile.dataset.app} is unavailable`));
});

document.getElementById("open-settings-tile")?.addEventListener("click", () => showScreen("settings-screen"));
document.getElementById("open-about-shortcut-tile")?.addEventListener("click", () => showScreen("about-phone-screen"));
document.getElementById("home-lock-tile")?.addEventListener("click", () => lockDevice());

document.querySelectorAll(".disabled-row").forEach((row) => {
  row.addEventListener("click", () => showToast(`${row.dataset.row} is managed by system`));
});

document.getElementById("open-pin4-row")?.addEventListener("click", () => {
  const fb = document.getElementById("pin4-feedback");
  if (fb) fb.textContent = "";
  showScreen("pin4-screen");
});
document.getElementById("open-pin6-row")?.addEventListener("click", () => {
  const fb = document.getElementById("pin6-feedback");
  if (fb) fb.textContent = "";
  showScreen("pin6-screen");
});
document.getElementById("open-pattern-row")?.addEventListener("click", () => {
  const fb = document.getElementById("pattern-feedback");
  if (fb) fb.textContent = "";
  showScreen("pattern-screen");
});
document.getElementById("open-about-phone-row")?.addEventListener("click", () => showScreen("about-phone-screen"));

document.getElementById("save-pin4-btn")?.addEventListener("click", () => {
  const p1 = document.getElementById("pin4-input")?.value.trim() || "";
  const p2 = document.getElementById("pin4-confirm")?.value.trim() || "";
  const fb = document.getElementById("pin4-feedback");
  if (!fb) return;
  if (!/^\d{4}$/.test(p1)) {
    fb.style.color = "#dc2626";
    fb.textContent = "PIN must be exactly 4 digits.";
    return;
  }
  if (p1 !== p2) {
    fb.style.color = "#dc2626";
    fb.textContent = "PINs do not match.";
    return;
  }
  state.mode = "pin";
  state.pinLength = 4;
  state.targetPin = p1;
  document.getElementById("pin4-input").value = "";
  document.getElementById("pin4-confirm").value = "";
  saveConfig();
  applyActiveAuthMode();
  fb.style.color = "#16a34a";
  fb.textContent = "4-digit PIN saved.";
});

document.getElementById("save-pin6-btn")?.addEventListener("click", () => {
  const p1 = document.getElementById("pin6-input")?.value.trim() || "";
  const p2 = document.getElementById("pin6-confirm")?.value.trim() || "";
  const fb = document.getElementById("pin6-feedback");
  if (!fb) return;
  if (!/^\d{6}$/.test(p1)) {
    fb.style.color = "#dc2626";
    fb.textContent = "PIN must be exactly 6 digits.";
    return;
  }
  if (p1 !== p2) {
    fb.style.color = "#dc2626";
    fb.textContent = "PINs do not match.";
    return;
  }
  state.mode = "pin";
  state.pinLength = 6;
  state.targetPin = p1;
  document.getElementById("pin6-input").value = "";
  document.getElementById("pin6-confirm").value = "";
  saveConfig();
  applyActiveAuthMode();
  fb.style.color = "#16a34a";
  fb.textContent = "6-digit PIN saved.";
});

document.getElementById("settings-back-btn")?.addEventListener("click", () => showScreen("home-screen", false));
document.getElementById("pin4-back-btn")?.addEventListener("click", () => showScreen("settings-screen", false));
document.getElementById("pin6-back-btn")?.addEventListener("click", () => showScreen("settings-screen", false));
document.getElementById("pattern-back-btn")?.addEventListener("click", () => showScreen("settings-screen", false));
document.getElementById("about-back-btn")?.addEventListener("click", () => {
  if (state.navHistory.length > 0) {
    const prev = state.navHistory.pop();
    showScreen(prev, false);
  } else {
    showScreen("home-screen", false);
  }
});

document.getElementById("nav-home")?.addEventListener("click", () => {
  if (!state.locked) {
    state.navHistory = [];
    showScreen("home-screen", false);
  }
});

document.getElementById("nav-back")?.addEventListener("click", () => {
  if (!state.locked && state.navHistory.length > 0) {
    const prev = state.navHistory.pop();
    showScreen(prev, false);
  }
});

document.getElementById("nav-recents")?.addEventListener("click", () => {
  if (!state.locked) showToast("No recent tasks");
});

window.startAttack = startAttack;
window.stopAttack = stopAttack;
window.lockDevice = lockDevice;
window.unlockDevice = unlockDevice;
window.getAttackStatus = getAttackStatus;
window.setTimerEnabled = setTimerEnabled;

loadSavedConfig();
buildAnalogTicks();
buildLockPatternSvg();
initPatternPicker();
updateLockSubtitles();
updateClocks();
setInterval(updateClocks, 1000);
applyActiveAuthMode();
syncShellAndStatusChrome("lock-screen");
syncNativeStatus();

document.querySelectorAll(".nav-btn, .back-arrow-btn").forEach((btn) => {
  btn.addEventListener("click", () => btn.blur());
  btn.addEventListener("pointerdown", () => {
    btn.classList.add("pressing");
    const rect = btn.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 0.6;
    const ripple = document.createElement("span");
    ripple.className = "touch-ripple";
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${(rect.width - size) / 2}px`;
    ripple.style.top = `${(rect.height - size) / 2}px`;
    btn.appendChild(ripple);
    setTimeout(() => ripple.remove(), 400);
  });
  const release = () => {
    btn.classList.remove("pressing");
    btn.blur();
  };
  btn.addEventListener("pointerup", release);
  btn.addEventListener("pointercancel", release);
  btn.addEventListener("pointerleave", release);
});
