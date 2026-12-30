/**
 * Pure signal, detection-tracking and demo-scene helpers shared by the
 * tracker UI and unit tests. No DOM or browser globals in this file.
 */

export const ACTIVE_INDEX_THRESHOLD = 8;
export const SERIES_MAX = 180;
export const SERIES_INTERVAL_MS = 70;
export const CAMERA_COLS = 12;
export const CAMERA_ROWS = 9;
export const MOTION_CELL_THRESHOLD = 0.022;
export const DETECTION_CONFIDENCE = 0.4;
export const CATEGORY_CONFIDENCE = 0.4;
export const MAX_CATEGORIES = 12;

export const DEMO_WIDTH = 480;
export const DEMO_HEIGHT = 300;
export const DEMO_ASPECT = DEMO_WIDTH / DEMO_HEIGHT;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function roundTo(value, places = 1) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** Map mean absolute frame-difference (0–1 luminance) to a 0–100 motion index. */
export function cameraDiffToIndex(diff) {
  if (!Number.isFinite(diff)) return 0;
  return clamp((diff - 0.008) * 650, 0, 100);
}

/** Downsample activity buckets to a fixed maximum length for history sparklines. */
export function downsampleBuckets(values, maxLength = 48) {
  const clean = Array.from(values, (v) => clamp(Number(v) || 0, 0, 100));
  if (clean.length <= maxLength) return clean;
  const out = [];
  for (let i = 0; i < maxLength; i++) {
    const start = Math.floor((i * clean.length) / maxLength);
    const end = Math.max(start + 1, Math.floor(((i + 1) * clean.length) / maxLength));
    let sum = 0;
    for (let j = start; j < end; j++) sum += clean[j];
    out.push(roundTo(sum / (end - start), 1));
  }
  return out;
}

export function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/* --------------------------- Object detection --------------------------- */

/** Convert a COCO-SSD pixel bbox `[x, y, w, h]` into a normalized box. */
export function boxFromPixels(bbox, width, height) {
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) return null;
  const [x, y, w, h] = bbox.map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return {
    x: clamp(x / width, -0.25, 1.25),
    y: clamp(y / height, -0.25, 1.25),
    w: clamp(w / width, 0.001, 1.5),
    h: clamp(h / height, 0.001, 1.5),
  };
}

export function boxIoU(a, b) {
  if (!a || !b) return 0;
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const iw = Math.max(0, x2 - x1);
  const ih = Math.max(0, y2 - y1);
  const inter = iw * ih;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Summarise motion-cell energy inside a normalized box.
 * `cells` is a Float32Array of smoothed frame differences (col-major row layout).
 */
export function motionInBox(cells, cols, rows, box) {
  if (!cells || !box || !(cols > 0) || !(rows > 0)) {
    return { mean: 0, peak: 0, active: 0, samples: 0 };
  }
  const x0 = clamp(Math.floor(box.x * cols), 0, cols - 1);
  const x1 = clamp(Math.ceil((box.x + box.w) * cols) - 1, x0, cols - 1);
  const y0 = clamp(Math.floor(box.y * rows), 0, rows - 1);
  const y1 = clamp(Math.ceil((box.y + box.h) * rows) - 1, y0, rows - 1);
  let sum = 0;
  let peak = 0;
  let active = 0;
  let samples = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const value = Number(cells[y * cols + x]) || 0;
      sum += value;
      if (value > peak) peak = value;
      if (value > MOTION_CELL_THRESHOLD) active += 1;
      samples += 1;
    }
  }
  return {
    mean: samples ? roundTo(sum / samples, 4) : 0,
    peak: roundTo(peak, 4),
    active,
    samples,
  };
}

/**
 * Lightweight multi-object tracker. Matches same-label detections between
 * inference passes by IoU/centre distance, assigns stable ids and decides
 * whether each subject is currently moving (heat inside its box or a shift
 * in its centre since the previous pass).
 */
