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
  lockStage: "clock", // "clock" or "auth"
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
  "change-password-screen",
  "about-phone-screen"
]);

function loadSavedConfig() {
  try {
    let raw = "";
    if (window.AndroidBridge && typeof window.AndroidBridge.getStoredConfig === "function") {
      raw = window.AndroidBridge.getStoredConfig() || "";
    }
    if (!raw) raw = localStorage.getItem("android_shell_config") || "";
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.mode) state.mode = parsed.mode;
      if (parsed.pinLength === 4 || parsed.pinLength === 6) state.pinLength = parsed.pinLength;
      if (parsed.pin) state.targetPin = parsed.pin;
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
  updateLockSubtitle();
}

function updateLockSubtitle() {
  const el = document.getElementById("current-lock-subtitle");
  if (el) {
    el.textContent = state.mode === "pin"
      ? `Current: ${state.pinLength}-digit PIN`
      : "Current: 3×3 Pattern";
  }
  const tEl = document.getElementById("timer-status-subtitle");
  if (tEl) {
    tEl.textContent = state.timerEnabled
      ? "Enabled (15s → 30s → 60s → 120s)"
      : "Disabled (no-timer)";
  }
}

function setTimerEnabled(enabled) {
  state.timerEnabled = Boolean(enabled);
  if (!state.timerEnabled) {
    state.lockoutUntil = 0;
  }
  saveConfig();
  syncNativeStatus();
}

function isTimerBlocked() {
  if (!state.timerEnabled || state.attackRunning) return false;
  return Date.now() < state.lockoutUntil;
}

function getRemainingLockoutSec() {
  if (!isTimerBlocked()) return 0;
  return Math.max(1, Math.ceil((state.lockoutUntil - Date.now()) / 1000));
}

function buildAnalogTicks() {
  const g = document.getElementById("analog-ticks");
  if (!g || g.children.length > 0) return;
  for (let i = 0; i < 12; i++) {
    const rad = (i * 30 * Math.PI) / 180;
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", (70 + 52 * Math.cos(rad)).toFixed(1));
    line.setAttribute("y1", (70 + 52 * Math.sin(rad)).toFixed(1));
    line.setAttribute("x2", (70 + 59 * Math.cos(rad)).toFixed(1));
    line.setAttribute("y2", (70 + 59 * Math.sin(rad)).toFixed(1));
    line.setAttribute("class", "analog-tick");
    g.appendChild(line);
  }
}

function setAnalogHand(id, deg, len) {
  const el = document.getElementById(id);
  if (!el) return;
  const rad = ((deg - 90) * Math.PI) / 180;
  el.setAttribute("x2", (70 + len * Math.cos(rad)).toFixed(1));
  el.setAttribute("y2", (70 + len * Math.sin(rad)).toFixed(1));
}

function updateClocks() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const timeStr = `${hh}:${mm}`;
  const dateStr = now.toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric"
  });

  document.getElementById("status-clock").textContent = timeStr;
  document.getElementById("lock-clock").textContent = timeStr;
  document.getElementById("lock-date").textContent = dateStr;

  const homeDate = document.getElementById("home-date");
  if (homeDate) homeDate.textContent = dateStr;

  const secs = now.getSeconds();
  const mins = now.getMinutes() + secs / 60;
  const hrs = (now.getHours() % 12) + mins / 60;
  setAnalogHand("analog-hour", hrs * 30, 28);
  setAnalogHand("analog-minute", mins * 6, 42);
  setAnalogHand("analog-second", secs * 6, 48);

  if (state.locked && state.lockStage === "auth" && isTimerBlocked()) {
    document.getElementById("lock-status-msg").textContent = `Too many attempts (${getRemainingLockoutSec()}s)`;
  }
}

