/**
 * Lazy on-device object detector.
 * Loads TensorFlow.js + COCO-SSD (SSD Lite MobileNet V2) from a CDN on first
 * use, then runs entirely in the browser (WebGL, CPU fallback). Video frames
 * are never sent anywhere; only the model files are fetched.
 */
import { DETECTION_CONFIDENCE } from "./signal.js";

export const DETECTOR_CDN = {
  tf: "https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js",
  cocoSsd: "https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js",
};

const SCRIPT_TIMEOUT_MS = 20000;
const MODEL_TIMEOUT_MS = 90000;

function namedError(name, message) {
  const error = new Error(message || name);
  error.name = name;
  return error;
}

function withTimeout(promise, ms, timeoutName) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(namedError(timeoutName, "Timed out loading the recognition model")), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function loadScript(url) {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(namedError("DetectorScriptError", "No document available"));
      return;
    }
    const existing = document.querySelector(`script[data-kinetic-detector="${url}"]`);
    if (existing && existing.dataset.loaded === "true") {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = url;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.dataset.kineticDetector = url;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onError);
    };
    const fail = (name, message) => {
      if (settled) return;
      settled = true;
      cleanup();
      script.remove();
      reject(namedError(name, message));
    };
    const onLoad = () => {
      if (settled) return;
      settled = true;
      cleanup();
      script.dataset.loaded = "true";
      resolve();
    };
    const onError = () => fail("DetectorNetworkError", "Could not load the recognition library");
    const timer = setTimeout(() => fail("DetectorTimeoutError", "Timed out loading the recognition library"), SCRIPT_TIMEOUT_MS);
    script.addEventListener("load", onLoad);
    script.addEventListener("error", onError);
    document.head.append(script);
  });
}

async function warmUp(model) {
  // Compile shaders and shape kernels once so the first session frame is quick.
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#101214";
    ctx.fillRect(0, 0, 96, 96);
    await model.detect(canvas, 1, 0.9);
  } catch {
    /* Warm-up is best-effort; real inference reports its own errors. */
  }
}

export function createDetector({ onStatus } = {}) {
  let status = "idle"; // idle | loading | ready | error
  let model = null;
  let loading = null;
  let lastError = null;
  let consecutiveErrors = 0;

  function setStatus(next, detail) {
    status = next;
    if (next === "error") lastError = detail || null;
    if (next === "ready" || next === "loading") lastError = next === "ready" ? null : lastError;
    try {
      onStatus?.(next, detail || null);
    } catch {
      /* Status observers must never break loading. */
    }
  }

  async function load() {
    if (status === "ready" && model) return model;
    if (loading) return loading;
    setStatus("loading");
    loading = (async () => {
      try {
        if (!window.tf) await loadScript(DETECTOR_CDN.tf);
        if (!window.cocoSsd) await loadScript(DETECTOR_CDN.cocoSsd);
        const tf = window.tf;
        const cocoSsd = window.cocoSsd;
        if (!tf || !cocoSsd) {
          throw namedError("DetectorScriptError", "Recognition library did not initialise");
        }
        if (typeof tf.ready === "function") await withTimeout(tf.ready(), SCRIPT_TIMEOUT_MS, "DetectorTimeoutError");
        const loaded = await withTimeout(
          cocoSsd.load({ base: "lite_mobilenet_v2" }),
          MODEL_TIMEOUT_MS,
          "DetectorTimeoutError",
        );
        await warmUp(loaded);
        model = loaded;
        consecutiveErrors = 0;
        setStatus("ready");
        return model;
      } catch (error) {
        model = null;
        loading = null;
        const wrapped =
          error && error.name
            ? error
            : namedError("DetectorError", "Recognition model failed to load");
        setStatus("error", wrapped);
        throw wrapped;
      }
    })();
    try {
      return await loading;
    } catch (error) {
      loading = null;
      throw error;
    }
  }

  async function detect(source, maxDetections = 12) {
    if (!model || status !== "ready" || !source) return [];
    try {
      const predictions = await model.detect(source, maxDetections, DETECTION_CONFIDENCE);
      consecutiveErrors = 0;
      return Array.isArray(predictions) ? predictions : [];
    } catch (error) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= 3) {
        model = null;
        loading = null;
        setStatus("error", error);
      }
      throw error;
    }
  }

  return {
    get status() {
      return status;
    },
    get error() {
      return lastError;
    },
    get backend() {
      try {
        return window.tf && typeof window.tf.getBackend === "function" ? window.tf.getBackend() : null;
      } catch {
        return null;
      }
    },
    load,
    detect,
  };
}