export function createObjectTracker({
  maxAgeMs = 1500,
  minIoU = 0.05,
  maxCenterDistance = 0.22,
  moveDistance = 0.03,
} = {}) {
  let nextId = 1;
  let tracks = [];

  function reset() {
    nextId = 1;
    tracks = [];
  }

  function update(detections, now, motionForBox) {
    const used = new Set();
    const out = [];
    const list = Array.isArray(detections) ? detections : [];

    for (const detection of list) {
      if (!detection || typeof detection.label !== "string" || !detection.box) continue;
      const label = detection.label.trim().toLowerCase();
      if (!label) continue;
      const score = Number.isFinite(detection.score) ? detection.score : null;
      const box = detection.box;
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;

      let best = null;
      let bestScore = -Infinity;
      for (const track of tracks) {
        if (used.has(track.id) || track.label !== label) continue;
        if (now - track.lastSeen > maxAgeMs) continue;
        const iou = boxIoU(box, track.box);
        const distance = Math.hypot(cx - track.cx, cy - track.cy);
        if (iou < minIoU && distance > maxCenterDistance) continue;
        const matchScore = iou * 2 - distance * 0.5;
        if (matchScore > bestScore) {
          bestScore = matchScore;
          best = track;
        }
      }

      const motion =
        typeof motionForBox === "function"
          ? motionForBox(box) || { mean: 0, peak: 0, active: 0, samples: 0 }
          : { mean: 0, peak: 0, active: 0, samples: 0 };

      let displacement = 0;
      if (best) {
        displacement = Math.hypot(cx - best.cx, cy - best.cy);
        best.box = box;
        best.cx = cx;
        best.cy = cy;
        best.score = score;
        best.lastSeen = now;
        best.moving = motion.active > 0 || displacement >= moveDistance;
        best.motion = motion;
      } else {
        best = {
          id: nextId++,
          label,
          box,
          cx,
          cy,
          score,
          lastSeen: now,
          moving: motion.active > 0,
          motion,
        };
        tracks.push(best);
      }

      used.add(best.id);
      out.push({
        id: best.id,
        label,
        score,
        box,
        moving: Boolean(best.moving),
        motion: roundTo(motion.mean || 0, 4),
        activeCells: motion.active || 0,
        displacement: roundTo(displacement, 4),
      });
    }

    tracks = tracks.filter((track) => now - track.lastSeen <= maxAgeMs);
    return out;
  }

  return {
    reset,
    update,
    get size() {
      return tracks.length;
    },
  };
}

/* ------------------------------ Demo scene ------------------------------ */

/**
 * Deterministic synthetic street scene used by Demo mode.
 * `ms` accumulates only while the demo is running, so pausing freezes it.
 * Returns normalized boxes that line up with the animated walker and car.
 */
export function demoSceneAt(ms) {
  const t = Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000;

  // Walker: ping-pongs across the pavement on a 16 s cycle.
  const walkCycle = (t / 16) % 2;
  const walkPhase = walkCycle <= 1 ? walkCycle : 2 - walkCycle;
  const walkDir = walkCycle <= 1 ? 1 : -1;
  const personW = 0.115;
  const personH = 0.36;
  const baseline = 0.87;
  const stride = Math.sin(t * 5.4);
  const bob = Math.abs(Math.cos(t * 5.4)) * 0.012;
  const px = 0.17 + walkPhase * 0.38;
  const person = {
    label: "person",
    score: null,
    box: {
      x: roundTo(px - personW / 2, 4),
      y: roundTo(baseline - personH - bob, 4),
      w: personW,
      h: personH,
    },
    cx: roundTo(px, 4),
    baseline,
    stride: roundTo(stride, 3),
    bob: roundTo(bob, 4),
    direction: walkDir,
  };

  // Car: drives left → right in the far lane and loops every 7.5 s.
  const carPeriod = 7.5;
  const carT = ((((t + 1.7) % carPeriod) + carPeriod) % carPeriod) / carPeriod;
  const carX = -0.32 + carT * 1.6;
  const car = {
    label: "car",
    score: null,
    box: { x: roundTo(carX, 4), y: 0.455, w: 0.28, h: 0.15 },
    wheelAngle: roundTo((t * 11) % (Math.PI * 2), 3),
    direction: 1,
  };

  const visible = (box) => box.x + box.w > 0.08 && box.x < 0.92;
  const detections = [
    { label: person.label, score: person.score, box: person.box },
    { label: car.label, score: car.score, box: car.box },
  ].filter((item) => visible(item.box));

  return { person, car, detections };
}
