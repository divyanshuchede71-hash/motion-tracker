/**
 * On-device scene tracker: live camera, uploaded video files and a synthetic
 * demo scene all feed one frame-difference motion engine. Frames are drawn to
 * a tiny in-memory 96×72 canvas for luminance differencing; object boxes come
 * from the detector layer (or the demo scene). Nothing leaves the device.
 */
import {
  cameraDiffToIndex,
  clamp,
  roundTo,
  CAMERA_COLS,
  CAMERA_ROWS,
  MOTION_CELL_THRESHOLD,
  DEMO_WIDTH,
  DEMO_HEIGHT,
  demoSceneAt,
  motionInBox,
} from "./signal.js";

const WORK_W = 96;
const WORK_H = 72;
const FRAME_INTERVAL_MS = 33; // ~30 fps
const CELL_THRESHOLD = MOTION_CELL_THRESHOLD;
const CELL_FULL = 0.1;

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function namedError(name, message) {
  const error = new Error(message || name);
  error.name = name;
  return error;
}

function waitForMedia(video, events, timeoutMs, { check, errorName = "VideoLoadError" } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof check === "function" && check()) {
      resolve();
      return;
    }
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      for (const event of events) video.removeEventListener(event, onReady);
      video.removeEventListener("error", onError);
    };
    const onReady = () => {
      if (settled) return;
      if (typeof check === "function" && !check()) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(namedError(errorName, (video.error && video.error.message) || "Video failed to load"));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(namedError(errorName, "Timed out loading video"));
    }, timeoutMs);
    for (const event of events) video.addEventListener(event, onReady);
    video.addEventListener("error", onError);
  });
}

function drawDemoBackground(ctx, W, H) {
  const horizon = H * 0.62;
  const roadEnd = H * 0.8;

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#0b1016");
  bg.addColorStop(0.62, "#0d131a");
  bg.addColorStop(1, "#090b0e");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Warm glow near the horizon.
  const glow = ctx.createRadialGradient(W * 0.55, horizon, 4, W * 0.55, horizon, W * 0.55);
  glow.addColorStop(0, "rgba(255, 146, 114, 0.10)");
  glow.addColorStop(0.55, "rgba(255, 146, 114, 0.035)");
  glow.addColorStop(1, "rgba(255, 146, 114, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Skyline silhouette with a few lit windows.
  const buildings = [
    [0, 54, 92], [46, 36, 62], [78, 58, 112], [130, 40, 74], [164, 66, 100],
    [222, 38, 68], [256, 58, 124], [308, 46, 82], [348, 64, 104], [404, 42, 72], [440, 48, 94],
  ];
  for (let i = 0; i < buildings.length; i++) {
    const [x, w, h] = buildings[i];
    const top = horizon - h;
    ctx.fillStyle = i % 2 === 0 ? "rgba(255, 255, 255, 0.045)" : "rgba(255, 255, 255, 0.028)";
    ctx.fillRect(x, top, w, h);
    ctx.fillStyle = "rgba(134, 215, 255, 0.16)";
    for (let row = 0; row < Math.floor(h / 22); row++) {
      for (let col = 0; col < Math.floor(w / 18); col++) {
        if ((row * 7 + col * 5 + i * 3) % 4 === 0) {
          ctx.fillRect(x + 7 + col * 17, top + 9 + row * 21, 6, 7);
        }
      }
    }
  }

  // Road.
  ctx.fillStyle = "#080b0e";
  ctx.fillRect(0, horizon, W, roadEnd - horizon);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, horizon + 0.5);
  ctx.lineTo(W, horizon + 0.5);
  ctx.stroke();

  // Lane dashes.
  const laneY = Math.round(horizon + (roadEnd - horizon) * 0.52) + 0.5;
  ctx.strokeStyle = "rgba(243, 241, 233, 0.2)";
  ctx.lineWidth = 2;
  ctx.setLineDash([18, 16]);
  ctx.beginPath();
  ctx.moveTo(0, laneY);
  ctx.lineTo(W, laneY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Pavement.
  const pave = ctx.createLinearGradient(0, roadEnd, 0, H);
  pave.addColorStop(0, "#10161b");
  pave.addColorStop(1, "#0b0f13");
  ctx.fillStyle = pave;
  ctx.fillRect(0, roadEnd, W, H - roadEnd);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
  ctx.beginPath();
  ctx.moveTo(0, roadEnd + 0.5);
  ctx.lineTo(W, roadEnd + 0.5);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.03)";
  for (let y = roadEnd + 18; y < H; y += 18) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
    ctx.stroke();
  }
}