function syncShellAndStatusChrome(screenId) {
  const shell = document.getElementById("device-shell");
  const isLight = LIGHT_SCREENS.has(screenId);
  const statusBar = document.getElementById("status-bar");
  statusBar.classList.toggle("light-bar-status", isLight);
  statusBar.classList.toggle("dark-bar", !isLight);

  const wifiLeft = document.getElementById("status-wifi-left");
  const wifiRight = document.getElementById("status-wifi-right");
  const alarmEl = document.getElementById("status-alarm");
  const statusClock = document.getElementById("status-clock");

  if (state.locked) {
    shell.classList.remove("unlocked");
    shell.classList.toggle("lock-stage-clock", state.lockStage === "clock");
    shell.classList.toggle("lock-stage-auth", state.lockStage === "auth");
    if (wifiLeft) wifiLeft.classList.remove("hidden");
    if (wifiRight) wifiRight.classList.add("hidden");
    if (alarmEl) alarmEl.classList.remove("hidden");
    if (statusClock) statusClock.classList.add("hidden");
  } else {
    shell.classList.add("unlocked");
    shell.classList.remove("lock-stage-clock", "lock-stage-auth");
    if (wifiLeft) wifiLeft.classList.add("hidden");
    if (wifiRight) wifiRight.classList.remove("hidden");
    if (alarmEl) alarmEl.classList.add("hidden");
    if (statusClock) statusClock.classList.remove("hidden");
  }

  const navBar = document.getElementById("nav-bar");
  navBar.classList.toggle("hidden", state.locked);
  navBar.classList.toggle("light-nav", isLight);
  navBar.classList.toggle("dark-nav", !isLight);
}

function setLockStage(stage) {
  state.lockStage = stage;
  const clockStage = document.getElementById("lock-clock-stage");
  const authStage = document.getElementById("lock-auth-stage");
  if (clockStage) clockStage.classList.toggle("hidden", stage !== "clock");
  if (authStage) authStage.classList.toggle("hidden", stage !== "auth");
  if (stage === "auth") {
    applyActiveAuthMode();
  }
  syncShellAndStatusChrome("lock-screen");
  syncNativeStatus();
}

function showScreen(screenId, pushHistory = true) {
  if (pushHistory && state.screen !== screenId && state.screen !== "lock-screen") {
    state.navHistory.push(state.screen);
  }
  state.screen = screenId;

  document.querySelectorAll(".screen").forEach((el) => {
    el.classList.remove("active");
    el.classList.toggle("has-nav", !state.locked);
  });

  const targetEl = document.getElementById(screenId);
  if (targetEl) targetEl.classList.add("active");

  syncShellAndStatusChrome(screenId);

  if (screenId === "about-phone-screen") {
    renderAboutPhone();
  }
  if (screenId === "settings-screen") {
    updateLockSubtitle();
  }
  syncNativeStatus();
}

function showToast(msg) {
  const toast = document.getElementById("toast-banner");
  toast.textContent = msg;
  toast.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.remove("show"), 1600);
}

function renderPinDots() {
  const dotsWrap = document.getElementById("pin-dots");
  dotsWrap.innerHTML = "";
  for (let i = 0; i < state.pinLength; i++) {
    const dot = document.createElement("span");
    dot.className = "dot" + (i < state.enteredPin.length ? " filled" : "");
    dotsWrap.appendChild(dot);
  }
  const rightBtn = document.getElementById("pin-right-btn");
  if (rightBtn) {
    rightBtn.textContent = state.enteredPin.length > 0 ? "Delete" : "Back";
  }
}

function applyActiveAuthMode() {
  state.enteredPin = "";
  state.enteredPattern = [];
  renderPinDots();
  renderLockPattern(null);

  document.getElementById("pin-container").classList.toggle("active", state.mode === "pin");
  document.getElementById("pattern-container").classList.toggle("active", state.mode === "pattern");
  if (isTimerBlocked()) {
    document.getElementById("lock-status-msg").textContent = `Too many attempts (${getRemainingLockoutSec()}s)`;
  } else {
    document.getElementById("lock-status-msg").textContent =
      state.mode === "pin" ? "Enter PIN" : "Draw pattern";
  }
}

function recordWrongAttempt(defaultLabel) {
  state.wrongAttempts += 1;
  if (state.timerEnabled && !state.attackRunning && state.wrongAttempts % 5 === 0) {
    const sec = 15 * Math.pow(2, state.lockoutStep);
    state.lockoutStep += 1;
    state.lockoutUntil = Date.now() + sec * 1000;
    document.getElementById("lock-status-msg").textContent = `Too many attempts (${sec}s)`;
    syncNativeStatus();
    return;
  }
  document.getElementById("lock-status-msg").textContent = defaultLabel;
  syncNativeStatus();
}

