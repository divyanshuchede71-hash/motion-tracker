/** Canvas visuals: hero signal field, live waveform chart, and history sparklines. */
import { ACTIVE_INDEX_THRESHOLD, clamp, SERIES_MAX } from "./signal.js";

export const ACCENTS = {
  video: { hex: "#C9F65B", rgb: { r: 201, g: 246, b: 91 } },
  camera: { hex: "#86D7FF", rgb: { r: 134, g: 215, b: 255 } },
  demo: { hex: "#FF9272", rgb: { r: 255, g: 146, b: 114 } },
};

function paletteFor(mode) {
  return ACCENTS[mode] || ACCENTS.video;
}

function traceClosedSmooth(ctx, points) {
  const n = points.length;
  const last = points[n - 1];
  const first = points[0];
  ctx.beginPath();
  ctx.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const q = points[(i + 1) % n];
    ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
  }
  ctx.closePath();
}

function traceOpenSmooth(ctx, points) {
  const n = points.length;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < n - 1; i++) {
    const p = points[i];
    const q = points[i + 1];
    ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
  }
  ctx.lineTo(points[n - 1][0], points[n - 1][1]);
}

/**
 * Animated orbital "signal field" rendered behind the hero readout.
 * Reads a shared state object: { index, tiltX, tiltY, series, mode }.
 */