function drawDemoCar(ctx, car, W, H) {
  const bx = car.box.x * W;
  const by = car.box.y * H;
  const bw = car.box.w * W;
  const bh = car.box.h * H;
  if (bx > W + 8 || bx + bw < -8) return;

  // Ground shadow.
  ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
  ctx.beginPath();
  ctx.ellipse(bx + bw * 0.5, by + bh * 0.95, bw * 0.47, bh * 0.11, 0, 0, Math.PI * 2);
  ctx.fill();

  // Speed streaks behind the car.
  ctx.strokeStyle = "rgba(255, 146, 114, 0.22)";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(bx - bw * 0.2, by + bh * 0.48);
  ctx.lineTo(bx - bw * 0.04, by + bh * 0.48);
  ctx.moveTo(bx - bw * 0.13, by + bh * 0.63);
  ctx.lineTo(bx - bw * 0.02, by + bh * 0.63);
  ctx.stroke();

  // Cabin.
  const cabX = bx + bw * 0.25;
  const cabY = by + bh * 0.08;
  const cabW = bw * 0.46;
  const cabH = bh * 0.4;
  const cabGrad = ctx.createLinearGradient(0, cabY, 0, cabY + cabH);
  cabGrad.addColorStop(0, "#1d2833");
  cabGrad.addColorStop(1, "#111820");
  ctx.fillStyle = cabGrad;
  roundRectPath(ctx, cabX, cabY, cabW, cabH, bh * 0.16);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 146, 114, 0.75)";
  ctx.lineWidth = 1.6;
  roundRectPath(ctx, cabX, cabY, cabW, cabH, bh * 0.16);
  ctx.stroke();
  ctx.fillStyle = "rgba(134, 215, 255, 0.3)";
  roundRectPath(ctx, cabX + cabW * 0.12, cabY + cabH * 0.2, cabW * 0.32, cabH * 0.56, 3);
  ctx.fill();
  roundRectPath(ctx, cabX + cabW * 0.54, cabY + cabH * 0.2, cabW * 0.32, cabH * 0.56, 3);
  ctx.fill();

  // Body.
  const bodyX = bx + bw * 0.02;
  const bodyY = by + bh * 0.36;
  const bodyW = bw * 0.96;
  const bodyH = bh * 0.46;
  const bodyGrad = ctx.createLinearGradient(0, bodyY, 0, bodyY + bodyH);
  bodyGrad.addColorStop(0, "#ffb391");
  bodyGrad.addColorStop(0.5, "#ff8f69");
  bodyGrad.addColorStop(1, "#e86740");
  ctx.fillStyle = bodyGrad;
  roundRectPath(ctx, bodyX, bodyY, bodyW, bodyH, bh * 0.2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 1.2;
  roundRectPath(ctx, bodyX, bodyY, bodyW, bodyH, bh * 0.2);
  ctx.stroke();

  // Headlight glow.
  const light = ctx.createRadialGradient(bx + bw * 0.94, bodyY + bodyH * 0.46, 1, bx + bw * 0.94, bodyY + bodyH * 0.46, bw * 0.16);
  light.addColorStop(0, "rgba(255, 233, 176, 0.55)");
  light.addColorStop(1, "rgba(255, 233, 176, 0)");
  ctx.fillStyle = light;
  ctx.beginPath();
  ctx.arc(bx + bw * 0.94, bodyY + bodyH * 0.46, bw * 0.16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffe9b0";
  ctx.beginPath();
  ctx.arc(bx + bw * 0.94, bodyY + bodyH * 0.46, 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ff6b5d";
  ctx.beginPath();
  ctx.arc(bx + bw * 0.765, bodyY + bodyH * 0.48, 2, 0, Math.PI * 2);
  ctx.fill();

  // Wheels.
  const wheelR = bh * 0.2;
  for (const pos of [0.24, 0.78]) {
    const wx = bx + bw * pos;
    const wy = by + bh * 0.84;
    ctx.fillStyle = "#07090b";
    ctx.beginPath();
    ctx.arc(wx, wy, wheelR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(243, 241, 233, 0.55)";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(wx, wy, wheelR * 0.58, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(243, 241, 233, 0.75)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(wx + Math.cos(car.wheelAngle) * wheelR * 0.5, wy + Math.sin(car.wheelAngle) * wheelR * 0.5);
    ctx.lineTo(wx - Math.cos(car.wheelAngle) * wheelR * 0.5, wy - Math.sin(car.wheelAngle) * wheelR * 0.5);
    ctx.stroke();
  }
}

function drawDemoPerson(ctx, person, W, H) {
  const bx = person.box.x * W;
  const by = person.box.y * H;
  const bw = person.box.w * W;
  const bh = person.box.h * H;
  const cx = bx + bw / 2;
  const stride = person.stride;

  // Ground shadow.
  ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
  ctx.beginPath();
  ctx.ellipse(cx, by + bh + 1, bw * 0.44, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const limb = Math.max(3.4, bw * 0.13);
  const cream = "#f3f1e9";

  const hipY = by + bh * 0.58;
  const shoulderY = by + bh * 0.28;
  const legLen = by + bh - hipY - 2;
  const armLen = bh * 0.28;

  // Legs (simple two-segment limbs).
  for (const side of [-1, 1]) {
    const hx = cx + side * bw * 0.09;
    const angle = (side === -1 ? 1 : -1) * stride * 0.55;
    const footX = hx + Math.sin(angle) * legLen;
    const footY = Math.min(by + bh, hipY + Math.cos(angle) * legLen);
    const kneeX = (hx + footX) / 2 + side * 2;
    const kneeY = (hipY + footY) / 2 + 4;
    ctx.strokeStyle = cream;
    ctx.lineWidth = limb;
    ctx.beginPath();
    ctx.moveTo(hx, hipY);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(footX, footY);
    ctx.stroke();
    // Shoe.
    ctx.lineWidth = limb * 0.9;
    ctx.beginPath();
    ctx.moveTo(footX, footY);
    ctx.lineTo(footX + (side === -1 ? -5 : 5), footY + 1.5);
    ctx.stroke();
  }

  // Torso.
  ctx.strokeStyle = cream;
  ctx.lineWidth = limb * 1.45;
  ctx.beginPath();
  ctx.moveTo(cx, shoulderY);
  ctx.lineTo(cx, hipY);
  ctx.stroke();

  // Arms.
  for (const side of [-1, 1]) {
    const sx = cx + side * bw * 0.13;
    const sy = shoulderY + bh * 0.02;
    const angle = side * 0.32 + (side === 1 ? -stride : stride) * 0.8;
    const handX = sx + Math.sin(angle) * armLen;
    const handY = sy + Math.cos(angle) * armLen;
    const elbowX = (sx + handX) / 2 + side * 2.5;
    const elbowY = (sy + handY) / 2;
    ctx.strokeStyle = cream;
    ctx.lineWidth = limb;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(elbowX, elbowY);
    ctx.lineTo(handX, handY);
    ctx.stroke();
  }

  // Scarf accent.
  ctx.strokeStyle = "#ff9272";
  ctx.lineWidth = limb * 1.15;
  ctx.beginPath();
  ctx.moveTo(cx - bw * 0.16, shoulderY + 1);
  ctx.lineTo(cx + bw * 0.16, shoulderY + 1);
  ctx.stroke();

  // Head.
  ctx.fillStyle = cream;
  ctx.beginPath();
  ctx.arc(cx, by + bh * 0.12, bw * 0.19, 0, Math.PI * 2);
  ctx.fill();
  // Tiny ear/face hint.
  ctx.fillStyle = "#0b0f13";
  ctx.beginPath();
  ctx.arc(cx + person.direction * bw * 0.07, by + bh * 0.115, bw * 0.028, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

export class SceneTracker {
  constructor({ video, demoCanvas, overlay, frameEl, onMotion, onEnded }) {
    this.video = video;
    this.demoCanvas = demoCanvas;
    this.overlay = overlay;
    this.frameEl = frameEl;
    this.onMotion = onMotion;
    this.onEnded = onEnded;

    this.cols = CAMERA_COLS;
    this.rows = CAMERA_ROWS;
    this.overlayCtx = overlay.getContext("2d");
    this.work = document.createElement("canvas");
    this.work.width = WORK_W;
    this.work.height = WORK_H;
    this.workCtx = this.work.getContext("2d", { willReadFrequently: true });

    if (this.demoCanvas) {
      this.demoCanvas.width = DEMO_WIDTH;
      this.demoCanvas.height = DEMO_HEIGHT;
      this.demoCtx = this.demoCanvas.getContext("2d");
    }

    this.stream = null;
    this.source = null; // camera | video | demo
    this.videoUrl = null;
    this.videoMeta = null;
    this.sourceWidth = 0;
    this.sourceHeight = 0;
    this.demoTimeMs = 0;
    this.running = false;
    this.raf = 0;
    this.facingMode = "environment";
    this.accent = { r: 134, g: 215, b: 255 };
    this.detections = [];
    this._tick = this._tick.bind(this);
    this._stopping = false;

    this.cellSmooth = new Float32Array(this.cols * this.rows);
    this.cellMap = new Uint16Array(WORK_W * WORK_H);
    this.cellCounts = new Float32Array(this.cols * this.rows);
    for (let y = 0; y < WORK_H; y++) {
      const cy = Math.min(this.rows - 1, Math.floor((y * this.rows) / WORK_H));
      for (let x = 0; x < WORK_W; x++) {
        const cx = Math.min(this.cols - 1, Math.floor((x * this.cols) / WORK_W));
        const idx = cy * this.cols + cx;
        this.cellMap[y * WORK_W + x] = idx;
        this.cellCounts[idx] += 1;
      }
    }
    this._cellSums = new Float32Array(this.cols * this.rows);
    this._resetBuffers();

    if (this.video) {
      this.video.addEventListener("error", () => {
        if (this.source === "video" && this.running) this.onEnded?.();
      });
    }
  }

  setAccent({ r, g, b }) {
    this.accent = { r, g, b };
  }

  get isLive() {
    if (this.source === "camera") {
      return (
        !!this.stream &&
        this.stream.getVideoTracks().some((track) => track.readyState === "live")
      );
    }
    if (this.source === "video") return !!this.videoUrl && this.video.readyState >= 2;
    if (this.source === "demo") return true;
    return false;
  }

  get hasVideo() {
    return !!this.videoUrl && !!this.videoMeta;
  }

  setDetections(detections) {
    this.detections = Array.isArray(detections) ? detections : [];
  }

  motionInBox(box) {
    return motionInBox(this.cellSmooth, this.cols, this.rows, box);
  }

  getSourceElement() {
    if (this.source === "demo") return this.demoCanvas;
    if (
      (this.source === "camera" || this.source === "video") &&
      this.video.readyState >= 2 &&
      this.video.videoWidth
    ) {
      return this.video;
    }
    return null;
  }

  _applyAspect(width, height) {
    this.sourceWidth = width || 4;
    this.sourceHeight = height || 3;
    if (this.frameEl) {
      this.frameEl.style.aspectRatio = `${this.sourceWidth} / ${this.sourceHeight}`;
    }
  }

  _releaseCamera() {
    const stream = this.stream;
    this.stream = null;
    if (stream) {
      for (const track of stream.getVideoTracks()) {
        try {
          track.stop();
        } catch {
          /* noop */
        }
      }
    }
    if (this.video && this.video.srcObject) {
      try {
        this.video.pause();
      } catch {
        /* noop */
      }
      this.video.srcObject = null;
    }
  }

  async startCamera(facingMode = this.facingMode) {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      throw namedError("NotSupportedError", "Camera API unavailable");
    }
    this.pauseLoop();
    this._releaseCamera();
    this.facingMode = facingMode;

    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 24, max: 30 },
      },
    };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      if (error && (error.name === "OverconstrainedError" || error.name === "TypeError")) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      } else {
        throw error;
      }
    }

    // Detach any uploaded video before attaching the live stream.
    try {
      this.video.pause();
    } catch {
      /* noop */
    }
    this.video.removeAttribute("src");
    try {
      this.video.load();
    } catch {
      /* noop */
    }

    this.stream = stream;
    this.source = "camera";
    this._stopping = false;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        if (!this._stopping && this.stream === stream) {
          this.pause();
          this.onEnded?.();
        }
      });
    }

    this.video.srcObject = stream;
    this.video.muted = true;
    this.video.playsInline = true;
    try {
      await this.video.play();
    } catch {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(namedError("NotReadableError", "Video playback did not start")), 2500);
        const onReady = () => {
          clearTimeout(timer);
          this.video.play().then(resolve).catch(reject);
        };
        if (this.video.readyState >= 2) onReady();
        else this.video.addEventListener("loadeddata", onReady, { once: true });
      });
    }
    if (!this.video.videoWidth) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        this.video.addEventListener(
          "loadedmetadata",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }

    const width = this.video.videoWidth || 640;
    const height = this.video.videoHeight || 480;
    this._applyAspect(width, height);
    this._resetBuffers();
    this.detections = [];
    return { width, height, facingMode: this.facingMode };
  }

  async _attachVideoUrl(url) {
    this._releaseCamera();
    try {
      this.video.pause();
    } catch {
      /* noop */
    }
    this.video.removeAttribute("src");
    this.video.src = url;
    this.video.loop = true;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.preload = "auto";
    try {
      this.video.load();
    } catch {
      /* noop */
    }
    await waitForMedia(this.video, ["loadedmetadata", "loadeddata", "canplay"], 9000, {
      errorName: "VideoLoadError",
      check: () => this.video.readyState >= 1 && this.video.videoWidth > 0 && this.video.videoHeight > 0,
    });
  }

  async loadVideoFile(file) {
    if (!file) throw namedError("NoVideoError", "No video selected");
    const typeOk = typeof file.type === "string" && file.type.startsWith("video/");
    const nameOk = /\.(mp4|m4v|webm|mov|ogv|ogg)$/i.test(file.name || "");
    if (!typeOk && !nameOk) {
      throw namedError("UnsupportedVideoError", "Choose a video file (MP4, WebM or MOV)");
    }

    this.pauseLoop();
    this._releaseCamera();
    try {
      this.video.pause();
    } catch {
      /* noop */
    }

    const prevUrl = this.videoUrl;
    const prevMeta = this.videoMeta;
    const prevSource = this.source;
    const url = URL.createObjectURL(file);
    try {
      await this._attachVideoUrl(url);
      const meta = {
        name: file.name || "Video clip",
        size: Number.isFinite(file.size) ? file.size : 0,
        type: file.type || "",
        width: this.video.videoWidth,
        height: this.video.videoHeight,
        duration: Number.isFinite(this.video.duration) ? this.video.duration : 0,
      };
      if (!meta.width || !meta.height) {
        throw namedError("VideoLoadError", "That video has no picture track");
      }
      this.videoUrl = url;
      this.videoMeta = meta;
      this.source = "video";
      this._applyAspect(meta.width, meta.height);
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      return meta;
    } catch (error) {
      URL.revokeObjectURL(url);
      if (prevUrl) {
        try {
          await this._attachVideoUrl(prevUrl);
          this.videoUrl = prevUrl;
          this.videoMeta = prevMeta;
          this.source = prevSource === "camera" || prevSource === "demo" ? prevSource : "video";
          if (prevMeta) this._applyAspect(prevMeta.width, prevMeta.height);
        } catch {
          this.videoUrl = null;
          this.videoMeta = null;
          this.source = null;
        }
      } else {
        this.video.removeAttribute("src");
        try {
          this.video.load();
        } catch {
          /* noop */
        }
        this.videoUrl = null;
        this.videoMeta = null;
        if (this.source === "video") this.source = null;
      }
      throw error && error.name ? error : namedError("VideoLoadError", "Could not load video");
    }
  }

  async startVideo({ restart = false } = {}) {
    if (!this.videoUrl || !this.videoMeta) {
      throw namedError("NoVideoError", "No video selected");
    }
    this.pauseLoop();
    this._releaseCamera();
    this.source = "video";
    this._stopping = false;

    if (this.video.src !== this.videoUrl || this.video.readyState < 1) {
      await this._attachVideoUrl(this.videoUrl);
    }
    this._applyAspect(this.videoMeta.width, this.videoMeta.height);
    this.video.loop = true;
    this.video.muted = true;
    this.video.playsInline = true;
    if (restart) {
      try {
        this.video.currentTime = 0;
      } catch {
        /* noop */
      }
    } else if (
      Number.isFinite(this.video.duration) &&
      this.video.duration > 0 &&
      this.video.currentTime >= this.video.duration - 0.05
    ) {
      try {
        this.video.currentTime = 0;
      } catch {
        /* noop */
      }
    }
    if (this.video.readyState < 2) {
      await waitForMedia(this.video, ["loadeddata", "canplay"], 5000, {
        errorName: "VideoLoadError",
        check: () => this.video.readyState >= 2,
      });
    }
    try {
      await this.video.play();
    } catch (error) {
      throw namedError((error && error.name) || "NotAllowedError", "Video playback was blocked");
    }
    this._resetBuffers();
    this.detections = [];
    return { ...this.videoMeta };
  }

  /** Re-attach a previously loaded clip and show its first frame without playing. */
  async prepareVideoPreview() {
    if (!this.hasVideo) return false;
    this.pauseLoop();
    this._releaseCamera();
    this._stopping = true;
    try {
      if (this.video.src !== this.videoUrl || this.video.readyState < 1) {
        await this._attachVideoUrl(this.videoUrl);
      }
      this.source = "video";
      this._applyAspect(this.videoMeta.width, this.videoMeta.height);
      try {
        this.video.pause();
        this.video.currentTime = 0;
      } catch {
        /* noop */
      }
      this._resetBuffers();
      this.detections = [];
      this._clearOverlay();
      if (this.video.readyState < 2) {
        await waitForMedia(this.video, ["loadeddata", "canplay"], 4000, {
          check: () => this.video.readyState >= 2,
        }).catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  startDemo({ restart = false } = {}) {
    this.pauseLoop();
    this._releaseCamera();
    try {
      this.video.pause();
    } catch {
      /* noop */
    }
    this.source = "demo";
    this._stopping = false;
    if (restart) this.demoTimeMs = 0;
    this._applyAspect(DEMO_WIDTH, DEMO_HEIGHT);
    this._resetBuffers();
    this.detections = [];
    this._renderDemo(this.demoTimeMs);
    return { width: DEMO_WIDTH, height: DEMO_HEIGHT, duration: 0 };
  }

  resumeLoop() {
    if (this.running || !this.isLive) return;
    this.running = true;
    this._lastFrame = 0;
    this._lastDemoNow = 0;
    this.raf = requestAnimationFrame(this._tick);
  }

  pauseLoop() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Releases the camera/playback and clears the preview. Keeps uploaded video loaded. */
  pause() {
    this.pauseLoop();
    this._stopping = true;
    this._releaseCamera();
    try {
      this.video.pause();
    } catch {
      /* noop */
    }
    this._resetBuffers();
    this.detections = [];
    this._clearOverlay();
  }

  _resetBuffers() {
    this.prevLuma = null;
    this.luma = null;
    this.smoothDiff = 0;
    this.cellSmooth.fill(0);
    this._cellSums.fill(0);
    this._lastFrame = 0;
    this._lastDemoNow = 0;
  }

  _clearOverlay() {
    const { width, height } = this.overlay;
    if (width && height) {
      const ctx = this.overlayCtx;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.restore();
    }
  }

  _tick(now) {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this._tick);
    if (now - this._lastFrame < FRAME_INTERVAL_MS) return;

    if (this.source === "demo") {
      const dt = this._lastDemoNow ? clamp(now - this._lastDemoNow, 0, 120) : 0;
      this._lastDemoNow = now;
      this._lastFrame = now;
      this.demoTimeMs += dt;
      this._renderDemo(this.demoTimeMs);
      this._processFrame(true);
      return;
    }

    if (!this.video || this.video.readyState < 2 || !this.video.videoWidth) return;
    this._lastFrame = now;
    this._processFrame(false);
  }

  _processFrame(isDemo) {
    const sourceEl = isDemo ? this.demoCanvas : this.video;
    if (!sourceEl) return;
    const cols = this.cols;
    const rows = this.rows;
    const cellCount = cols * rows;

    try {
      this.workCtx.drawImage(sourceEl, 0, 0, WORK_W, WORK_H);
    } catch {
      return;
    }
    const pixels = this.workCtx.getImageData(0, 0, WORK_W, WORK_H).data;
    const luma = this.luma || (this.luma = new Uint8Array(WORK_W * WORK_H));
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      luma[i] = (pixels[p] * 77 + pixels[p + 1] * 150 + pixels[p + 2] * 29) >> 8;
    }

    if (!this.prevLuma) {
      this.prevLuma = luma.slice();
      this.cellSmooth.fill(0);
      this.smoothDiff = 0;
      this._clearOverlay();
      this.onMotion?.({
        index: 0,
        diff: 0,
        activeCells: 0,
        totalCells: cellCount,
        centroid: null,
        bounds: null,
        demoDetections: isDemo ? demoSceneAt(this.demoTimeMs).detections : undefined,
      });
      return;
    }

    const sums = this._cellSums;
    sums.fill(0);
    const prev = this.prevLuma;
    const map = this.cellMap;
    let total = 0;
    for (let i = 0; i < luma.length; i++) {
      const d = Math.abs(luma[i] - prev[i]);
      total += d;
      sums[map[i]] += d;
    }
    this.prevLuma.set(luma);

    // The synthetic demo has small subjects, so lift its mean difference to
    // produce a lively 0–100 signal like a full-frame camera scene would.
    const meanDiff = (total / luma.length / 255) * (isDemo ? 8 : 1);
    this.smoothDiff = this.smoothDiff * 0.6 + meanDiff * 0.4;

    let activeCells = 0;
    let weightSum = 0;
    let cx = 0;
    let cy = 0;
    let minX = cols;
    let maxX = -1;
    let minY = rows;
    let maxY = -1;
    for (let c = 0; c < cellCount; c++) {
      const cellDiff = sums[c] / this.cellCounts[c] / 255;
      const smoothed = this.cellSmooth[c] * 0.56 + cellDiff * 0.44;
      this.cellSmooth[c] = smoothed;
      if (smoothed > CELL_THRESHOLD) {
        activeCells++;
        const col = c % cols;
        const row = (c / cols) | 0;
        if (col < minX) minX = col;
        if (col > maxX) maxX = col;
        if (row < minY) minY = row;
        if (row > maxY) maxY = row;
        const weight = smoothed - CELL_THRESHOLD * 0.5;
        weightSum += weight;
        cx += ((col + 0.5) / cols) * weight;
        cy += ((row + 0.5) / rows) * weight;
      }
    }

    const centroid = weightSum > 0 ? { x: cx / weightSum, y: cy / weightSum } : null;
    const bounds = activeCells > 0 ? { minX, maxX, minY, maxY } : null;
    const index = cameraDiffToIndex(this.smoothDiff);

    this._drawOverlay(activeCells, bounds, centroid);
    this.onMotion?.({
      index,
      diff: roundTo(this.smoothDiff, 4),
      activeCells,
      totalCells: cellCount,
      centroid,
      bounds,
      demoDetections: isDemo ? demoSceneAt(this.demoTimeMs).detections : undefined,
    });
  }

  _renderDemo(ms) {
    const ctx = this.demoCtx;
    const canvas = this.demoCanvas;
    if (!ctx || !canvas) return;
    const W = canvas.width;
    const H = canvas.height;
    const scene = demoSceneAt(ms);
    ctx.save();
    drawDemoBackground(ctx, W, H);
    drawDemoCar(ctx, scene.car, W, H);
    drawDemoPerson(ctx, scene.person, W, H);
    // Gentle vignette.
    const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, W * 0.72);
    vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
    vignette.addColorStop(1, "rgba(0, 0, 0, 0.32)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  _drawOverlay(activeCells, bounds, centroid) {
    const frame = this.frameEl;
    if (!frame) return;
    const rect = this.overlay.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return;

    const cw = Math.round(rect.width);
    const ch = Math.round(rect.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(cw * dpr));
    const targetH = Math.max(1, Math.round(ch * dpr));
    if (this.overlay.width !== targetW || this.overlay.height !== targetH) {
      this.overlay.width = targetW;
      this.overlay.height = targetH;
    }
    const ctx = this.overlayCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    if (!this.sourceWidth || !this.sourceHeight) return;

    // Match object-fit: cover used by the preview elements.
    const scale = Math.max(cw / this.sourceWidth, ch / this.sourceHeight);
    const dispW = this.sourceWidth * scale;
    const dispH = this.sourceHeight * scale;
    const offX = (cw - dispW) / 2;
    const offY = (ch - dispH) / 2;
    const mirror = this.source === "camera" && this.facingMode === "user";
    const mapX = (nx) => {
      const x = offX + clamp(nx, 0, 1) * dispW;
      return mirror ? cw - x : x;
    };
    const mapY = (ny) => offY + clamp(ny, 0, 1) * dispH;

    const cols = this.cols;
    const rows = this.rows;
    const { r, g, b } = this.accent;
    const cellW = dispW / cols;
    const cellH = dispH / rows;

    // Motion heatmap cells.
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const value = this.cellSmooth[row * cols + col];
        if (value <= CELL_THRESHOLD * 0.82) continue;
        const strength = clamp((value - CELL_THRESHOLD * 0.82) / (CELL_FULL - CELL_THRESHOLD), 0, 1);
        const nx0 = col / cols;
        const nx1 = (col + 1) / cols;
        const ny0 = row / rows;
        const ny1 = (row + 1) / rows;
        const ax = mapX(nx0);
        const bx = mapX(nx1);
        const x = Math.min(ax, bx);
        const y = mapY(ny0);
        const w = Math.abs(bx - ax);
        const h = cellH;
        const inset = Math.min(3, cellW * 0.18, cellH * 0.18) * (1 - strength * 0.35);
        const radius = Math.min(6.5, Math.max(2.5, Math.min(w, h) * 0.26));
        roundRectPath(ctx, x + inset, y + inset, Math.max(1, w - inset * 2), Math.max(1, h - inset * 2), radius);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${(0.07 + strength * 0.42).toFixed(3)})`;
        ctx.fill();
        if (strength > 0.5) {
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.25 + strength * 0.55).toFixed(3)})`;
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
      }
    }

    const detections = this.detections || [];
    if (detections.length) {
      for (const det of detections) this._drawDetection(ctx, det, { cw, ch, mapX, mapY, r, g, b });
    } else if (bounds && activeCells >= 2) {
      // Motion-only fallback: brackets around the active region + centroid reticle.
      const pad = 0.025;
      const xa = mapX(bounds.minX / cols - pad);
      const xb = mapX((bounds.maxX + 1) / cols + pad);
      const x0 = Math.max(4, Math.min(xa, xb));
      const x1 = Math.min(cw - 4, Math.max(xa, xb));
      const y0 = Math.max(4, mapY(bounds.minY / rows - pad));
      const y1 = Math.min(ch - 4, mapY((bounds.maxY + 1) / rows + pad));
      if (x1 - x0 > 8 && y1 - y0 > 8) {
        const len = Math.min(18, (x1 - x0) * 0.26, (y1 - y0) * 0.26);
        ctx.strokeStyle = "rgba(243, 241, 233, 0.8)";
        ctx.lineWidth = 1.8;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x0, y0 + len);
        ctx.lineTo(x0, y0);
        ctx.lineTo(x0 + len, y0);
        ctx.moveTo(x1 - len, y0);
        ctx.lineTo(x1, y0);
        ctx.lineTo(x1, y0 + len);
        ctx.moveTo(x1, y1 - len);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x1 - len, y1);
        ctx.moveTo(x0 + len, y1);
        ctx.lineTo(x0, y1);
        ctx.lineTo(x0, y1 - len);
        ctx.stroke();
      }

      if (centroid && activeCells > 0) {
        const x = mapX(centroid.x);
        const y = mapY(centroid.y);
        const ring = Math.max(6, Math.min(cw, ch) * 0.032);
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.95)`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(x, y, ring, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x - ring * 1.7, y);
        ctx.lineTo(x - ring * 1.25, y);
        ctx.moveTo(x + ring * 1.25, y);
        ctx.lineTo(x + ring * 1.7, y);
        ctx.moveTo(x, y - ring * 1.7);
        ctx.lineTo(x, y - ring * 1.25);
        ctx.moveTo(x, y + ring * 1.25);
        ctx.lineTo(x, y + ring * 1.7);
        ctx.stroke();
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(2.2, ring * 0.28), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  _drawDetection(ctx, det, { cw, ch, mapX, mapY, r, g, b }) {
    if (!det || !det.box) return;
    const box = det.box;
    const ax = mapX(box.x);
    const bx = mapX(box.x + box.w);
    const left = Math.max(0, Math.min(ax, bx));
    const right = Math.min(cw, Math.max(ax, bx));
    const top = Math.max(0, mapY(box.y));
    const bottom = Math.min(ch, mapY(box.y + box.h));
    const w = right - left;
    const h = bottom - top;
    if (w < 5 || h < 5) return;

    const moving = Boolean(det.moving);
    const alpha = moving ? 0.95 : 0.4;
    const radius = Math.min(8, w * 0.12, h * 0.12);
    ctx.save();
    ctx.lineJoin = "round";

    // Subtle fill.
    ctx.fillStyle = moving ? `rgba(${r}, ${g}, ${b}, 0.075)` : "rgba(243, 241, 233, 0.03)";
    roundRectPath(ctx, left, top, w, h, radius);
    ctx.fill();

    if (moving) {
      // Corner brackets.
      const len = Math.min(16, w * 0.28, h * 0.28);
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(left, top + len);
      ctx.lineTo(left, top);
      ctx.lineTo(left + len, top);
      ctx.moveTo(right - len, top);
      ctx.lineTo(right, top);
      ctx.lineTo(right, top + len);
      ctx.moveTo(right, bottom - len);
      ctx.lineTo(right, bottom);
      ctx.lineTo(right - len, bottom);
      ctx.moveTo(left + len, bottom);
      ctx.lineTo(left, bottom);
      ctx.lineTo(left, bottom - len);
      ctx.stroke();
    } else {
      ctx.strokeStyle = "rgba(243, 241, 233, 0.38)";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      roundRectPath(ctx, left + 0.5, top + 0.5, w - 1, h - 1, radius);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Label pill.
    const labelText = det.score != null ? `${det.label.toUpperCase()} ${Math.round(det.score * 100)}%` : det.label.toUpperCase();
    ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, "SFMono-Regular", monospace';
    const textW = ctx.measureText(labelText).width;
    const padX = 6;
    const pillH = 17;
    const dotW = moving ? 8 : 0;
    const pillW = Math.min(cw - 4, textW + padX * 2 + dotW);
    const px = clamp(left, 2, Math.max(2, cw - pillW - 2));
    let py = top - pillH - 4;
    if (py < 2) py = Math.min(ch - pillH - 2, top + 4);

    ctx.fillStyle = "rgba(7, 8, 9, 0.86)";
    roundRectPath(ctx, px, py, pillW, pillH, 5);
    ctx.fill();
    if (moving) {
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.55)`;
      ctx.lineWidth = 1;
      roundRectPath(ctx, px + 0.5, py + 0.5, pillW - 1, pillH - 1, 5);
      ctx.stroke();
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.beginPath();
      ctx.arc(px + padX + 1.5, py + pillH / 2, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = moving ? "#f3f1e9" : "#c6cacc";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(labelText, px + padX + dotW, py + pillH / 2 + 0.5, Math.max(8, pillW - padX * 2 - dotW));
    ctx.restore();
  }
}
