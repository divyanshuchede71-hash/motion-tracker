import {
  ACTIVE_INDEX_THRESHOLD,
  SERIES_MAX,
  SERIES_INTERVAL_MS,
  DETECTION_CONFIDENCE,
  CATEGORY_CONFIDENCE,
  MAX_CATEGORIES,
  clamp,
  roundTo,
  downsampleBuckets,
  formatClock,
  boxFromPixels,
  createObjectTracker,
} from "./signal.js";
import { SceneTracker } from "./camera.js";
import { createDetector } from "./detector.js";
import { StageVisual, WaveChart, ACCENTS, sparklineSvg } from "./stage.js";
import {
  loadSessions,
  saveSessions,
  sanitizeSession,
  sessionsToCsv,
  sessionsToJson,
  MAX_SESSIONS,
  STORAGE_KEY,
} from "./store.js";

/* ------------------------------- Helpers ------------------------------- */

const $ = (id) => document.getElementById(id);
const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");
const VIEWS = ["track", "sessions", "guide"];
const DETECT_INTERVAL_MS = 480;
const BUCKET_MS = 500;
const MAX_RAW_BUCKETS = 1200;
const MIN_SAVE_MS = 800;

function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function setHidden(el, hidden) {
  if (el && el.hidden !== hidden) el.hidden = hidden;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
  });
}

function namedError(name, message) {
  const error = new Error(message || name);
  error.name = name;
  return error;
}

const MODE_META = {
  camera: {
    label: "Camera",
    sessionLabel: "Camera session",
    stage: "Camera",
    icon: "#i-camera",
    accent: ACCENTS.camera,
    fieldEyebrow: "Camera field",
    placeholderIcon: "#i-camera",
    hintIdle:
      "Point your camera at hands, people or objects. Motion and labels are computed on-device — nothing is uploaded.",
    hintStarting: "Opening the camera and asking for permission…",
    hintRunning:
      "Live scene tracking — wave, walk or move something in view. Labels appear as the model recognises them.",
    hintPaused: "Camera paused and released. Resume to reconnect, or finish to save.",
  },
  video: {
    label: "Video",
    sessionLabel: "Video session",
    stage: "Video",
    icon: "#i-video",
    accent: ACCENTS.video,
    fieldEyebrow: "Video field",
    placeholderIcon: "#i-video",
    hintIdle:
      "Load a clip of a moving hand, person, car or pet. Motion maps and labels stay on-device.",
    hintStarting: "Loading your clip and preparing the scene…",
    hintRunning: "Clip looping on-device — the heatmap and object labels update live.",
    hintPaused: "Clip paused. Resume to keep tracking, or finish to save.",
  },
  demo: {
    label: "Demo",
    sessionLabel: "Demo session",
    stage: "Demo",
    icon: "#i-demo",
    accent: ACCENTS.demo,
    fieldEyebrow: "Demo field",
    placeholderIcon: "#i-demo",
    hintIdle:
      "A synthetic street scene with a walker and a passing car — explore the console without a camera.",
    hintStarting: "Waking the synthetic street…",
    hintRunning: "Simulated street scene — the heatmap and simulated person / car labels update live.",
    hintPaused: "Demo paused. Resume when you’re ready, or finish to save.",
  },
};
const MODES = Object.keys(MODE_META);

/* ------------------------------- DOM refs ------------------------------ */

const dom = {
  app: $("app"),
  topbar: $("topbar"),
  installBtn: $("installBtn"),
  statusChip: $("statusChip"),
  statusText: $("statusText"),
  navSessionCount: $("navSessionCount"),
  navSessionCountMobile: $("navSessionCountMobile"),

  heroStartBtn: $("heroStartBtn"),
  heroStartLabel: $("heroStartLabel"),
  heroStartIcon: $("heroStartIcon"),
  stageCard: $("stageCard"),
  stageCanvas: $("stageCanvas"),
  stageMode: $("stageMode"),
  stageIndex: $("stageIndex"),
  readoutScale: $("readoutScale"),
  telLabels: [$("telLabel1"), $("telLabel2"), $("telLabel3")],
  telValues: [$("telValue1"), $("telValue2"), $("telValue3")],

  tracker: $("tracker"),
  modeBtns: Array.from(document.querySelectorAll(".mode-btn")),
  modeHintText: $("modeHintText"),
  toggleBtn: $("toggleBtn"),
  toggleLabel: $("toggleLabel"),
  toggleIcon: $("toggleIcon"),
  finishBtn: $("finishBtn"),
  sessionTimer: $("sessionTimer"),
  notice: $("notice"),
  noticeText: $("noticeText"),
  noticeActions: $("noticeActions"),

  statAvg: $("statAvg"),
  statCat: $("statCat"),
  statCatHelp: $("statCatHelp"),
  statActive: $("statActive"),
  statPeak: $("statPeak"),

  chartCanvas: $("chartCanvas"),
  chartEmpty: $("chartEmpty"),
  chartEmptyTitle: $("chartEmptyTitle"),
  chartEmptyText: $("chartEmptyText"),

  fieldCard: $("fieldCard"),
  fieldEyebrow: $("fieldEyebrow"),
  cameraView: $("cameraView"),
  cameraFrame: $("cameraFrame"),
  cameraVideo: $("cameraVideo"),
  demoCanvas: $("demoCanvas"),
  cameraOverlay: $("cameraOverlay"),
  cameraPlaceholderTitle: $("cameraPlaceholderTitle"),
  cameraPlaceholderText: $("cameraPlaceholderText"),
  cameraPlaceholderIcon: $("cameraPlaceholderIcon"),
  videoChooseBtn: $("videoChooseBtn"),
  cameraTag: $("cameraTag"),
  cameraHint: $("cameraHint"),
  flipCameraBtn: $("flipCameraBtn"),
  cameraFacingLabel: $("cameraFacingLabel"),
  pickVideoBtn: $("pickVideoBtn"),
  pickVideoLabel: $("pickVideoLabel"),
  videoInput: $("videoInput"),
  detectorBadge: $("detectorBadge"),
  detectedChips: $("detectedChips"),
  retryDetectorBtn: $("retryDetectorBtn"),

  // Sessions
  viewTrack: $("view-track"),
  viewSessions: $("view-sessions"),
  viewGuide: $("view-guide"),
  exportCsvBtn: $("exportCsvBtn"),
  exportJsonBtn: $("exportJsonBtn"),
  sessionsOverview: $("sessionsOverview"),
  histSessions: $("histSessions"),
  histActive: $("histActive"),
  histAvg: $("histAvg"),
  histBest: $("histBest"),
  sessionsToolbar: $("sessionsToolbar"),
  sessionCountBadge: $("sessionCountBadge"),
  clearAllBtn: $("clearAllBtn"),
  sessionsList: $("sessionsList"),
  sessionsEmpty: $("sessionsEmpty"),
  sessionsEmptyBtn: $("sessionsEmptyBtn"),
  guideTryBtn: $("guideTryBtn"),

  // Dialog / toast
  confirmDialog: $("confirmDialog"),
  dialogTitle: $("dialogTitle"),
  dialogMessage: $("dialogMessage"),
  dialogCancel: $("dialogCancel"),
  dialogConfirm: $("dialogConfirm"),
  exportDialog: $("exportDialog"),
  exportTitle: $("exportTitle"),
  exportHint: $("exportHint"),
  exportTextarea: $("exportTextarea"),
  exportClose: $("exportClose"),
  exportDownload: $("exportDownload"),
  exportCopy: $("exportCopy"),
  toast: $("toast"),
  year: $("year"),
};

/* ------------------------------- State --------------------------------- */

const state = {
  mode: "camera",
  status: "idle", // idle | starting | running | paused
  view: "track",
  facingMode: "environment", // environment (rear) | user (front)
  startedAt: null,
  elapsedMs: 0,
  activeMs: 0,
  intensityTimeSum: 0,
  peakIndex: 0,
  maxSubjects: 0,
  lastTickAt: 0,
  confirmAction: null,
  deferredPrompt: null,
};