export class StageVisual {
  constructor(canvas, state) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.state = state;
    this.size = { w: 0, h: 0, dpr: 1 };
    this.smoothE = 0;
    this.raf = 0;
    this.reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this._loop = this._loop.bind(this);
    this._resize();
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => this._resize());
      this.observer.observe(canvas.parentElement);
    }
  }

  _resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w === this.size.w && h === this.size.h && dpr === this.size.dpr) return;
    this.size = { w, h, dpr };
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  start() {
    if (!this.raf) this.raf = requestAnimationFrame(this._loop);
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  _loop(now) {
    this.raf = requestAnimationFrame(this._loop);
    if (!this.canvas.offsetParent) return;
    if (this.size.w < 2) this._resize();
    this.render(now);
  }

  render(now) {
    const { w, h, dpr } = this.size;
    if (w < 20 || h < 20) return;
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const { r, g, b } = paletteFor(this.state.mode).rgb;
    const slow = this.reduceMotion.matches ? 0.12 : 1;
    const t = (now / 1000) * slow;
    const target = clamp((this.state.index || 0) / 100, 0, 1);
    this.smoothE += (target - this.smoothE) * 0.075;
    const e = this.smoothE;
    const tiltX = clamp(this.state.tiltX || 0, -1, 1);
    const tiltY = clamp(this.state.tiltY || 0, -1, 1);
    const cx = w / 2;
    const cy = h / 2;
    const R = Math.min(w, h) * 0.352;

    // Ambient glow
    const glow = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, R * 1.95);
    glow.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.09 + 0.13 * e).toFixed(3)})`);
    glow.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${(0.028 + 0.035 * e).toFixed(3)})`);
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // Drifting particles
    ctx.fillStyle = "rgb(243, 241, 233)";
    for (let i = 0; i < 28; i++) {
      const seed = i * 2.399 + 0.7;
      const base = R * (1.24 + (((i * 37) % 11) / 11) * 0.62);
      const dir = i % 2 === 0 ? 1 : -1;
      const ang = seed + t * dir * (0.035 + (i % 5) * 0.011) + tiltX * 0.16;
      const rad = base * (1 + 0.03 * Math.sin(t * 0.6 + seed) + e * 0.055 * Math.sin(t * 1.4 + seed * 2));
      const x = cx + Math.cos(ang) * rad;
      const y = cy + Math.sin(ang) * rad * (0.84 + tiltY * 0.07);
      const alpha = (0.1 + 0.25 * (((i * 13) % 7) / 7)) * (0.55 + e * 0.75);
      const size = 0.7 + ((i * 5) % 3) * 0.45;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(x, y, size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Core glow
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.66);
    core.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.1 + 0.17 * e).toFixed(3)})`);
    core.addColorStop(0.62, `rgba(${r}, ${g}, ${b}, ${(0.035 + 0.05 * e).toFixed(3)})`);
    core.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.66, 0, Math.PI * 2);
    ctx.fill();

    // Orbital rings
    const orbitDefs = [
      { rxk: 1.14, ryk: 0.39, rot: -0.52, speed: 0.62, dir: 1, size: 3.0, phase: 0.3, white: false },
      { rxk: 0.95, ryk: 0.33, rot: 0.66, speed: 0.8, dir: -1, size: 2.2, phase: 2.3, white: false },
      { rxk: 1.04, ryk: 0.52, rot: 1.38, speed: 0.44, dir: 1, size: 1.9, phase: 4.4, white: true },
    ];

    for (const ring of orbitDefs) {
      const rx = ring.rxk * R;
      const ry = ring.ryk * R * (1 + tiltY * 0.1);
      const rot = ring.rot + tiltX * 0.15 + tiltY * 0.04;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.085)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Reactive waveform ring
    const series = this.state.series || [];
    const N = 144;
    const baseR = R * 0.64;
    const amp = R * (0.026 + 0.125 * (0.15 + e));
    const pts = [];
    for (let i = 0; i < N; i++) {
      const theta = (i / N) * Math.PI * 2 - Math.PI / 2;
      let v = 0;
      if (series.length) {
        const idx = Math.min(series.length - 1, Math.floor((i / N) * series.length));
        v = clamp(series[idx], 0, 100) / 100;
      }
      const breathe =
        (0.008 + 0.016 * e) * Math.sin(theta * 3 + t * 1.25) +
        0.004 * (0.4 + e) * Math.sin(theta * 5 - t * 1.8 + 0.7);
      const rad = baseR + amp * v + R * breathe;
      pts.push([cx + Math.cos(theta) * rad, cy + Math.sin(theta) * rad]);
    }
    const waveGrad = ctx.createRadialGradient(cx, cy, baseR * 0.5, cx, cy, baseR + amp * 1.15);
    waveGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.015 + 0.035 * e).toFixed(3)})`);
    waveGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, ${(0.05 + 0.06 * e).toFixed(3)})`);
    traceClosedSmooth(ctx, pts);
    ctx.fillStyle = waveGrad;
    ctx.fill();

    ctx.save();
    ctx.shadowColor = `rgba(${r}, ${g}, ${b}, 0.6)`;
    ctx.shadowBlur = 14 + 10 * e;
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.76 + 0.2 * e).toFixed(3)})`;
    ctx.lineWidth = 1.55 + 0.55 * e;
    ctx.lineJoin = "round";
    traceClosedSmooth(ctx, pts);
    ctx.stroke();
    ctx.restore();

    // Inner guide ring
    ctx.strokeStyle = "rgba(255, 255, 255, 0.055)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.45, 0, Math.PI * 2);
    ctx.stroke();

    // Orbiting satellites with comet trails
    for (const ring of orbitDefs) {
      const rx = ring.rxk * R;
      const ry = ring.ryk * R * (1 + tiltY * 0.1);
      const rot = ring.rot + tiltX * 0.15 + tiltY * 0.04;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const pointAt = (ang) => {
        const px = rx * Math.cos(ang);
        const py = ry * Math.sin(ang);
        return [cx + px * cosR - py * sinR, cy + px * sinR + py * cosR];
      };
      const angle = ring.phase + ring.dir * t * ring.speed * (0.55 + e * 1.9);
      const trailLen = 0.42 + e * 0.55;
      const [rr, gg, bb] = ring.white ? [243, 241, 233] : [r, g, b];
      const segments = 18;
      ctx.lineCap = "round";
      for (let j = 0; j < segments; j++) {
        const a0 = angle - ring.dir * (j / segments) * trailLen;
        const a1 = angle - ring.dir * ((j + 1) / segments) * trailLen;
        const p0 = pointAt(a0);
        const p1 = pointAt(a1);
        const fade = Math.pow(1 - j / segments, 1.7);
        ctx.strokeStyle = `rgba(${rr}, ${gg}, ${bb}, ${(fade * (0.28 + 0.46 * e)).toFixed(3)})`;
        ctx.lineWidth = ring.size * (0.45 + 0.55 * (1 - j / segments));
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(p1[0], p1[1]);
        ctx.stroke();
      }
      const [sx, sy] = pointAt(angle);
      const dotR = ring.size * (0.8 + 0.36 * e);
      ctx.save();
      ctx.shadowColor = `rgb(${rr}, ${gg}, ${bb})`;
      ctx.shadowBlur = 10 + 12 * e;
      ctx.fillStyle = `rgb(${rr}, ${gg}, ${bb})`;
      ctx.beginPath();
      ctx.arc(sx, sy, dotR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

/**
 * Scrolling strip-chart of the last ~12 seconds of motion intensity.
 * Reads { series, mode, running } from shared state.
 */
export class WaveChart {
  constructor(canvas, state) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.state = state;
    this.size = { w: 0, h: 0, dpr: 1 };
    this.raf = 0;
    this._loop = this._loop.bind(this);
    this._resize();
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => this._resize());
      this.observer.observe(canvas.parentElement);
    }
  }

  _resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w === this.size.w && h === this.size.h && dpr === this.size.dpr) return;
    this.size = { w, h, dpr };
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  start() {
    if (!this.raf) this.raf = requestAnimationFrame(this._loop);
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  _loop(now) {
    this.raf = requestAnimationFrame(this._loop);
    if (!this.canvas.offsetParent) return;
    if (this.size.w < 2) this._resize();
    this.render(now);
  }

  render(now) {
    const { w, h, dpr } = this.size;
    if (w < 40 || h < 40) return;
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { hex, rgb } = paletteFor(this.state.mode);
    const padL = 34;
    const padR = 12;
    const padT = 12;
    const padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const yFor = (value) => padT + plotH * (1 - clamp(value, 0, 100) / 100);

    ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = "middle";
    for (const v of [0, 25, 50, 75, 100]) {
      const y = Math.round(yFor(v)) + 0.5;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.065)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillStyle = "#838B91";
      ctx.textAlign = "right";
      ctx.fillText(String(v), padL - 9, y);
    }

    // Active threshold guide
    const yT = Math.round(yFor(ACTIVE_INDEX_THRESHOLD)) + 0.5;
    ctx.save();
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.beginPath();
    ctx.moveTo(padL, yT);
    ctx.lineTo(w - padR, yT);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = "#838B91";
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillText("−12s", padL, h - 6);
    ctx.textAlign = "center";
    ctx.fillText("−6s", padL + plotW / 2, h - 6);
    ctx.textAlign = "right";
    ctx.fillText("now", w - padR, h - 6);

    const series = this.state.series || [];
    if (series.length < 2) return;
    const startSlot = SERIES_MAX - series.length;
    const xFor = (i) => padL + ((startSlot + i) / (SERIES_MAX - 1)) * plotW;
    const points = series.map((value, i) => [xFor(i), yFor(value)]);

    // Area fill
    const fill = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    fill.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.24)`);
    fill.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);
    traceOpenSmooth(ctx, points);
    ctx.lineTo(points[points.length - 1][0], padT + plotH);
    ctx.lineTo(points[0][0], padT + plotH);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();

    // Stroke
    ctx.save();
    ctx.shadowColor = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.55)`;
    ctx.shadowBlur = 10;
    ctx.strokeStyle = hex;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    traceOpenSmooth(ctx, points);
    ctx.stroke();
    ctx.restore();

    // Leading marker
    const [lx, ly] = points[points.length - 1];
    const pulse = this.state.running ? 0.5 + 0.5 * Math.sin(now / 230) : 0;
    ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.16 + pulse * 0.14).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(lx, ly, 7.5 + pulse * 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = hex;
    ctx.strokeStyle = "#0C0E10";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(lx, ly, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

/** Tiny SVG sparkline for history cards. */
export function sparklineSvg(buckets, mode = "video") {
  const hex = paletteFor(mode).hex;
  const values = Array.isArray(buckets) && buckets.length ? buckets.map((v) => clamp(Number(v) || 0, 0, 100)) : [0, 0];
  const data = values.length === 1 ? [values[0], values[0]] : values;
  const xFor = (i) => 3 + (i / (data.length - 1)) * 126;
  const yFor = (v) => 35 - (v / 100) * 30;
  const line = data.map((v, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)} ${yFor(v).toFixed(1)}`).join(" ");
  const area = `${line} L${xFor(data.length - 1).toFixed(1)} 35 L${xFor(0).toFixed(1)} 35 Z`;
  return `<svg class="spark" viewBox="0 0 132 40" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <line x1="3" y1="35" x2="129" y2="35" stroke="rgba(255,255,255,0.12)" stroke-width="1" stroke-dasharray="2 4"/>
    <path d="${area}" fill="${hex}" opacity="0.13"/>
    <path d="${line}" fill="none" stroke="${hex}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}
