import test from "node:test";
import assert from "node:assert/strict";

import {
  ACTIVE_INDEX_THRESHOLD,
  SERIES_MAX,
  MAX_CATEGORIES,
  clamp,
  roundTo,
  cameraDiffToIndex,
  downsampleBuckets,
  formatClock,
  boxFromPixels,
  boxIoU,
  motionInBox,
  createObjectTracker,
  demoSceneAt,
} from "../js/signal.js";

import {
  MAX_SESSIONS,
  STORAGE_KEY,
  sanitizeCategories,
  sanitizeSession,
  loadSessions,
  saveSessions,
  sessionsToCsv,
  sessionsToJson,
} from "../js/store.js";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

test("clamp and roundTo behave predictably", () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-2, 0, 10), 0);
  assert.equal(clamp(12, 0, 10), 10);
  assert.equal(roundTo(1.2345, 2), 1.23);
  assert.equal(roundTo(1.235, 1), 1.2);
  assert.equal(roundTo(0.06, 1), 0.1);
});

test("cameraDiffToIndex scales frame differences and clamps", () => {
  assert.equal(cameraDiffToIndex(0), 0);
  assert.equal(cameraDiffToIndex(0.008), 0);
  assert.equal(cameraDiffToIndex(NaN), 0);
  const mid = cameraDiffToIndex(0.108);
  assert.ok(Math.abs(mid - 65) < 1e-9);
  assert.equal(cameraDiffToIndex(0.5), 100);
  assert.equal(cameraDiffToIndex(10), 100);
});

test("downsampleBuckets preserves length limits and rough averages", () => {
  assert.deepEqual(downsampleBuckets([10, 20, 30], 48), [10, 20, 30]);
  assert.deepEqual(downsampleBuckets([], 48), []);

  const long = Array.from({ length: 300 }, (_, i) => (i < 150 ? 20 : 80));
  const reduced = downsampleBuckets(long, 48);
  assert.equal(reduced.length, 48);
  assert.ok(reduced[0] >= 15 && reduced[0] <= 25);
  assert.ok(reduced[47] >= 75 && reduced[47] <= 85);
  const overall = reduced.reduce((sum, v) => sum + v, 0) / reduced.length;
  assert.ok(Math.abs(overall - 50) < 3, `average should be ~50, got ${overall}`);

  const dirty = downsampleBuckets(["abc", -20, 250, 42.26], 48);
  assert.deepEqual(dirty, [0, 0, 100, 42.26]);

  assert.equal(SERIES_MAX, 180);
  assert.equal(ACTIVE_INDEX_THRESHOLD, 8);
});

test("formatClock formats mm:ss and h:mm:ss", () => {
  assert.equal(formatClock(0), "00:00");
  assert.equal(formatClock(999), "00:00");
  assert.equal(formatClock(1000), "00:01");
  assert.equal(formatClock(61000), "01:01");
  assert.equal(formatClock(599999), "09:59");
  assert.equal(formatClock(600000), "10:00");
  assert.equal(formatClock(3_600_000), "1:00:00");
  assert.equal(formatClock(3_661_000), "1:01:01");
  assert.equal(formatClock(-500), "00:00");
  assert.equal(formatClock(NaN), "00:00");
  assert.equal(formatClock(Infinity), "00:00");
});

test("boxFromPixels normalizes and clamps COCO-SSD bounding boxes", () => {
  assert.deepEqual(boxFromPixels([100, 50, 200, 100], 400, 200), {
    x: 0.25,
    y: 0.25,
    w: 0.5,
    h: 0.5,
  });
  const clamped = boxFromPixels([-200, -100, 1200, 900], 400, 300);
  assert.equal(clamped.x, -0.25);
  assert.equal(clamped.y, -0.25);
  assert.equal(clamped.w, 1.5);
  assert.equal(clamped.h, 1.5);
  assert.equal(boxFromPixels([0, 0, 0, 10], 400, 300), null);
  assert.equal(boxFromPixels([0, 0, 10, 10], 0, 300), null);
  assert.equal(boxFromPixels("nope", 400, 300), null);
  assert.equal(boxFromPixels([NaN, 0, 10, 10], 400, 300), null);
});

test("boxIoU measures overlap correctly", () => {
  const a = { x: 0.1, y: 0.1, w: 0.4, h: 0.4 };
  assert.equal(boxIoU(a, { ...a }), 1);
  assert.equal(boxIoU(a, { x: 0.7, y: 0.7, w: 0.2, h: 0.2 }), 0);
  const overlap = boxIoU(a, { x: 0.3, y: 0.1, w: 0.4, h: 0.4 });
  assert.ok(Math.abs(overlap - 1 / 3) < 1e-9, `expected 1/3, got ${overlap}`);
  assert.equal(boxIoU(a, null), 0);
});