const live = {
  index: 0,
  tiltX: 0,
  tiltY: 0,
  camera: { diff: 0, activeCells: 0, totalCells: 108, centroid: null },
  subjects: [],
  categories: [], // [{ label, moving }]
  detector: "idle", // idle | loading | ready | error
  detectorError: null,
  video: null, // { name, size, width, height, duration }
};

const series = [];
const visualState = { index: 0, tiltX: 0, tiltY: 0, series, mode: "camera" };
const chartState = { series, mode: "camera", running: false };

let sessions = [];
let rawBuckets = [];
let bucketAccum = 0;
let bucketMs = 0;
let toastTimer = 0;
let pendingTrackerScroll = false;
let lastStageAria = "";
let lastChipSignature = "";

let sessionCategoryList = [];
let sessionCategorySet = new Set();
let categoryCounts = new Map();

let tracker = createObjectTracker();
let detector = null;
let detectTimer = 0;
let detecting = false;
let demoDetectAt = -Infinity;
let videoLoading = false;

function defaultMode() {
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const hasTouch = (navigator.maxTouchPoints || 0) > 0;
  return coarse && hasTouch ? "camera" : "demo";
}

function isActiveSession() {
  return state.status === "starting" || state.status === "running" || state.status === "paused";
}

const scene = new SceneTracker({
  video: dom.cameraVideo,
  demoCanvas: dom.demoCanvas,
  overlay: dom.cameraOverlay,
  frameEl: dom.cameraFrame,
  onMotion: onSceneMotion,
  onEnded: onSceneEnded,
});
scene.setAccent(MODE_META.camera.accent.rgb);

const stage = new StageVisual(dom.stageCanvas, visualState);
const chart = new WaveChart(dom.chartCanvas, chartState);
stage.start();
chart.start();

/* ------------------------------- Notices ------------------------------- */

function showNotice(message, { tone = "warn", actions = [] } = {}) {
  dom.noticeText.textContent = message;
  dom.notice.dataset.tone = tone;
  dom.noticeActions.replaceChildren();
  for (const action of actions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "notice-btn" + (action.primary ? " is-primary" : "");
    btn.textContent = action.label;
    btn.addEventListener("click", () => {
      if (typeof action.onClick === "function") action.onClick();
    });
    dom.noticeActions.append(btn);
  }
  dom.notice.hidden = false;
}

function hideNotice() {
  if (dom.notice.hidden && !dom.noticeText.textContent) return;
  dom.notice.hidden = true;
  dom.noticeText.textContent = "";
  dom.noticeActions.replaceChildren();
  delete dom.notice.dataset.tone;
}

function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => dom.toast.classList.remove("is-visible"), 3400);
}

/* ------------------------------- Icons / status ------------------------ */

function setIcon(container, iconId) {
  const use = container ? container.querySelector("use") : null;
  if (use) use.setAttribute("href", iconId);
}

const HINT_BY_STATUS = {
  idle: "hintIdle",
  starting: "hintStarting",
  running: "hintRunning",
  paused: "hintPaused",
};

const STATUS_LABEL = {
  idle: "Standby",
  starting: "Connecting",
  running: "Live",
  paused: "Paused",
};

const ACTION_BY_STATUS = {
  idle: { label: "Start tracking", icon: "#i-play", disabled: false },
  starting: { label: "Connecting…", icon: "#i-play", disabled: true },
  running: { label: "Pause session", icon: "#i-pause", disabled: false },
  paused: { label: "Resume session", icon: "#i-play", disabled: false },
};

function updateChartEmpty() {
  const hasData = series.length >= 2;
  setHidden(dom.chartEmpty, hasData);
  if (hasData) return;
  let title = "Awaiting signal";
  let text = "Start a session to plot motion.";
  if (state.status === "starting") {
    title = "Connecting…";
    text =
      state.mode === "camera"
        ? "Allow camera access to begin plotting."
        : state.mode === "video"
          ? "Loading your clip and starting playback."
          : "Spinning up the synthetic street.";
  } else if (state.status === "running") {
    title = "Awaiting signal";
    text =
      state.mode === "camera"
        ? "Move in view to wake the heatmap."
        : state.mode === "video"
          ? "Clip is playing — motion is plotting."
          : "Reading the synthetic street…";
  } else if (state.status === "paused") {
    title = "Session paused";
    text = "Resume to keep plotting your motion.";
  } else if (state.mode === "camera") {
    title = "Camera idle";
    text = "Start to open the camera and plot motion.";
  } else if (state.mode === "video") {
    title = "Video idle";
    text = scene.hasVideo ? "Press Start to track the loaded clip." : "Load a clip, then start to plot motion.";
  } else {
    title = "Demo on standby";
    text = "Start to play the synthetic street.";
  }
  setText(dom.chartEmptyTitle, title);
  setText(dom.chartEmptyText, text);
}