function pressDigit(digit) {
  if (state.attackRunning || isTimerBlocked()) {
    if (isTimerBlocked()) {
      document.getElementById("lock-status-msg").textContent = `Too many attempts (${getRemainingLockoutSec()}s)`;
    }
    return;
  }
  if (state.enteredPin.length >= state.pinLength) return;
  state.enteredPin += digit;
  renderPinDots();
  if (state.enteredPin.length === state.pinLength) {
    verifyPin(state.enteredPin);
  }
}

function verifyPin(candidate) {
  if (candidate === state.targetPin) {
    unlockDevice();
  } else {
    const dotsBox = document.getElementById("pin-dots");
    dotsBox.classList.remove("shake");
    void dotsBox.offsetWidth;
    dotsBox.classList.add("shake");
    recordWrongAttempt("Incorrect PIN");
    setTimeout(() => {
      state.enteredPin = "";
      renderPinDots();
      if (!state.attackRunning && !isTimerBlocked()) {
        document.getElementById("lock-status-msg").textContent = "Enter PIN";
      }
    }, 320);
  }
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
    if (state.attackRunning || state.mode !== "pattern" || isTimerBlocked()) return;
    svg.setPointerCapture(e.pointerId);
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
  document.getElementById("pattern-line").setAttribute("points", pts.join(" "));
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
        document.getElementById("lock-status-msg").textContent = "Draw pattern";
      }
    }, 320);
  }
}

function unlockDevice() {
  stopAttack();
  state.locked = false;
  state.lockStage = "clock";
  state.enteredPin = "";
  state.enteredPattern = [];
  state.navHistory = [];
  state.wrongAttempts = 0;
  state.lockoutStep = 0;
  state.lockoutUntil = 0;
  renderPinDots();
  renderLockPattern(null);
  showScreen("home-screen", false);
}

function lockDevice() {
  stopAttack();
  state.locked = true;
  state.lockStage = "clock";
  state.navHistory = [];
  const clockStage = document.getElementById("lock-clock-stage");
  const authStage = document.getElementById("lock-auth-stage");
  if (clockStage) clockStage.classList.remove("hidden");
  if (authStage) authStage.classList.add("hidden");
  applyActiveAuthMode();
  const navBar = document.getElementById("nav-bar");
  if (navBar) navBar.classList.add("hidden");
  showScreen("lock-screen", false);
}