test("motionInBox summarises active heatmap cells inside a box", () => {
  const cols = 4;
  const rows = 3;
  const cells = new Float32Array(cols * rows);
  // A strong 2×2 block in the top-left, one mildly active cell far away.
  cells[0] = 0.09;
  cells[1] = 0.08;
  cells[4] = 0.07;
  cells[5] = 0.01;
  cells[11] = 0.03;
  const result = motionInBox(cells, cols, rows, { x: 0, y: 0, w: 0.5, h: 0.6 });
  assert.equal(result.samples, 4);
  assert.equal(result.active, 3, "cells above 0.022 count as active");
  assert.equal(result.peak, 0.09);
  assert.ok(result.mean > 0.06 && result.mean < 0.065);

  assert.deepEqual(motionInBox(null, cols, rows, { x: 0, y: 0, w: 1, h: 1 }), {
    mean: 0,
    peak: 0,
    active: 0,
    samples: 0,
  });
  // Out-of-bounds boxes clamp to the grid instead of returning samples: 0.
  const edge = motionInBox(cells, cols, rows, { x: 2, y: 2, w: 5, h: 5 });
  assert.equal(edge.samples, 1);
  assert.equal(edge.active, 1);
});

test("createObjectTracker keeps stable ids, flags movement and expires stale tracks", () => {
  const tracker = createObjectTracker({ maxAgeMs: 1000, moveDistance: 0.03 });
  const still = { mean: 0, peak: 0, active: 0, samples: 4 };
  const moving = { mean: 0.08, peak: 0.12, active: 3, samples: 4 };
  const car = { label: "car", score: 0.92, box: { x: 0.1, y: 0.4, w: 0.3, h: 0.2 } };

  const first = tracker.update([car], 0, () => moving);
  assert.equal(first.length, 1);
  assert.equal(first[0].label, "car");
  assert.equal(first[0].moving, true);
  assert.equal(first[0].activeCells, 3);
  const id = first[0].id;

  const second = tracker.update(
    [{ ...car, box: { x: 0.14, y: 0.4, w: 0.3, h: 0.2 } }],
    200,
    () => still,
  );
  assert.equal(second[0].id, id, "same object keeps its id");
  assert.ok(second[0].displacement > 0.03);
  assert.equal(second[0].moving, true, "displacement alone marks the track as moving");

  const idle = tracker.update(
    [{ ...car, box: { x: 0.14, y: 0.4, w: 0.3, h: 0.2 } }],
    300,
    () => still,
  );
  assert.equal(idle[0].id, id);
  assert.equal(idle[0].moving, false, "no heat and no shift means still");

  const labelChange = tracker.update(
    [{ label: "person", score: 0.8, box: { x: 0.14, y: 0.4, w: 0.3, h: 0.2 } }],
    400,
    () => still,
  );
  assert.notEqual(labelChange[0].id, id, "different labels do not match");
  assert.equal(labelChange[0].label, "person");

  // Both tracks expire after maxAgeMs without detections.
  assert.equal(tracker.update([], 1500, () => still).length, 0);
  assert.equal(tracker.size, 0);
  assert.equal(tracker.update([], 5000, () => still).length, 0);
});

test("createObjectTracker ignores malformed detections", () => {
  const tracker = createObjectTracker();
  const result = tracker.update(
    [null, { label: "" }, { label: "car" }, { label: "car", box: null }],
    0,
    () => ({ mean: 0, peak: 0, active: 0, samples: 0 }),
  );
  assert.deepEqual(result, []);
  assert.equal(tracker.size, 0);
});

test("demoSceneAt is deterministic and moves a walker and a car", () => {
  const a = demoSceneAt(1234);
  const b = demoSceneAt(1234);
  assert.deepEqual(a, b);

  assert.equal(a.person.label, "person");
  assert.equal(a.car.label, "car");
  for (const box of [a.person.box, a.car.box]) {
    assert.ok(Number.isFinite(box.x) && Number.isFinite(box.y));
    assert.ok(box.w > 0 && box.w < 0.6 && box.h > 0 && box.h < 0.6);
    assert.ok(box.y > 0 && box.y + box.h <= 1.001);
  }
  assert.ok(a.detections.length >= 1 && a.detections.length <= 2);

  // The car crosses the frame over its 7.5 s loop, so it is visible at some point.
  let sawCar = false;
  let maxPersonX = -Infinity;
  let minPersonX = Infinity;
  let carXs = new Set();
  for (let t = 0; t < 16000; t += 200) {
    const scene = demoSceneAt(t);
    if (scene.detections.some((d) => d.label === "car")) sawCar = true;
    carXs.add(Math.round(scene.car.box.x * 20));
    minPersonX = Math.min(minPersonX, scene.person.box.x);
    maxPersonX = Math.max(maxPersonX, scene.person.box.x);
  }
  assert.equal(sawCar, true, "car should be visible during its loop");
  assert.ok(carXs.size > 8, "car should be in motion across frames");
  assert.ok(maxPersonX - minPersonX > 0.15, "walker should patrol the pavement");
});