function clipDurationText(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "loop";
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Preview artifacts are served inside `CSP: sandbox allow-scripts` (opaque origin). */
function isSandboxedPreview() {
  try {
    return window.origin === "null";
  } catch {
    return false;
  }
}

function detectorHintText() {
  if (state.mode === "demo") {
    return "Synthetic street scene with simulated person and car labels — no camera or model needed.";
  }
  if (live.detector === "error") {
    return "Recognition couldn’t load — motion-only tracking is still running on-device. Check your connection and retry.";
  }
  if (state.mode === "camera" && isSandboxedPreview()) {
    return "Live camera is blocked in this preview sandbox. Open http://localhost:4173 to use your camera — or analyse a clip in Video.";
  }
  if (state.mode === "video") {
    if (!scene.hasVideo) return "Pick an MP4, WebM or MOV clip. Playback and analysis stay on this device.";
    if (live.video) {
      const meta = live.video;
      const dims = meta.width && meta.height ? `${meta.width}×${meta.height} · ` : "";
      const size = meta.size > 0 ? ` · ${(meta.size / (1024 * 1024)).toFixed(1)} MB` : "";
      return `${meta.name} — ${dims}${clipDurationText(meta.duration)}${size}. Loops locally, never uploaded.`;
    }
    return "Clip loops locally. Frames never leave this device.";
  }
  if (state.status === "starting") return "Allow camera access when your browser asks. Recognition loads on first use.";
  if (state.status === "running") {
    return "Live on-device vision: motion heatmap plus object labels. Keep the camera steady so shake isn’t counted.";
  }
  return "Object recognition loads when you start. Video frames stay in this browser tab.";
}

function renderDetectorUI() {
  const badge = dom.detectorBadge;
  if (!badge) return;
  if (state.mode === "demo") {
    badge.textContent = "Simulated labels";
    badge.dataset.state = "demo";
  } else {
    const table = {
      idle: ["Model idle", "idle"],
      loading: ["Loading model", "loading"],
      ready: [state.status === "running" ? "Recognising" : "Model ready", "ready"],
      error: ["Motion only", "error"],
    };
    const [text, badgeState] = table[live.detector] || table.idle;
    badge.textContent = text;
    badge.dataset.state = badgeState;
  }
  if (dom.retryDetectorBtn) {
    const canRetry = state.mode !== "demo" && live.detector === "error";
    dom.retryDetectorBtn.hidden = !canRetry;
  }
  setText(dom.cameraHint, detectorHintText());
}

function syncSceneUI() {
  const mode = state.mode;
  const meta = MODE_META[mode];
  const status = state.status;
  setText(dom.fieldEyebrow, meta.fieldEyebrow);

  const hasVideo = scene.hasVideo;
  setHidden(dom.pickVideoBtn, mode !== "video");
  setHidden(dom.flipCameraBtn, mode !== "camera");
  dom.demoCanvas.hidden = mode !== "demo";
  setText(dom.cameraFacingLabel, state.facingMode === "user" ? "Front" : "Rear");

  let visible = false;
  if (mode === "camera") {
    visible = status === "running" && scene.source === "camera" && scene.isLive;
  } else if (mode === "video") {
    visible =
      hasVideo &&
      scene.source === "video" &&
      (status === "running" || status === "paused" || status === "idle") &&
      scene.isLive;
  } else {
    visible = scene.source === "demo";
  }

  const mirror = mode === "camera" && state.facingMode === "user" && visible;
  dom.cameraFrame.classList.toggle("has-stream", visible);
  dom.cameraFrame.classList.toggle("is-mirrored", mirror);
  dom.cameraFrame.dataset.source = mode;
  if (!visible && mode === "camera" && status === "idle") dom.cameraFrame.style.aspectRatio = "";

  if (mode === "demo") {
    setText(dom.cameraPlaceholderTitle, "Demo scene");
    setText(dom.cameraPlaceholderText, "Press Start to animate the synthetic street.");
    setHidden(dom.videoChooseBtn, true);
  } else if (mode === "video") {
    const allowPick = status === "idle" && !videoLoading;
    if (videoLoading) {
      setIcon(dom.cameraPlaceholderIcon?.parentElement, "#i-video");
      setText(dom.cameraPlaceholderTitle, "Loading clip…");
      setText(dom.cameraPlaceholderText, "Reading the video file on-device.");
      setHidden(dom.videoChooseBtn, true);
    } else if (!hasVideo) {
      setIcon(dom.cameraPlaceholderIcon?.parentElement, "#i-video");
      setText(dom.cameraPlaceholderTitle, status === "starting" ? "Starting clip…" : "No video selected");
      setText(
        dom.cameraPlaceholderText,
        status === "starting"
          ? "Getting the first frame ready."
          : "Choose a clip of a moving hand, person, car or pet. It stays on this device.",
      );
      setHidden(dom.videoChooseBtn, !allowPick);
    } else if (!visible) {
      setText(dom.cameraPlaceholderTitle, status === "starting" ? "Starting clip…" : "Clip ready");
      setText(dom.cameraPlaceholderText, "Press Start to loop and track this clip.");
      setHidden(dom.videoChooseBtn, true);
    } else {
      setHidden(dom.videoChooseBtn, true);
    }
    dom.pickVideoBtn.setAttribute("aria-disabled", String(!allowPick));
    dom.videoInput.disabled = !allowPick;
  } else {
    setHidden(dom.videoChooseBtn, true);
    setIcon(dom.cameraPlaceholderIcon?.parentElement, meta.placeholderIcon);
    if (!visible) {
      if (status === "starting") {
        setText(dom.cameraPlaceholderTitle, "Opening camera…");
        setText(dom.cameraPlaceholderText, "Allow camera access when your browser asks.");
      } else if (status === "running") {
        setText(dom.cameraPlaceholderTitle, "Camera feed ended");
        setText(dom.cameraPlaceholderText, "Resume or restart the session to reconnect.");
      } else if (status === "paused") {
        setText(dom.cameraPlaceholderTitle, "Camera paused");
        setText(dom.cameraPlaceholderText, "Resume to reconnect the camera.");
      } else if (mode === "camera" && isSandboxedPreview()) {
        setText(dom.cameraPlaceholderTitle, "Camera needs localhost");
        setText(
          dom.cameraPlaceholderText,
          "This preview sandbox blocks camera access. Open http://localhost:4173 to use your camera — or switch to Video.",
        );
      } else {
        setText(dom.cameraPlaceholderTitle, "Camera is off");
        setText(dom.cameraPlaceholderText, "Press Start to open your camera.");
      }
    }
  }

  setText(dom.cameraTag, STATUS_LABEL[status]);
  dom.cameraTag.dataset.live = String(status === "running" && visible);
  dom.flipCameraBtn.setAttribute(
    "aria-disabled",
    String(status === "running" || status === "starting"),
  );
  dom.flipCameraBtn.disabled = status === "running" || status === "starting";
  dom.pickVideoBtn.disabled = status !== "idle";
  setText(dom.pickVideoLabel, hasVideo ? "Change video" : "Choose video");
  renderDetectorUI();
}

function renderDetectedChips() {
  const wrap = dom.detectedChips;
  if (!wrap) return;
  const categories = live.categories || [];
  const status = state.status;
  const emptyText =
    status === "running" && state.mode !== "demo" && live.detector === "loading"
      ? "Scanning the scene…"
      : status === "running" && state.mode !== "demo" && live.detector === "error"
        ? "Motion-only — labels unavailable"
        : status === "paused"
          ? "Paused"
          : status === "running" && state.mode === "demo"
            ? "Scanning the street…"
            : "No subjects yet";
  const signature = `${categories.map((c) => `${c.label}:${c.moving ? 1 : 0}`).join(",")}|${status === "running" ? 1 : 0}|${live.detector}`;
  if (signature === lastChipSignature) return;
  lastChipSignature = signature;
  if (!categories.length) {
    wrap.innerHTML = `<span class="detected-empty">${escapeHtml(emptyText)}</span>`;
    return;
  }
  wrap.innerHTML = categories
    .map((item) => {
      const moving = Boolean(item.moving) && status === "running";
      return `<span class="detected-chip${moving ? " is-moving" : ""}" role="listitem" title="${
        moving ? "Moving now" : "In frame"
      }"><i aria-hidden="true"></i>${escapeHtml(item.label)}</span>`;
    })
    .join("");
}

function renderStatus() {
  const status = state.status;
  const meta = MODE_META[state.mode];

  dom.app.dataset.status = status;
  dom.statusChip.dataset.state = status;
  setText(dom.statusText, STATUS_LABEL[status]);
  setText(dom.modeHintText, meta[HINT_BY_STATUS[status]]);

  for (const btn of dom.modeBtns) {
    const isCurrent = btn.dataset.mode === state.mode;
    btn.classList.toggle("is-active", isCurrent);
    btn.setAttribute("aria-pressed", String(isCurrent));
    btn.setAttribute("aria-disabled", String(status !== "idle"));
  }

  const action = ACTION_BY_STATUS[status];
  setText(dom.toggleLabel, action.label);
  setIcon(dom.toggleIcon, action.icon);
  dom.toggleBtn.disabled = action.disabled;
  dom.toggleBtn.setAttribute("aria-busy", String(status === "starting"));

  setText(dom.heroStartLabel, action.label);
  setIcon(dom.heroStartIcon, action.icon);
  dom.heroStartBtn.disabled = action.disabled;
  dom.finishBtn.disabled = !(status === "running" || status === "paused");

  chartState.running = status === "running";
  updateChartEmpty();
  scene.setAccent(meta.accent.rgb);
  syncSceneUI();
  renderDetectedChips();
  updateStats();
}

function applyModeUI() {
  const meta = MODE_META[state.mode];
  dom.app.dataset.mode = state.mode;
  setText(dom.stageMode, meta.stage);
  chartState.mode = state.mode;
  visualState.mode = state.mode;
  scene.setAccent(meta.accent.rgb);
  if (state.status === "idle") {
    if (state.mode === "demo") {
      scene.startDemo({ restart: true });
    } else if (state.mode === "video" && scene.hasVideo) {
      void scene.prepareVideoPreview().then(() => {
        if (state.mode === "video") syncSceneUI();
      });
    }
  }
  updateChartEmpty();
  syncSceneUI();
  renderDetectedChips();
  paintReadout();
  updateStats();
}

/* ------------------------------- Readout ------------------------------- */

function resetLiveValues() {
  live.index = 0;
  live.tiltX = 0;
  live.tiltY = 0;
  live.camera = { diff: 0, activeCells: 0, totalCells: 108, centroid: null };
  live.subjects = [];
  live.categories = [];
  visualState.index = 0;
  visualState.tiltX = 0;
  visualState.tiltY = 0;
  lastChipSignature = "";
}

function paintReadout() {
  const status = state.status;
  const meta = MODE_META[state.mode];
  const idleLike = status === "idle";
  const starting = status === "starting";
  const ready = !idleLike && !starting;

  const idx = idleLike ? 0 : clamp(Math.round(live.index), 0, 100);
  setText(dom.stageIndex, String(idx).padStart(2, "0"));
  setText(
    dom.readoutScale,
    idleLike
      ? "Ready / 100"
      : starting
        ? "Connecting"
        : status === "paused"
          ? "Paused / 100"
          : "Live / 100",
  );

  const aria = idleLike
    ? `Idle signal field. Motion index 0 out of 100. ${meta.label} mode.`
    : `${meta.label} mode ${
        status === "paused" ? "paused" : starting ? "connecting" : "live"
      }. Motion index ${idx} out of 100.`;
  if (aria !== lastStageAria) {
    lastStageAria = aria;
    dom.stageCard.setAttribute("aria-label", aria);
  }

  const cam = live.camera;
  const subjectCount = live.subjects.length;
  const values = ready
    ? [
        Number(cam.diff || 0).toFixed(3),
        `${cam.activeCells}/${cam.totalCells}`,
        String(subjectCount),
      ]
    : ["--", "--", "--"];
  values.forEach((value, i) => setText(dom.telValues[i], value));

  visualState.index = idleLike ? 0 : live.index;
  visualState.tiltX = live.tiltX;
  visualState.tiltY = live.tiltY;
}

function updateStats() {
  const elapsed = state.elapsedMs;
  const avg = elapsed > 0 ? clamp(state.intensityTimeSum / elapsed, 0, 100) : 0;
  setText(dom.statAvg, String(Math.round(avg)));
  setText(dom.statCat, String(sessionCategoryList.length));
  if (sessionCategoryList.length) {
    const shown = sessionCategoryList.slice(0, 3).join(" · ");
    const extra = sessionCategoryList.length > 3 ? ` +${sessionCategoryList.length - 3}` : "";
    setText(dom.statCatHelp, `${shown}${extra}`);
  } else {
    setText(dom.statCatHelp, state.mode === "demo" ? "Simulated labels" : "Labels recognised");
  }
  setText(dom.statActive, formatClock(state.activeMs));
  setText(dom.statPeak, String(Math.round(clamp(state.peakIndex, 0, 100))));
  setText(dom.sessionTimer, formatClock(elapsed));
}

/** Blend a new raw 0–100 index into the live value and track the peak. */
function ingestIndex(raw, alpha = 0.55) {
  const idx = clamp(Number.isFinite(raw) ? raw : 0, 0, 100);
  if (state.status === "starting") live.index = idx;
  else live.index += (idx - live.index) * alpha;
  if (idx > state.peakIndex) state.peakIndex = idx;
  return idx;
}

/* ------------------------------- History ------------------------------- */

const shortDateFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatSessionDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `Today · ${hh}:${mm}`;
  }
  return shortDateFmt.format(date);
}

