const state = {
  locked: true,
  screen: "lock-screen",
  navHistory: [],
  mode: "pin", // "pin" or "pattern"
  targetPin: "0429",
  targetPattern: [1, 2, 5, 8],
  enteredPin: "",
  enteredPattern: [],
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
    if (window.AndroidBridge && typeof window.AndroidBridge.getStoredConfig === "function") {
      const raw = window.AndroidBridge.getStoredConfig();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.mode) state.mode = parsed.mode;
        if (parsed.pin) state.targetPin = parsed.pin;
        if (Array.isArray(parsed.pattern) && parsed.pattern.length) state.targetPattern = parsed.pattern;
        return;
      }
    }
    const localSaved = localStorage.getItem("android_shell_config");
    if (localSaved) {
      const parsed = JSON.parse(localSaved);
      if (parsed.mode) state.mode = parsed.mode;
      if (parsed.pin) state.targetPin = parsed.pin;
      if (Array.isArray(parsed.pattern) && parsed.pattern.length) state.targetPattern = parsed.pattern;
    }
  } catch (_) {}
}

function saveConfig() {
  const payload = {
    mode: state.mode,
    pin: state.targetPin,
    pattern: state.targetPattern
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
    el.textContent = state.mode === "pin" ? "Current: 4-digit PIN" : "Current: 3×3 Pattern";
  }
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

  const homeClock = document.getElementById("home-clock");
  const homeDate = document.getElementById("home-date");
  if (homeClock) homeClock.textContent = timeStr;
  if (homeDate) homeDate.textContent = dateStr;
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

  const isLight = LIGHT_SCREENS.has(screenId);
  const statusBar = document.getElementById("status-bar");
  statusBar.classList.toggle("light-bar-status", isLight);
  statusBar.classList.toggle("dark-bar", !isLight);

  const navBar = document.getElementById("nav-bar");
  navBar.classList.toggle("hidden", state.locked);
  navBar.classList.toggle("light-nav", isLight);
  navBar.classList.toggle("dark-nav", !isLight);

  if (screenId === "about-phone-screen") {
    renderAboutPhone();
  }
  if (screenId === "settings-screen") {
    updateLockSubtitle();
  }
}

function showToast(msg) {
  const toast = document.getElementById("toast-banner");
  toast.textContent = msg;
  toast.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.remove("show"), 1600);
}

function applyActiveAuthMode() {
  state.enteredPin = "";
  state.enteredPattern = [];
  renderPinDots();
  renderLockPattern(null);

  document.getElementById("pin-container").classList.toggle("active", state.mode === "pin");
  document.getElementById("pattern-container").classList.toggle("active", state.mode === "pattern");
  document.getElementById("lock-status-msg").textContent =
    state.mode === "pin" ? "Enter PIN" : "Draw pattern";
}

// PIN Handling
function renderPinDots() {
  const dots = document.querySelectorAll("#pin-dots .dot");
  dots.forEach((dot, idx) => {
    dot.classList.toggle("filled", idx < state.enteredPin.length);
  });
}

function pressDigit(digit) {
  if (state.enteredPin.length >= 4) return;
  state.enteredPin += digit;
  renderPinDots();
  if (state.enteredPin.length === 4) {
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
    document.getElementById("lock-status-msg").textContent = "Wrong PIN";
    setTimeout(() => {
      state.enteredPin = "";
      renderPinDots();
      if (!state.attackRunning) {
        document.getElementById("lock-status-msg").textContent = "Enter PIN";
      }
    }, 220);
  }
}