test("demo detections feed the tracker and identify person and car", () => {
  const tracker = createObjectTracker();
  const categories = new Set();
  const idsByLabel = { person: new Set(), car: new Set() };
  const motion = { mean: 0.05, peak: 0.09, active: 2, samples: 6 };
  for (let t = 0; t < 8000; t += 120) {
    const scene = demoSceneAt(t);
    const tracked = tracker.update(scene.detections, t, () => motion);
    for (const item of tracked) {
      categories.add(item.label);
      idsByLabel[item.label].add(item.id);
    }
    assert.ok(tracked.length <= 2);
  }
  assert.ok(categories.has("person"));
  assert.ok(categories.has("car"));
  assert.ok(idsByLabel.person.size >= 1 && idsByLabel.person.size <= 4);
  assert.ok(idsByLabel.car.size >= 1 && idsByLabel.car.size <= 4);
});

function validSession(overrides = {}) {
  return {
    id: "s_test_abc123",
    startedAt: "2026-12-28T10:00:00.000Z",
    mode: "demo",
    elapsedMs: 12400,
    activeMs: 5200,
    avgIntensity: 18.4,
    peakIndex: 66.2,
    peakAccel: 5.31,
    steps: 21,
    bursts: 0,
    categories: ["person", "car"],
    maxSubjects: 2,
    buckets: [1, 10, 40, 20],
    ...overrides,
  };
}

test("sanitizeCategories lowercases, trims, de-duplicates and caps labels", () => {
  assert.deepEqual(sanitizeCategories([" Car ", "car", "PERSON", "", null, 42, "traffic light"]), [
    "car",
    "person",
    "traffic light",
  ]);
  assert.deepEqual(sanitizeCategories("car"), []);
  const many = Array.from({ length: 20 }, (_, i) => `object${i}`);
  assert.equal(sanitizeCategories(many).length, MAX_CATEGORIES);
  assert.deepEqual(sanitizeCategories(["bad<label>", "ok"]), ["ok"]);
});

test("sanitizeSession validates, clamps and normalizes v2 session records", () => {
  const clean = sanitizeSession(validSession());
  assert.equal(clean.id, "s_test_abc123");
  assert.equal(clean.mode, "demo");
  assert.equal(clean.v, 2);
  assert.equal(clean.startedAt, "2026-12-28T10:00:00.000Z");
  assert.equal(clean.elapsedMs, 12400);
  assert.equal(clean.peakIndex, 66.2);
  assert.deepEqual(clean.categories, ["person", "car"]);
  assert.equal(clean.maxSubjects, 2);
  assert.deepEqual(clean.buckets, [1, 10, 40, 20]);
  assert.equal("steps" in clean, false);
  assert.equal("bursts" in clean, false);
  assert.equal("peakAccel" in clean, false);

  assert.equal(sanitizeSession(null), null);
  assert.equal(sanitizeSession({}), null);
  assert.equal(sanitizeSession(validSession({ id: "bad id!" })), null);
  assert.equal(sanitizeSession(validSession({ id: "short" })), null);
  assert.equal(sanitizeSession(validSession({ mode: "lidar" })), null);
  assert.equal(sanitizeSession(validSession({ mode: "sensors" })), null, "old sensor mode is dropped");
  assert.equal(sanitizeSession(validSession({ startedAt: "not-a-date" })), null);
  assert.equal(sanitizeSession(validSession({ elapsedMs: 399 })), null);

  const clamped = sanitizeSession(
    validSession({
      elapsedMs: 1000,
      activeMs: 5000,
      avgIntensity: 250,
      peakIndex: -10,
      maxSubjects: 120.6,
      categories: ["Dog", "dog", "CAR", "x".repeat(30), "car"],
      buckets: [-5, 30, 250, "x"],
    }),
  );
  assert.equal(clamped.activeMs, 1000);
  assert.equal(clamped.avgIntensity, 100);
  assert.equal(clamped.peakIndex, 0);
  assert.equal(clamped.maxSubjects, 99);
  assert.deepEqual(clamped.categories, ["dog", "car"]);
  assert.deepEqual(clamped.buckets, [0, 30, 100, 0]);

  for (const mode of ["camera", "video", "demo"]) {
    assert.equal(sanitizeSession(validSession({ mode })).mode, mode);
  }
});