function sessionCardHtml(s) {
  const meta = MODE_META[s.mode] || MODE_META.demo;
  const dateText = formatSessionDate(s.startedAt);
  const safeId = escapeHtml(s.id);
  const categories = Array.isArray(s.categories) ? s.categories : [];
  const catChips = categories.length
    ? `<div class="session-cats" aria-label="Detected categories">${categories
        .slice(0, 5)
        .map((label) => `<span class="session-cat">${escapeHtml(label)}</span>`)
        .join("")}${
        categories.length > 5 ? `<span class="session-cat is-more">+${categories.length - 5}</span>` : ""
      }</div>`
    : "";
  return `<article class="session-card" data-id="${safeId}">
      <div class="session-main">
        <span class="session-mode" data-mode="${escapeHtml(s.mode)}">
          <svg aria-hidden="true" focusable="false"><use href="${meta.icon}"></use></svg>${escapeHtml(meta.sessionLabel)}
        </span>
        <p class="session-date">${escapeHtml(dateText)}</p>
        ${catChips}
      </div>
      <div class="session-spark">${sparklineSvg(s.buckets, s.mode)}</div>
      <dl class="session-stats">
        <div><dt>Duration</dt><dd>${formatClock(s.elapsedMs)}</dd></div>
        <div><dt>Avg. motion</dt><dd>${Math.round(s.avgIntensity)}<small>/100</small></dd></div>
        <div><dt>Categories</dt><dd>${categories.length}</dd></div>
        <div><dt>Peak</dt><dd>${Math.round(s.peakIndex)}<small>/100</small></dd></div>
      </dl>
      <button class="session-delete" type="button" data-action="delete" data-id="${safeId}" aria-label="Delete ${escapeHtml(
        meta.sessionLabel.toLowerCase(),
      )} from ${escapeHtml(dateText)}" title="Delete session">
        <svg aria-hidden="true" focusable="false"><use href="#i-trash"></use></svg>
      </button>
    </article>`;
}

function renderHistory() {
  const count = sessions.length;
  const hasAny = count > 0;

  setText(dom.navSessionCount, String(count));
  setHidden(dom.navSessionCount, !hasAny);
  setText(dom.navSessionCountMobile, String(count));
  setHidden(dom.navSessionCountMobile, !hasAny);

  setHidden(dom.sessionsOverview, !hasAny);
  setHidden(dom.sessionsToolbar, !hasAny);
  setHidden(dom.sessionsEmpty, hasAny);
  dom.exportCsvBtn.disabled = !hasAny;
  dom.exportJsonBtn.disabled = !hasAny;

  if (!hasAny) {
    dom.sessionsList.replaceChildren();
    return;
  }

  let totalActive = 0;
  let totalElapsed = 0;
  let weighted = 0;
  let best = 0;
  for (const s of sessions) {
    totalActive += s.activeMs;
    totalElapsed += s.elapsedMs;
    weighted += s.avgIntensity * s.elapsedMs;
    if (s.peakIndex > best) best = s.peakIndex;
  }

  setText(dom.histSessions, String(count));
  setText(dom.histActive, formatClock(totalActive));
  setText(dom.histAvg, String(Math.round(totalElapsed > 0 ? weighted / totalElapsed : 0)));
  setText(dom.histBest, String(Math.round(best)));
  setText(dom.sessionCountBadge, String(count));

  dom.sessionsList.innerHTML = sessions.map(sessionCardHtml).join("");
}

/* ------------------------------- Confirm dialog ------------------------ */

function openConfirm({ title, message, confirmLabel = "Remove", onConfirm }) {
  state.confirmAction = typeof onConfirm === "function" ? onConfirm : null;
  setText(dom.dialogTitle, title);
  setText(dom.dialogMessage, message);
  setText(dom.dialogConfirm, confirmLabel);
  const dialog = dom.confirmDialog;
  if (typeof dialog.showModal === "function") {
    if (dialog.open) dialog.close();
    dialog.showModal();
  } else if (window.confirm(`${title}\n\n${message}`)) {
    state.confirmAction = null;
    onConfirm?.();
  }
}

function closeConfirm(run = false) {
  const action = state.confirmAction;
  state.confirmAction = null;
  if (dom.confirmDialog.open) dom.confirmDialog.close(run ? "confirm" : "cancel");
  if (run && typeof action === "function") action();
}

function requestDeleteSession(id) {
  const session = sessions.find((s) => s.id === id);
  if (!session) return;
  const meta = MODE_META[session.mode] || MODE_META.demo;
  openConfirm({
    title: "Delete session?",
    message: `This removes your ${meta.sessionLabel.toLowerCase()} from ${formatSessionDate(
      session.startedAt,
    )} in this browser. It can’t be undone.`,
    confirmLabel: "Remove",
    onConfirm: () => {
      sessions = sessions.filter((s) => s.id !== id);
      saveSessions(sessions);
      renderHistory();
      showToast("Session removed.");
    },
  });
}