// 3x3 Pattern Line Drawing (Lock Screen)
function getPatternCoords(nodeNum, spacing = 100, offset = 50) {
  const idx = nodeNum - 1;
  const col = idx % 3;
  const row = Math.floor(idx / 3);
  return { x: offset + col * spacing, y: offset + row * spacing };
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
    const scaleX = 300 / rect.width;
    const scaleY = 300 / rect.height;
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY
    };
  }

  function hitTestNode(pt, radius = 40) {
    for (let n = 1; n <= 9; n++) {
      const c = getPatternCoords(n, 100, 50);
      const dist = Math.hypot(pt.x - c.x, pt.y - c.y);
      if (dist <= radius) return n;
    }
    return null;
  }

  svg.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (state.attackRunning || state.mode !== "pattern") return;
    svg.setPointerCapture(e.pointerId);
    dragging = true;
    state.enteredPattern = [];
    const pt = clientToSvg(e.clientX, e.clientY);
    const hit = hitTestNode(pt);
    if (hit) state.enteredPattern.push(hit);
    renderLockPattern(pt);
  });

  svg.addEventListener("pointermove", (e) => {
    e.preventDefault();
    if (!dragging || state.attackRunning) return;
    const pt = clientToSvg(e.clientX, e.clientY);
    const hit = hitTestNode(pt);
    if (hit && !state.enteredPattern.includes(hit)) {
      state.enteredPattern.push(hit);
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
    document.getElementById("lock-status-msg").textContent = "Wrong pattern";
    setTimeout(() => {
      state.enteredPattern = [];
      renderLockPattern(null);
      if (!state.attackRunning) {
        document.getElementById("lock-status-msg").textContent = "Draw pattern";
      }
    }, 240);
  }
}

function unlockDevice() {
  stopAttack();
  state.locked = false;
  state.enteredPin = "";
  state.enteredPattern = [];
  state.navHistory = [];
  renderPinDots();
  renderLockPattern(null);
  showScreen("home-screen", false);
}

function lockDevice() {
  stopAttack();
  state.locked = true;
  state.navHistory = [];
  applyActiveAuthMode();
  const navBar = document.getElementById("nav-bar");
  if (navBar) navBar.classList.add("hidden");
  showScreen("lock-screen", false);
}

// Brute-Force Attack Engine
function generatePatternCandidates() {
  const results = [];
  const nodes = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  function backtrack(path, maxLen) {
    if (path.length >= 4) results.push([...path]);
    if (path.length === maxLen) return;
    for (const n of nodes) {
      if (!path.includes(n)) {
        path.push(n);
        backtrack(path, maxLen);
        path.pop();
      }
    }
  }
  backtrack([], 5);
  return results;
}

function startAttack(options = {}) {
  if (!state.locked) lockDevice();
  stopAttack();
  state.attackRunning = true;
  state.attemptCount = 0;

  const delayMs = Number(options.delayMs) || 30;

  if (state.mode === "pin") {
    let idx = 0;
    state.attackTimer = setInterval(() => {
      if (!state.attackRunning || idx > 9999) {
        stopAttack();
        return;
      }
      const candidate = String(idx).padStart(4, "0");
      idx++;
      state.attemptCount++;
      state.currentCandidate = candidate;
      state.enteredPin = candidate;
      renderPinDots();
      document.getElementById("lock-status-msg").textContent = `Trying ${candidate}`;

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

      const matched =
        candidate.length === state.targetPattern.length &&
        candidate.every((v, i) => v === state.targetPattern[i]);
      if (matched) {
        unlockDevice();
      }
    }, Math.max(delayMs, 60));
  }
}

function stopAttack() {
  state.attackRunning = false;
  if (state.attackTimer) {
    clearInterval(state.attackTimer);
    state.attackTimer = null;
  }
}

function getAttackStatus() {
  return {
    locked: state.locked,
    screen: state.screen,
    mode: state.mode,
    attackRunning: state.attackRunning,
    attemptCount: state.attemptCount,
    currentCandidate: state.currentCandidate
  };
}

// Change Password Screen with Drag Pattern Picker
function initChangePassword() {
  const pinOpt = document.getElementById("type-pin-btn");
  const patOpt = document.getElementById("type-pattern-btn");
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
    if (hit) picked.push(hit);
    renderPicker(pt);
  });

  pickerSvg.addEventListener("pointermove", (e) => {
    e.preventDefault();
    if (!pickerDragging) return;
    const pt = toPickerSvg(e.clientX, e.clientY);
    const hit = hitPicker(pt);
    if (hit && !picked.includes(hit)) picked.push(hit);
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
    if (m === "pattern") renderPicker(null);
  }

  setModeUi(state.mode);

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
      const p1 = pinInput.value.trim();
      const p2 = confirmInput.value.trim();
      if (!/^\d{4}$/.test(p1)) {
        feedback.style.color = "#dc2626";
        feedback.textContent = "PIN must be exactly 4 digits.";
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

// About Phone
function renderAboutPhone() {
  const container = document.getElementById("about-details");
  let nativeInfo = {};
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.getDeviceInfo === "function") {
      nativeInfo = JSON.parse(window.AndroidBridge.getDeviceInfo());
    }
  } catch (_) {}

  const rows = [
    ["Device name", nativeInfo.deviceName || "Android Device"],
    ["Model", nativeInfo.model || "Mobile"],
    ["Android version", nativeInfo.androidVersion || "14"],
    ["Security patch", nativeInfo.securityPatch || "2026-12-01"],
    ["IP address", nativeInfo.ipAddress || "192.168.1.x (Available on device)"],
    ["Build number", nativeInfo.buildNumber || navigator.userAgent]
  ];

  container.innerHTML = rows
    .map(
      ([label, value]) =>
        `<div class="info-row"><span class="label">${label}</span><span class="value">${value}</span></div>`
    )
    .join("");
}

// Event Bindings
document.querySelectorAll("#keypad .key[data-digit]").forEach((btn) => {
  btn.addEventListener("click", () => pressDigit(btn.dataset.digit));
});

document.getElementById("backspace-btn").addEventListener("click", () => {
  state.enteredPin = state.enteredPin.slice(0, -1);
  renderPinDots();
});

document.getElementById("pattern-clear-btn").addEventListener("click", () => {
  state.enteredPattern = [];
  renderLockPattern(null);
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

document.getElementById("home-lock-tile").addEventListener("click", () => {
  lockDevice();
});

document.querySelectorAll(".disabled-row").forEach((row) => {
  row.addEventListener("click", () => showToast(`${row.dataset.row} is managed by system`));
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
  showScreen("settings-screen", false);
});

// 3-Button Navigation Bar
document.getElementById("nav-home").addEventListener("click", () => {
  if (!state.locked) {
    state.navHistory = [];
    showScreen("home-screen", false);
  }
});

document.getElementById("nav-back").addEventListener("click", () => {
  if (!state.locked && state.navHistory.length > 0) {
    const prev = state.navHistory.pop();
    showScreen(prev, false);
  }
});

document.getElementById("nav-recents").addEventListener("click", () => {
  if (!state.locked) showToast("No recent tasks");
});

// Window hooks for Kotlin WebView & Wi-Fi server
window.startAttack = startAttack;
window.stopAttack = stopAttack;
window.lockDevice = lockDevice;
window.unlockDevice = unlockDevice;
window.getAttackStatus = getAttackStatus;

// Init
loadSavedConfig();
buildLockPatternSvg();
initChangePassword();
updateLockSubtitle();
updateClocks();
setInterval(updateClocks, 15000);
applyActiveAuthMode();
document.querySelectorAll(".nav-btn, .back-arrow-btn").forEach((btn) => {
  btn.addEventListener("click", () => btn.blur());
});

// Instant touch ripple + subtle bounce for nav & back buttons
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