test("saveSessions / loadSessions round-trip, sort newest first and cap at MAX_SESSIONS", () => {
  const storage = memoryStorage();
  const input = [
    validSession({ id: "s_old_111111", startedAt: "2026-12-01T08:00:00.000Z" }),
    validSession({ id: "s_new_222222", startedAt: "2026-12-28T09:00:00.000Z", mode: "video" }),
    validSession({ id: "s_mid_333333", startedAt: "2026-12-14T12:00:00.000Z", mode: "camera" }),
  ];
  assert.equal(saveSessions(input, storage), true);
  const loaded = loadSessions(storage);
  assert.deepEqual(
    loaded.map((s) => s.id),
    ["s_new_222222", "s_mid_333333", "s_old_111111"],
  );
  assert.deepEqual(loaded[0], sanitizeSession(input[1]));

  const many = Array.from({ length: MAX_SESSIONS + 12 }, (_, i) =>
    validSession({
      id: `s_bulk_${String(i).padStart(6, "0")}`,
      startedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    }),
  );
  saveSessions(many, storage);
  const capped = loadSessions(storage);
  assert.equal(capped.length, MAX_SESSIONS);
  assert.equal(capped[0].id, many[MAX_SESSIONS - 1].id, "keeps the first MAX_SESSIONS passed in");
});

test("loadSessions tolerates missing, corrupt and partially invalid storage", () => {
  const empty = memoryStorage();
  assert.deepEqual(loadSessions(empty), []);

  const corrupt = memoryStorage({ [STORAGE_KEY]: "{not json" });
  assert.deepEqual(loadSessions(corrupt), []);

  const notArray = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ hello: "world" }) });
  assert.deepEqual(loadSessions(notArray), []);

  const mixed = memoryStorage({
    [STORAGE_KEY]: JSON.stringify([
      null,
      validSession({ id: "x" }),
      validSession({ id: "s_okay_123456" }),
      "nope",
      validSession({ id: "s_old_654321", mode: "sensors" }),
    ]),
  });
  assert.deepEqual(
    loadSessions(mixed).map((s) => s.id),
    ["s_okay_123456"],
  );

  const failing = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("quota");
    },
  };
  assert.deepEqual(loadSessions(failing), []);
  assert.equal(saveSessions([validSession()], failing), false);
});

test("ambient storage failure falls back to an in-memory archive for the visit", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const saved = [sanitizeSession(validSession({ id: "s_mem_123456" }))];
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("The document is sandboxed", "SecurityError");
      },
    });
    assert.deepEqual(loadSessions(), []);
    assert.equal(saveSessions(saved), false, "reports that storage was not persisted");
    assert.deepEqual(
      loadSessions().map((s) => s.id),
      ["s_mem_123456"],
    );
    assert.equal(loadSessions().length, 1, "repeated loads stay in sync");
    assert.equal(saveSessions([]), false);
    assert.deepEqual(loadSessions(), []);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});

test("exports produce CSV rows with categories and a JSON envelope", () => {
  const sessions = [
    sanitizeSession(validSession()),
    sanitizeSession(
      validSession({
        id: "s_cam_222222",
        startedAt: "2026-12-28T11:00:00.000Z",
        mode: "camera",
        elapsedMs: 5000,
        activeMs: 1200,
        avgIntensity: 12.34,
        peakIndex: 55.56,
        categories: ["person", "car", "bicycle"],
        maxSubjects: 4,
      }),
    ),
    sanitizeSession(
      validSession({
        id: "s_cam_333333",
        startedAt: "2026-12-28T12:00:00.000Z",
        mode: "video",
        elapsedMs: 3000,
        activeMs: 800,
        avgIntensity: 9,
        peakIndex: 40,
        categories: [],
        maxSubjects: 0,
      }),
    ),
  ];

  const csv = sessionsToCsv(sessions);
  const lines = csv.trimEnd().split("\n");
  assert.equal(lines.length, 4);
  assert.equal(
    lines[0],
    "id,started_at,mode,duration_s,active_s,avg_intensity,peak_intensity,categories,max_subjects",
  );
  assert.equal(lines[1], "s_test_abc123,2026-12-28T10:00:00.000Z,demo,12.4,5.2,18.4,66.2,person;car,2");
  assert.equal(
    lines[2],
    "s_cam_222222,2026-12-28T11:00:00.000Z,camera,5.0,1.2,12.3,55.6,person;car;bicycle,4",
  );
  assert.equal(lines[3], "s_cam_333333,2026-12-28T12:00:00.000Z,video,3.0,0.8,9,40,,0");
  assert.equal(sessionsToCsv([]).trimEnd(), lines[0]);

  const parsed = JSON.parse(sessionsToJson(sessions));
  assert.equal(parsed.app, "Kinetic Motion Lab");
  assert.equal(parsed.schema, 2);
  assert.ok(!Number.isNaN(Date.parse(parsed.exportedAt)));
  assert.deepEqual(parsed.sessions, sessions);
  assert.ok(sessionsToJson(sessions).endsWith("\n"));
});