function requestClearAll() {
  const count = sessions.length;
  if (!count) return;
  openConfirm({
    title: "Clear all sessions?",
    message: `This removes all ${count} saved ${count === 1 ? "session" : "sessions"} from this browser. It can’t be undone.`,
    confirmLabel: "Clear all",
    onConfirm: () => {
      sessions = [];
      saveSessions(sessions);
      renderHistory();
      showToast("All sessions cleared.");
    },
  });
}

/* ------------------------------- Export -------------------------------- */

let pendingExport = null;
let copyResetTimer = 0;

function storageWorks() {
  try {
    const probe = "kinetic.probe";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

function triggerDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function openExportFallback(kind, content, filename) {
  const label = kind.toUpperCase();
  pendingExport = { kind, content, filename };
  setText(dom.exportTitle, `Export ${kind === "csv" ? "CSV" : "JSON"}`);
  setText(
    dom.exportHint,
    `This host blocks file downloads and local saves, so your ${label} is shown below. Copy it to keep it, or try a direct download.`,
  );
  setText(dom.exportCopy, `Copy ${label}`);
  dom.exportCopy.disabled = false;
  dom.exportTextarea.value = content;
  const dialog = dom.exportDialog;
  if (typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  } else {
    dom.exportTextarea.focus();
    dom.exportTextarea.select();
  }
}

async function copyPendingExport() {
  if (!pendingExport) return;
  const text = pendingExport.content;
  let copied = false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    try {
      dom.exportTextarea.focus();
      dom.exportTextarea.select();
      dom.exportTextarea.setSelectionRange(0, text.length);
      copied = typeof document.execCommand === "function" && document.execCommand("copy");
    } catch {
      copied = false;
    }
  }
  const label = pendingExport.kind.toUpperCase();
  setText(dom.exportCopy, copied ? `Copied ${label}` : `Select all to copy ${label}`);
  if (!copied) {
    dom.exportTextarea.focus();
    dom.exportTextarea.select();
  }
  window.clearTimeout(copyResetTimer);
  copyResetTimer = window.setTimeout(() => {
    if (pendingExport && dom.exportCopy.isConnected)
      setText(dom.exportCopy, `Copy ${pendingExport.kind.toUpperCase()}`);
  }, 2200);
  showToast(copied ? `${label} copied to clipboard.` : `Selected — press Ctrl/⌘ + C to copy.`);
}

function exportSessions(kind) {
  if (!sessions.length) {
    showToast("Nothing to export yet — save a session first.");
    return;
  }
  const isCsv = kind === "csv";
  const content = isCsv ? sessionsToCsv(sessions) : sessionsToJson(sessions);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `kinetic-sessions-${stamp}.${isCsv ? "csv" : "json"}`;
  const mime = isCsv ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";

  if (!storageWorks()) {
    openExportFallback(kind, content, filename);
    return;
  }

  triggerDownload(filename, content, mime);
  showToast(
    `Exported ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"} as ${kind.toUpperCase()}.`,
  );
}

/* ------------------------------- Session timers ------------------------ */

let tickTimer = 0;
let seriesTimer = 0;
let startToken = 0;

function startTimers() {
  stopTimers();
  state.lastTickAt = performance.now();
  tickTimer = window.setInterval(tick, 100);
  seriesTimer = window.setInterval(pushSeriesPoint, SERIES_INTERVAL_MS);
}

function stopTimers() {
  if (tickTimer) window.clearInterval(tickTimer);
  if (seriesTimer) window.clearInterval(seriesTimer);
  tickTimer = 0;
  seriesTimer = 0;
}

function pushSeriesPoint() {
  if (state.status !== "running") return;
  series.push(roundTo(clamp(live.index, 0, 100), 1));
  if (series.length > SERIES_MAX) series.shift();
  chartState.running = true;
  updateChartEmpty();
}

function tick(now = performance.now()) {
  if (state.status !== "running") return;
  const dt = clamp(now - state.lastTickAt, 0, 1000);
  state.lastTickAt = now;
  if (dt > 0) {
    state.elapsedMs += dt;
    const index = clamp(live.index, 0, 100);
    state.intensityTimeSum += index * dt;
    if (index >= ACTIVE_INDEX_THRESHOLD) state.activeMs += dt;
    bucketAccum += index * dt;
    bucketMs += dt;
    if (bucketMs >= BUCKET_MS) {
      rawBuckets.push(roundTo(clamp(bucketAccum / bucketMs, 0, 100), 1));
      if (rawBuckets.length > MAX_RAW_BUCKETS) {
        rawBuckets = downsampleBuckets(rawBuckets, Math.floor(MAX_RAW_BUCKETS / 2));
      }
      bucketAccum = 0;
      bucketMs = 0;
    }
  }
  updateStats();
  paintReadout();
}

function resetSessionState() {
  state.startedAt = null;
  state.elapsedMs = 0;
  state.activeMs = 0;
  state.intensityTimeSum = 0;
  state.peakIndex = 0;
  state.maxSubjects = 0;
  state.lastTickAt = 0;
  rawBuckets = [];
  bucketAccum = 0;
  bucketMs = 0;
  series.length = 0;
  sessionCategoryList = [];
  sessionCategorySet = new Set();
  categoryCounts = new Map();
  tracker.reset();
  demoDetectAt = -Infinity;
  resetLiveValues();
}

function stopSources() {
  if (detectTimer) window.clearTimeout(detectTimer);
  detectTimer = 0;
  detecting = false;
  scene.pause();
  stopTimers();
}

function markRunning() {
  if (state.status === "running") {
    state.lastTickAt = performance.now();
    return;
  }
  state.status = "running";
  startTimers();
  if (state.mode !== "demo") startDetectionLoop();
  renderStatus();
  paintReadout();
  updateStats();
}

/* ------------------------------- Errors -------------------------------- */

function describeSourceError(error, mode) {
  const name = (error && error.name) || "";
  if (mode === "camera") {
    if (name === "InsecureContextError") {
      return "Camera access needs HTTPS or localhost. Switch to Video to analyse a clip, or explore Demo.";
    }
    if (name === "SecurityError" && isSandboxedPreview()) {
      return "Camera is blocked inside this preview sandbox. Open http://localhost:4173 (run npm run dev in motion-tracker) for live camera — or use Video or Demo here.";
    }
    if (name === "NotAllowedError" || name === "SecurityError") {
      return "Camera permission was blocked. Allow camera access in your browser’s site settings, then retry — or switch to Video.";
    }
    if (
      name === "NotFoundError" ||
      name === "DevicesNotFoundError" ||
      name === "OverconstrainedError"
    ) {
      return "No usable camera was found on this device. Switch to Video and choose a clip, or try Demo.";
    }
    if (name === "NotReadableError" || name === "AbortError") {
      return "The camera is busy or couldn’t start. Close other apps using it, then retry.";
    }
    if (name === "NotSupportedError") {
      return "This browser can’t open a camera here. Use Video or Demo instead.";
    }
    return "Couldn’t start the camera. Try again, or use Video instead.";
  }
  if (mode === "video") {
    if (name === "NoVideoError") {
      return "Choose a video clip first — MP4, WebM or MOV works best.";
    }
    if (name === "UnsupportedVideoError") {
      return "That file isn’t a supported video. Pick an MP4, WebM or MOV clip.";
    }
    if (name === "VideoLoadError") {
      return "This clip couldn’t be played here. Try MP4 (H.264) or WebM — or use the demo scene.";
    }
    if (name === "NotAllowedError") {
      return "Playback was blocked. Tap Retry to start the clip.";
    }
    return "Couldn’t play that video. Try another clip, or explore Demo.";
  }
  return "Couldn’t start the demo scene. Tap Retry.";
}

function startErrorActions(mode, error) {
  const name = (error && error.name) || "";
  const blockedBySandbox = mode === "camera" && name === "SecurityError" && isSandboxedPreview();
  const canRetry = name !== "InsecureContextError" && name !== "NotSupportedError" && !blockedBySandbox;
  const retryPrimary =
    name === "NotAllowedError" ||
    name === "SecurityError" ||
    name === "NotReadableError" ||
    name === "TimeoutError";
  const actions = [];
  if (canRetry) {
    actions.push({
      label: "Retry",
      primary: retryPrimary || mode === "demo",
      onClick: startSession,
    });
  }
  if (mode === "video") {
    actions.push({
      label: "Choose video",
      primary: !actions.some((action) => action.primary),
      onClick: openVideoPicker,
    });
    actions.push({
      label: "Try demo",
      onClick: () => switchMode("demo", { autoStart: true }),
    });
  } else if (mode === "camera") {
    actions.push({
      label: "Try video",
      primary: !actions.some((action) => action.primary),
      onClick: () => switchMode("video"),
    });
    actions.push({
      label: "Try demo",
      onClick: () => switchMode("demo", { autoStart: true }),
    });
  } else {
    actions.push({
      label: "Try video",
      onClick: () => switchMode("video"),
    });
    if (canUseCamera()) {
      actions.push({
        label: "Try camera",
        onClick: () => switchMode("camera", { autoStart: true }),
      });
    }
  }
  return actions;
}

function onSourceError(error, kind) {
  stopSources();
  if (kind === "resume") {
    state.status = "paused";
    renderStatus();
    paintReadout();
    updateStats();
    showNotice(describeSourceError(error, state.mode), {
      tone: "error",
      actions: [
        { label: "Retry", primary: true, onClick: resumeSession },
        { label: "Finish & save", onClick: finishSession },
      ],
    });
    return;
  }
  const mode = state.mode;
  resetSessionState();
  state.status = "idle";
  renderStatus();
  paintReadout();
  updateStats();
  showNotice(describeSourceError(error, mode), {
    tone: "error",
    actions: startErrorActions(mode, error),
  });
}

/* ------------------------------- Lifecycle ----------------------------- */

async function acquireSource(kind) {
  const token = ++startToken;
  const mode = state.mode;
  try {
    if (mode === "demo") {
      scene.startDemo({ restart: kind === "start" });
      scene.resumeLoop();
      if (token !== startToken) {
        scene.pause();
        return;
      }
      markRunning();
      return;
    }
    if (mode === "video") {
      if (!scene.hasVideo) throw namedError("NoVideoError", "No video selected");
      await scene.startVideo({ restart: kind === "start" });
      if (token !== startToken) {
        scene.pause();
        return;
      }
      scene.resumeLoop();
      markRunning();
      return;
    }
    if (mode === "camera") {
      if (window.isSecureContext === false) {
        throw namedError("InsecureContextError", "Camera requires a secure context");
      }
      await scene.startCamera(state.facingMode);
      if (token !== startToken) {
        scene.pause();
        return;
      }
      scene.resumeLoop();
      markRunning();
      return;
    }
  } catch (error) {
    if (token !== startToken) return;
    onSourceError(error, kind);
  }
}

function startSession() {
  if (state.status !== "idle") {
    if (state.status === "paused") resumeSession();
    return;
  }
  if (state.mode === "video" && !scene.hasVideo) {
    showNotice("Choose a video clip to track — MP4, WebM or MOV works best.", {
      tone: "warn",
      actions: [
        { label: "Choose video", primary: true, onClick: openVideoPicker },
        { label: "Try demo", onClick: () => switchMode("demo", { autoStart: true }) },
      ],
    });
    openVideoPicker();
    return;
  }
  hideNotice();
  resetSessionState();
  state.startedAt = new Date();
  state.status = "starting";
  renderStatus();
  paintReadout();
  updateStats();
  if (state.mode !== "demo") loadDetector();
  void acquireSource("start");
}

function pauseSession({ auto = false } = {}) {
  if (state.status !== "running") return;
  tick(performance.now());
  startToken += 1;
  state.status = "paused";
  stopSources();
  renderStatus();
  paintReadout();
  updateStats();
  showNotice(
    auto
      ? "Auto-paused while this tab was in the background. Your data is safe — resume when you’re back."
      : "Session paused. Your data is safe — resume when you’re ready.",
    {
      tone: "info",
      actions: [{ label: "Resume", primary: true, onClick: resumeSession }],
    },
  );
}

function resumeSession() {
  if (state.status !== "paused") return;
  hideNotice();
  state.status = "starting";
  renderStatus();
  paintReadout();
  void acquireSource("resume");
}

function makeId() {
  const rand = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  return `s_${Date.now().toString(36)}_${rand}`;
}

function finishSession() {
  if (state.status !== "running" && state.status !== "paused") return;
  if (state.status === "running") tick(performance.now());
  const mode = state.mode;
  const duration = Math.round(state.elapsedMs);
  const buckets = downsampleBuckets(
    bucketMs >= 150 ? [...rawBuckets, roundTo(clamp(bucketAccum / bucketMs, 0, 100), 1)] : rawBuckets,
    48,
  );
  const avgIntensity = state.elapsedMs > 0 ? clamp(state.intensityTimeSum / state.elapsedMs, 0, 100) : 0;
  const recordInput = {
    id: makeId(),
    startedAt: (state.startedAt || new Date()).toISOString(),
    mode,
    elapsedMs: duration,
    activeMs: Math.round(state.activeMs),
    avgIntensity: roundTo(avgIntensity, 1),
    peakIndex: roundTo(state.peakIndex, 1),
    categories: sessionCategoryList.slice(0, MAX_CATEGORIES),
    maxSubjects: state.maxSubjects,
    buckets,
  };

  startToken += 1;
  stopSources();
  hideNotice();

  if (duration < MIN_SAVE_MS) {
    resetSessionState();
    state.status = "idle";
    renderStatus();
    paintReadout();
    updateStats();
    showToast("That was quick — run for at least a second to save a session.");
    return;
  }

  const record = sanitizeSession(recordInput);
  let persisted = false;
  if (record) {
    sessions = [record, ...sessions].slice(0, MAX_SESSIONS);
    persisted = saveSessions(sessions);
  }

  renderHistory();
  resetSessionState();
  state.status = "idle";
  if (state.mode === "demo") scene.startDemo({ restart: true });
  renderStatus();
  paintReadout();
  updateStats();

  if (!record) {
    showToast("Couldn’t save that session — try recording it again.");
  } else if (persisted) {
    const catText = record.categories.length ? ` · ${record.categories.join(", ")}` : "";
    showToast(
      `Saved ${MODE_META[mode].label.toLowerCase()} session · ${formatClock(duration)}${catText}`,
    );
  } else {
    showToast(
      `Saved for this visit · ${formatClock(duration)} — storage is blocked here, so export to keep it.`,
    );
  }
}

function onSceneEnded() {
  if (state.mode !== "camera" && state.mode !== "video") return;
  if (state.status !== "running") return;
  tick(performance.now());
  startToken += 1;
  state.status = "paused";
  stopSources();
  renderStatus();
  paintReadout();
  updateStats();
  showNotice(
    state.mode === "video"
      ? "Video playback stopped unexpectedly. Resume to loop the clip again, or finish and save."
      : "The camera stream ended — it may have been disconnected or taken by another app. Resume to reconnect, or finish and save.",
    {
      tone: "warn",
      actions: [
        { label: "Resume", primary: true, onClick: resumeSession },
        { label: "Finish & save", onClick: finishSession },
      ],
    },
  );
}

/* ------------------------------- Capabilities -------------------------- */

function canUseCamera() {
  return (
    window.isSecureContext !== false &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === "function"
  );
}

/* ------------------------------- Detector ------------------------------ */

function ensureDetector() {
  if (!detector) detector = createDetector({ onStatus: onDetectorStatus });
  return detector;
}

function onDetectorStatus(status, detail) {
  live.detector = status;
  live.detectorError = detail ? detail.message || String(detail) : null;
  if (status === "error") {
    tracker.reset();
    scene.setDetections([]);
    live.subjects = [];
    live.categories = [];
  }
  renderDetectorUI();
  syncSceneUI();
  renderDetectedChips();
  paintReadout();
}

function loadDetector() {
  if (state.mode === "demo") return;
  const d = ensureDetector();
  if (d.status === "error" || d.status === "idle") {
    live.detector = "loading";
    d.load().catch(() => {});
  } else {
    live.detector = d.status;
  }
  renderDetectorUI();
  syncSceneUI();
  renderDetectedChips();
}

function retryDetector() {
  if (state.mode === "demo") return;
  const d = ensureDetector();
  if (d.status === "loading" || d.status === "ready") {
    live.detector = d.status;
    renderDetectorUI();
    syncSceneUI();
    return;
  }
  live.detector = "loading";
  live.detectorError = null;
  renderDetectorUI();
  syncSceneUI();
  renderDetectedChips();
  d.load().catch(() => {});
}

function startDetectionLoop() {
  if (detectTimer) window.clearTimeout(detectTimer);
  detectTimer = 0;
  detecting = false;
  if (state.mode === "demo") return;
  const token = startToken;
  detectTimer = window.setTimeout(() => detectionTick(token), 140);
}

async function detectionTick(token) {
  detectTimer = 0;
  if (token !== startToken || state.status !== "running" || state.mode === "demo") return;
  const tickStarted = performance.now();
  const source = scene.getSourceElement();
  if (detector && detector.status === "ready" && source && !detecting) {
    detecting = true;
    try {
      const predictions = await detector.detect(source, 12);
      if (token === startToken && state.status === "running") {
        const w = scene.sourceWidth || 640;
        const h = scene.sourceHeight || 480;
        const dets = [];
        for (const p of predictions || []) {
          if (!p || typeof p.class !== "string") continue;
          const box = boxFromPixels(p.bbox, w, h);
          if (box) dets.push({ label: p.class, score: p.score, box });
        }
        applyDetections(dets);
      }
    } catch {
      /* Repeated failures flip the detector to error; the loop keeps polling. */
    } finally {
      detecting = false;
    }
  }
  if (token === startToken && state.status === "running") {
    // Keep a steady cadence without stacking work behind slow CPU inference.
    const elapsed = performance.now() - tickStarted;
    const delay = Math.max(120, DETECT_INTERVAL_MS - elapsed);
    detectTimer = window.setTimeout(() => detectionTick(token), delay);
  }
}

function applyDetections(rawDetections, { demo = false } = {}) {
  if (state.status !== "running" && state.status !== "starting") return;
  if (!Array.isArray(rawDetections)) return;
  const now = performance.now();
  const input = [];
  for (const item of rawDetections) {
    if (!item || typeof item.label !== "string" || !item.box) continue;
    const label = item.label.trim().toLowerCase();
    if (!label) continue;
    const score = Number.isFinite(item.score) ? item.score : null;
    if (!demo && score !== null && score < DETECTION_CONFIDENCE) continue;
    input.push({ label, score, box: item.box });
  }

  const tracked = tracker.update(input, now, (box) => scene.motionInBox(box));
  scene.setDetections(tracked);
  live.subjects = tracked;
  if (tracked.length > state.maxSubjects) state.maxSubjects = tracked.length;

  const labels = [];
  const byLabel = new Map();
  for (const item of tracked) {
    const counted = demo || item.score === null || item.score >= CATEGORY_CONFIDENCE;
    if (!counted) continue;
    if (!sessionCategorySet.has(item.label)) {
      if (sessionCategoryList.length >= MAX_CATEGORIES) continue;
      sessionCategorySet.add(item.label);
      sessionCategoryList.push(item.label);
    }
    const entry = categoryCounts.get(item.label) || { count: 0 };
    entry.count = Math.min(9999, entry.count + 1);
    categoryCounts.set(item.label, entry);
    let agg = byLabel.get(item.label);
    if (!agg) {
      agg = { label: item.label, moving: false };
      byLabel.set(item.label, agg);
      labels.push(agg);
    }
    if (item.moving) agg.moving = true;
  }
  live.categories = labels;
  renderDetectedChips();
  updateStats();
}

/* ------------------------------- Video input --------------------------- */

function openVideoPicker() {
  if (state.status !== "idle" || state.mode !== "video") return;
  if (!dom.videoInput) return;
  try {
    dom.videoInput.click();
  } catch {
    /* Some embedded browsers block programmatic file pickers. */
  }
}

async function handleVideoFile(file) {
  if (!file || state.status !== "idle" || state.mode !== "video") return;
  videoLoading = true;
  hideNotice();
  syncSceneUI();
  try {
    const meta = await scene.loadVideoFile(file);
    if (state.mode === "video") {
      live.video = meta;
      await scene.prepareVideoPreview();
      resetLiveValues();
      renderDetectedChips();
      paintReadout();
    }
    updateChartEmpty();
    if (state.mode === "video" && state.status === "idle") {
      showToast(`Loaded ${meta.name} — press Start to track.`);
    }
  } catch (error) {
    if (state.mode === "video") {
      showNotice(describeSourceError(error, "video"), {
        tone: "error",
        actions: [
          { label: "Choose another", primary: true, onClick: openVideoPicker },
          { label: "Try demo", onClick: () => switchMode("demo", { autoStart: true }) },
        ],
      });
    }
  } finally {
    videoLoading = false;
    syncSceneUI();
    updateChartEmpty();
  }
}

/* ------------------------------- Scene stream -------------------------- */

function onSceneMotion(sample) {
  if (!sample) return;
  if (state.status !== "running" && state.status !== "starting") return;
  if (state.status === "starting") markRunning();

  live.camera = {
    diff: Number.isFinite(sample.diff) ? sample.diff : 0,
    activeCells: Number.isFinite(sample.activeCells) ? sample.activeCells : 0,
    totalCells: Number.isFinite(sample.totalCells) ? sample.totalCells : 108,
    centroid: sample.centroid || null,
  };

  const raw = clamp(Number.isFinite(sample.index) ? sample.index : 0, 0, 100);
  ingestIndex(raw, 0.62);

  if (sample.centroid) {
    live.tiltX = clamp((sample.centroid.x - 0.5) * 1.5, -1, 1);
    live.tiltY = clamp((sample.centroid.y - 0.5) * 1.5, -1, 1);
  } else {
    live.tiltX *= 0.88;
    live.tiltY *= 0.88;
  }

  if (state.mode === "demo" && Array.isArray(sample.demoDetections)) {
    applyDetections(sample.demoDetections, { demo: true });
  }
}

/* ------------------------------- Mode switching ------------------------ */

function switchMode(mode, { autoStart = false } = {}) {
  if (!MODES.includes(mode)) return;
  if (state.status !== "idle") return;
  stopSources();
  state.mode = mode;
  resetSessionState();
  hideNotice();
  applyModeUI();
  renderStatus();
  if (autoStart) startSession();
}

function flipCamera() {
  if (state.mode !== "camera") return;
  if (state.status === "running" || state.status === "starting") return;
  state.facingMode = state.facingMode === "user" ? "environment" : "user";
  syncSceneUI();
}

/* ------------------------------- Routing ------------------------------- */

function viewFromHash() {
  const raw = location.hash.replace(/^#\/?/, "").toLowerCase();
  return VIEWS.includes(raw) ? raw : null;
}

function setView(view, { scroll = true } = {}) {
  const next = VIEWS.includes(view) ? view : "track";
  const changed = state.view !== next;
  state.view = next;
  dom.viewTrack.hidden = next !== "track";
  dom.viewSessions.hidden = next !== "sessions";
  dom.viewGuide.hidden = next !== "guide";
  document.querySelectorAll("[data-nav]").forEach((link) => {
    const active = link.dataset.nav === next;
    link.classList.toggle("is-active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const titles = {
    track: "Kinetic — Motion & object lab",
    sessions: "Sessions — Kinetic Motion Lab",
    guide: "Guide — Kinetic Motion Lab",
  };
  document.title = titles[next];
  if (next === "sessions") renderHistory();
  if (scroll && changed) window.scrollTo(0, 0);
}

function goToView(view) {
  const next = VIEWS.includes(view) ? view : "track";
  if (location.hash !== `#${next}`) location.hash = `#${next}`;
  setView(next);
}

function openTracker({ scroll = false, focus = false } = {}) {
  goToView("track");
  if (!scroll) return;
  requestAnimationFrame(() => {
    dom.tracker.scrollIntoView({
      behavior: REDUCED_MOTION.matches ? "auto" : "smooth",
      block: "start",
    });
    if (focus) dom.toggleBtn.focus({ preventScroll: true });
  });
}

function onHeroAction() {
  if (state.status === "idle") {
    startSession();
    dom.tracker.scrollIntoView({
      behavior: REDUCED_MOTION.matches ? "auto" : "smooth",
      block: "start",
    });
  } else if (state.status === "running") {
    pauseSession();
  } else if (state.status === "paused") {
    resumeSession();
  }
}

/* ------------------------------- Keyboard ------------------------------ */

function isInteractiveTarget(target) {
  return !!(
    target instanceof Element &&
    target.closest(
      "input, textarea, select, button, a, summary, [contenteditable='true'], [role='button'], dialog",
    )
  );
}

function onKeydown(event) {
  if (event.code !== "Space" && event.key !== " ") return;
  if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (dom.confirmDialog.open || dom.exportDialog.open) return;
  if (isInteractiveTarget(event.target) || isInteractiveTarget(document.activeElement)) return;
  if (state.view !== "track") return;
  if (state.status === "starting") return;
  event.preventDefault();
  if (state.status === "idle") startSession();
  else if (state.status === "running") pauseSession();
  else if (state.status === "paused") resumeSession();
}

/* ------------------------------- PWA ----------------------------------- */

function wireInstall() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.deferredPrompt = event;
    setHidden(dom.installBtn, false);
  });

  dom.installBtn.addEventListener("click", async () => {
    const promptEvent = state.deferredPrompt;
    if (!promptEvent) return;
    state.deferredPrompt = null;
    setHidden(dom.installBtn, true);
    try {
      promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice && choice.outcome === "accepted") {
        showToast("Installing Kinetic — look for it on your home screen.");
      }
    } catch {
      showToast("Install wasn’t available right now.");
    }
  });

  window.addEventListener("appinstalled", () => {
    state.deferredPrompt = null;
    setHidden(dom.installBtn, true);
    showToast("Kinetic installed. It works offline too.");
  });
}

