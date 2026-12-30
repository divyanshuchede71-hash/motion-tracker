/** Local-only session persistence and export helpers. */

const STORAGE_KEY = "kinetic.sessions.v2";
const MAX_SESSIONS = 50;
const MODES = new Set(["camera", "video", "demo"]);
const MAX_CATEGORIES = 12;
const CATEGORY_PATTERN = /^[a-z0-9][a-z0-9 _-]{0,23}$/;
let memoryRaw = null;

function clampNumber(value, min, max, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function sanitizeCategories(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== "string") continue;
    const label = item.trim().toLowerCase();
    if (!CATEGORY_PATTERN.test(label) || seen.has(label)) continue;
    seen.add(label);
    out.push(label);
    if (out.length >= MAX_CATEGORIES) break;
  }
  return out;
}

export function sanitizeSession(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mode = MODES.has(raw.mode) ? raw.mode : null;
  const started = new Date(raw.startedAt);
  if (!mode || Number.isNaN(started.getTime())) return null;
  if (typeof raw.id !== "string" || !/^[a-zA-Z0-9_-]{6,48}$/.test(raw.id)) return null;
  const elapsedMs = clampNumber(raw.elapsedMs, 0, 24 * 60 * 60 * 1000);
  if (elapsedMs < 400) return null;
  const activeMs = clampNumber(raw.activeMs, 0, elapsedMs);
  const buckets = Array.isArray(raw.buckets)
    ? raw.buckets.slice(0, 64).map((v) => clampNumber(v, 0, 100))
    : [];
  return {
    v: 2,
    id: raw.id,
    startedAt: started.toISOString(),
    mode,
    elapsedMs: Math.round(elapsedMs),
    activeMs: Math.round(activeMs),
    avgIntensity: clampNumber(raw.avgIntensity, 0, 100),
    peakIndex: clampNumber(raw.peakIndex, 0, 100),
    categories: sanitizeCategories(raw.categories),
    maxSubjects: Math.round(clampNumber(raw.maxSubjects, 0, 99)),
    buckets,
  };
}

export function loadSessions(storage) {
  if (storage !== undefined) {
    return storage ? (readStored(storage) ?? []) : [];
  }
  const target = ambientStorage();
  if (target) {
    const loaded = readStored(target, { keepMemory: true });
    if (loaded !== null) return loaded;
  }
  return parseSessions(memoryRaw);
}

export function saveSessions(sessions, storage) {
  const raw = JSON.stringify(sessions.slice(0, MAX_SESSIONS));
  if (storage !== undefined) {
    return writeStored(storage, raw);
  }
  const target = ambientStorage();
  if (target && writeStored(target, raw)) {
    memoryRaw = raw;
    return true;
  }
  // Storage is blocked or full (preview sandboxes, private modes, quota):
  // keep the archive alive for this visit instead of losing it outright.
  memoryRaw = raw;
  return false;
}

/** localStorage access can itself throw in sandboxed or locked-down contexts. */
function ambientStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function readStored(storage, { keepMemory = false } = {}) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (keepMemory) memoryRaw = raw;
    return parseSessions(raw);
  } catch {
    return null;
  }
}

function writeStored(storage, raw) {
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, raw);
    return true;
  } catch {
    return false;
  }
}

function parseSessions(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(sanitizeSession)
      .filter(Boolean)
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .slice(0, MAX_SESSIONS);
  } catch {
    return [];
  }
}

function csvCell(value) {
  const str = String(value ?? "");
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function sessionsToCsv(sessions) {
  const header = [
    "id",
    "started_at",
    "mode",
    "duration_s",
    "active_s",
    "avg_intensity",
    "peak_intensity",
    "categories",
    "max_subjects",
  ];
  const rows = sessions.map((s) =>
    [
      s.id,
      s.startedAt,
      s.mode,
      (s.elapsedMs / 1000).toFixed(1),
      (s.activeMs / 1000).toFixed(1),
      Number(s.avgIntensity.toFixed(1)),
      Number(s.peakIndex.toFixed(1)),
      sanitizeCategories(s.categories).join(";"),
      s.maxSubjects || 0,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header.join(","), ...rows].join("\n") + "\n";
}

export function sessionsToJson(sessions) {
  return (
    JSON.stringify(
      {
        app: "Kinetic Motion Lab",
        schema: 2,
        exportedAt: new Date().toISOString(),
        sessions,
      },
      null,
      2,
    ) + "\n"
  );
}

export { MAX_SESSIONS, STORAGE_KEY };