// Geometric Pattern Brute-Force Candidate Generator (never skips unvisited middle nodes)
function generatePatternCandidates() {
  const results = [];
  const visited = new Array(10).fill(false);

  function backtrack(path, maxLen) {
    if (results.length >= 2500) return;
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
    if (results.length >= 2500) break;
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
  if (!state.locked) lockDevice();
  stopAttack();
  setLockStage("auth");

  state.attackRunning = true;
  state.attemptCount = 0;
  state.lockoutUntil = 0;

  const delayMs = Number(options.delayMs) || 30;

  if (state.mode === "pin") {
    const maxVal = Math.pow(10, state.pinLength) - 1;
    let idx = 0;
    state.attackTimer = setInterval(() => {
      if (!state.attackRunning || idx > maxVal) {
        stopAttack();
        return;
      }
      const candidate = String(idx).padStart(state.pinLength, "0");
      idx++;
      state.attemptCount++;
      state.currentCandidate = candidate;
      state.enteredPin = candidate;
      renderPinDots();
      document.getElementById("lock-status-msg").textContent = `Trying ${candidate}`;
      syncNativeStatus();

      if (candidate === state.targetPin) {
        unlockDevice();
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
      const candidate = candidates[idx++];
      state.attemptCount++;
      state.currentCandidate = candidate.join("-");
      state.enteredPattern = candidate;
      renderLockPattern(null);
      document.getElementById("lock-status-msg").textContent = `Trying ${candidate.join("-")}`;
      syncNativeStatus();

      const matched =
        candidate.length === state.targetPattern.length &&
        candidate.every((v, i) => v === state.targetPattern[i]);
      if (matched) {
        unlockDevice();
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

function initChangePassword() {
  const pinOpt = document.getElementById("type-pin-btn");
  const patOpt = document.getElementById("type-pattern-btn");
  const toggleLenBtn = document.getElementById("toggle-pin-length-btn");
  const pinTypeTitle = document.getElementById("pin-type-title");
  const pinTypeSub = document.getElementById("pin-type-sub");
  const newPinLabel = document.getElementById("new-pin-label");
  const confirmPinLabel = document.getElementById("confirm-pin-label");
  const pinBox = document.getElementById("new-pin-box");
  const patBox = document.getElementById("new-pattern-box");
  const pinInput = document.getElementById("new-pin-input");
  const confirmInput = document.getElementById("confirm-pin-input");
  const pickerG = document.getElementById("picker-pattern-nodes");
  const pickerSvg = document.getElementById("picker-pattern-svg");
  const pickerLine = document.getElementById("picker-pattern-line");
  const preview = document.getElementById("pattern-preview-label");
  const feedback = document.getElementById("save-feedback");

  let selectedMode = state.mode;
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

  function syncPinLengthUi() {
    const len = state.pinLength;
    pinTypeTitle.textContent = `${len}-Digit PIN`;
    pinTypeSub.textContent = `Numeric ${len}-digit unlock code`;
    newPinLabel.textContent = `New PIN (${len} digits)`;
    confirmPinLabel.textContent = `Confirm PIN (${len} digits)`;
    pinInput.maxLength = len;
    confirmInput.maxLength = len;
    pinInput.placeholder = `Enter ${len} digits`;
    confirmInput.placeholder = `Re-enter ${len} digits`;
    toggleLenBtn.textContent = len === 4 ? "Use 6-Digit PIN" : "Use 4-Digit PIN";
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
    preview.textContent = picked.length ? `Selected: ${picked.join(" → ")}` : "Selected: —";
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
    pickerSvg.setPointerCapture(e.pointerId);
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

  function setModeUi(m) {
    selectedMode = m;
    pinOpt.classList.toggle("active", m === "pin");
    patOpt.classList.toggle("active", m === "pattern");
    pinBox.style.display = m === "pin" ? "block" : "none";
    patBox.style.display = m === "pattern" ? "block" : "none";
    feedback.textContent = "";
    syncPinLengthUi();
    if (m === "pattern") renderPicker(null);
  }

  setModeUi(state.mode);

  toggleLenBtn.addEventListener("click", () => {
    state.pinLength = state.pinLength === 4 ? 6 : 4;
    if (state.targetPin.length !== state.pinLength) {
      state.targetPin = state.pinLength === 6 ? "042900" : "0429";
    }
    pinInput.value = "";
    confirmInput.value = "";
    saveConfig();
    syncPinLengthUi();
    renderPinDots();
    feedback.style.color = "#2563eb";
    feedback.textContent = `Switched to ${state.pinLength}-digit PIN.`;
  });

  pinOpt.addEventListener("click", () => setModeUi("pin"));
  patOpt.addEventListener("click", () => {
    picked = [];
    setModeUi("pattern");
  });

  document.getElementById("clear-picker-btn").addEventListener("click", () => {
    picked = [];
    renderPicker(null);
  });

  document.getElementById("save-credential-btn").addEventListener("click", () => {
    if (selectedMode === "pin") {
      const len = state.pinLength;
      const p1 = pinInput.value.trim();
      const p2 = confirmInput.value.trim();
      const re = new RegExp(`^\\d{${len}}$`);
      if (!re.test(p1)) {
        feedback.style.color = "#dc2626";
        feedback.textContent = `PIN must be exactly ${len} digits.`;
        return;
      }
      if (p1 !== p2) {
        feedback.style.color = "#dc2626";
        feedback.textContent = "PINs do not match.";
        return;
      }
      state.targetPin = p1;
      state.mode = "pin";
      pinInput.value = "";
      confirmInput.value = "";
    } else {
      if (picked.length < 4) {
        feedback.style.color = "#dc2626";
        feedback.textContent = "Drag across at least 4 nodes.";
        return;
      }
      state.targetPattern = [...picked];
      state.mode = "pattern";
    }
    saveConfig();
    applyActiveAuthMode();
    feedback.style.color = "#16a34a";
    feedback.textContent = "Screen lock updated.";
  });
}

function renderAboutPhone() {
  const container = document.getElementById("about-details");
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
    ["IP address", nativeInfo.ipAddress || "192.168.1.x"],
    ["Build number", nativeInfo.buildNumber || navigator.userAgent]
  ];

  container.innerHTML = rows
    .map(
      ([label, value]) =>
        `<div class="info-row"><span class="label">${label}</span><span class="value">${value}</span></div>`
    )
    .join("");
}

// Swipe up on initial clock view to reveal PIN / Pattern
const clockStageEl = document.getElementById("lock-clock-stage");
let swipeStartY = null;
clockStageEl.addEventListener("pointerdown", (e) => {
  swipeStartY = e.clientY;
});
clockStageEl.addEventListener("pointerup", (e) => {
  if (swipeStartY !== null && swipeStartY - e.clientY > 40) {
    setLockStage("auth");
  }
  swipeStartY = null;
});
clockStageEl.addEventListener("click", () => {
  setLockStage("auth");
});

document.querySelectorAll("#keypad .key[data-digit]").forEach((btn) => {
  btn.addEventListener("click", () => pressDigit(btn.dataset.digit));
});

document.getElementById("emergency-btn").addEventListener("click", (e) => {
  e.preventDefault();
});

document.getElementById("pin-right-btn").addEventListener("click", () => {
  if (state.attackRunning) return;
  if (state.enteredPin.length > 0) {
    state.enteredPin = state.enteredPin.slice(0, -1);
    renderPinDots();
  } else {
    setLockStage("clock");
  }
});

const searchBar = document.getElementById("google-search-bar");
if (searchBar) {
  searchBar.addEventListener("click", () => showToast("Google Search unavailable"));
}

document.querySelectorAll(".app-tile[data-app]").forEach((tile) => {
  tile.addEventListener("click", () => showToast(`${tile.dataset.app} is unavailable`));
});

document.getElementById("open-settings-tile").addEventListener("click", () => {
  showScreen("settings-screen");
});

document.getElementById("open-about-shortcut-tile").addEventListener("click", () => {
  showScreen("about-phone-screen");
});

document.getElementById("home-lock-tile").addEventListener("click", () => {
  lockDevice();
});

document.querySelectorAll(".disabled-row").forEach((row) => {
  row.addEventListener("click", () => showToast(`${row.dataset.row} is managed by system`));
});

document.getElementById("toggle-lockout-timer-row").addEventListener("click", () => {
  setTimerEnabled(!state.timerEnabled);
  showToast(state.timerEnabled ? "Lockout timer enabled" : "Lockout timer disabled");
});

document.getElementById("open-change-password-row").addEventListener("click", () => {
  showScreen("change-password-screen");
});

document.getElementById("open-about-phone-row").addEventListener("click", () => {
  showScreen("about-phone-screen");
});

document.getElementById("settings-back-btn").addEventListener("click", () => {
  showScreen("home-screen", false);
});

document.getElementById("changepw-back-btn").addEventListener("click", () => {
  showScreen("settings-screen", false);
});

document.getElementById("about-back-btn").addEventListener("click", () => {
  if (state.navHistory.length > 0) {
    const prev = state.navHistory.pop();
    showScreen(prev, false);
  } else {
    showScreen("home-screen", false);
  }
});

document.getElementById("nav-home").addEventListener("click", () => {
  if (!state.locked) {
    state.navHistory = [];
    showScreen("home-screen", false);
  }
});

document.getElementById("nav-back").addEventListener("click", () => {
  if (state.locked && state.lockStage === "auth") {
    setLockStage("clock");
    return;
  }
  if (!state.locked && state.navHistory.length > 0) {
    const prev = state.navHistory.pop();
    showScreen(prev, false);
  }
});

document.getElementById("nav-recents").addEventListener("click", () => {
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
initChangePassword();
updateLockSubtitle();
updateClocks();
setInterval(updateClocks, 1000);
applyActiveAuthMode();
syncShellAndStatusChrome("lock-screen");
syncNativeStatus();

document.querySelectorAll(".nav-btn, .back-arrow-btn").forEach((btn) => {
  btn.addEventListener("click", () => btn.blur());
});

document.querySelectorAll(".nav-btn, .back-arrow-btn").forEach((btn) => {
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