function registerServiceWorker() {
  try {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
    const register = () => {
      try {
        navigator.serviceWorker.register("./sw.js").catch(() => {});
      } catch {
        /* sandboxed frames and restricted hosts can reject access */
      }
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  } catch {
    /* reading navigator.serviceWorker itself can throw in preview sandboxes */
  }
}

function wireSkipLink() {
  const main = document.getElementById("main");
  const skip = document.querySelector(".skip-link");
  if (!main || !skip) return;
  main.setAttribute("tabindex", "-1");
  skip.addEventListener("click", (event) => {
    event.preventDefault();
    main.focus({ preventScroll: true });
    main.scrollIntoView({
      behavior: REDUCED_MOTION.matches ? "auto" : "smooth",
      block: "start",
    });
  });
}

/* ------------------------------- Wiring -------------------------------- */

function wireEvents() {
  dom.modeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.status !== "idle") return;
      switchMode(btn.dataset.mode);
    });
  });

  dom.toggleBtn.addEventListener("click", () => {
    if (state.status === "idle") startSession();
    else if (state.status === "running") pauseSession();
    else if (state.status === "paused") resumeSession();
  });

  dom.finishBtn.addEventListener("click", finishSession);
  dom.heroStartBtn.addEventListener("click", onHeroAction);
  dom.flipCameraBtn.addEventListener("click", flipCamera);

  dom.pickVideoBtn.addEventListener("click", openVideoPicker);
  dom.videoChooseBtn.addEventListener("click", openVideoPicker);
  dom.videoInput.addEventListener("change", () => {
    const file = dom.videoInput.files && dom.videoInput.files[0];
    dom.videoInput.value = "";
    if (file) void handleVideoFile(file);
  });
  dom.retryDetectorBtn.addEventListener("click", retryDetector);

  dom.sessionsList.addEventListener("click", (event) => {
    const button =
      event.target instanceof Element ? event.target.closest('[data-action="delete"]') : null;
    if (!button || !dom.sessionsList.contains(button)) return;
    requestDeleteSession(button.dataset.id);
  });

  dom.clearAllBtn.addEventListener("click", requestClearAll);
  dom.exportCsvBtn.addEventListener("click", () => exportSessions("csv"));
  dom.exportJsonBtn.addEventListener("click", () => exportSessions("json"));
  dom.sessionsEmptyBtn.addEventListener("click", () => openTracker({ scroll: true, focus: true }));
  dom.guideTryBtn.addEventListener("click", () => openTracker({ scroll: true, focus: true }));

  dom.dialogCancel.addEventListener("click", () => closeConfirm(false));
  dom.dialogConfirm.addEventListener("click", () => closeConfirm(true));
  dom.confirmDialog.addEventListener("click", (event) => {
    if (event.target === dom.confirmDialog) closeConfirm(false);
  });
  dom.confirmDialog.addEventListener("close", () => {
    state.confirmAction = null;
  });

  dom.exportClose.addEventListener("click", () => dom.exportDialog.close("close"));
  dom.exportCopy.addEventListener("click", () => {
    void copyPendingExport();
  });
  dom.exportDownload.addEventListener("click", () => {
    if (!pendingExport) return;
    const mime =
      pendingExport.kind === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";
    triggerDownload(pendingExport.filename, pendingExport.content, mime);
    showToast("Download requested — if no file appears, use Copy instead.");
  });
  dom.exportDialog.addEventListener("click", (event) => {
    if (event.target === dom.exportDialog) dom.exportDialog.close("close");
  });
  dom.exportDialog.addEventListener("close", () => {
    window.clearTimeout(copyResetTimer);
    pendingExport = null;
  });

  window.addEventListener("hashchange", () => {
    const view = viewFromHash();
    if (view) setView(view);
  });

  window.addEventListener("keydown", onKeydown);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && state.status === "running") pauseSession({ auto: true });
  });

  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    sessions = loadSessions();
    renderHistory();
  });

  let scrollFrame = 0;
  window.addEventListener(
    "scroll",
    () => {
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        dom.topbar.classList.toggle("is-scrolled", window.scrollY > 8);
      });
    },
    { passive: true },
  );

  wireSkipLink();
  wireInstall();
  registerServiceWorker();
}

/* ------------------------------- Init ---------------------------------- */

function init() {
  if (dom.year) dom.year.textContent = String(new Date().getFullYear());
  const initialMode = defaultMode();
  state.mode = MODES.includes(initialMode) ? initialMode : "demo";
  sessions = loadSessions();

  const initialView = viewFromHash();
  if (!initialView) {
    try {
      history.replaceState(null, "", `${location.pathname}${location.search}#track`);
    } catch {
      /* ignore restricted history environments */
    }
  }

  wireEvents();
  applyModeUI();
  renderHistory();
  setView(initialView || "track", { scroll: false });
  renderStatus();
  paintReadout();
  updateStats();
  dom.topbar.classList.toggle("is-scrolled", window.scrollY > 8);
}

init();
