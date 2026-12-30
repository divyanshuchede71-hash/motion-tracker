# Kinetic — Motion Lab

Can test the prototype version here:
https://splendid-tarsier-6d94fb.netlify.app

A mobile-first, on-device **motion + object lab**. Point a camera — or load a video clip — at a moving hand, body, pet or vehicle. Kinetic maps frame-to-frame motion as a live heatmap and identifies what is moving with on-device object detection (COCO-SSD: `person`, `car`, `dog`, `bicycle`, `cell phone` and 75 more). Everything runs locally in the browser — no account, no backend, nothing uploaded.

![stack](https://img.shields.io/badge/stack-zero--dependency%20ES%20modules-C9F65B) ![pwa](https://img.shields.io/badge/PWA-installable%20%2B%20offline-86D7FF)

## Highlights

- **Three inputs, one console**
  - **Camera** — live `getUserMedia` preview with a frame-difference heatmap (12×9 luminance cells), tracked subject boxes and labels. Front/rear switching, pause releases the hardware.
  - **Video** — choose an MP4, WebM or MOV clip when there is no camera (or to analyse a recording). The clip loops on-device and runs the same heatmap and object recognition. Works on plain HTTP too.
  - **Demo** — a synthetic street scene with a walker and a passing car, with simulated `person` / `car` labels. Explore every control on any device (the default on desktop).
- **On-device vision** — a lazy-loaded TensorFlow.js + COCO-SSD (`ssdlite_mobilenet_v2`) detector runs a few times a second on the current frame. A lightweight tracker matches boxes between passes and marks subjects as moving when heat appears inside their box or their position shifts. If the model can't load (offline first visit, blocked CDN), motion tracking keeps working with motion-only brackets and a **Retry model** link.
- **Live signal field** — canvas orb that reacts to movement energy, plus a scrolling strip chart with the active-threshold marker.
- **Session archive** — finish a session to save a time-weighted summary, up to 12 recognised categories and a 48-point sparkline locally (`localStorage`, up to 50 sessions). Export CSV or JSON; delete one or clear all through a confirmation dialog.
- **Mobile-first shell** — safe-area aware top bar, bottom navigation on small screens, 44px+ touch targets, reduced-motion support, keyboard `Space` start/pause/resume, skip link.
- **Installable PWA** — manifest, maskable icons, and a network-first service worker for the offline app shell (plus best-effort caching of the recognition library and model shards).
- **Zero build dependencies in the app** — hand-written HTML, CSS and ES modules, plus a pure Node static server. Fonts (Bricolage Grotesque + JetBrains Mono, OFL) are vendored.

## Run it

Requires Node 20+.

```bash
cd motion-tracker
npm run dev          # http://localhost:4173 (auto-increments if busy)
npm test             # pure signal, tracker, demo, persistence and export tests
```

Server options:

```bash
node server.mjs --port 8080 --host 127.0.0.1
```

Any static host works too — the site is just files. All asset paths are relative, so it can live in a subfolder.

## Try it on a phone

Camera access requires a **secure context**: `https://` or `localhost`. On a plain-HTTP LAN address the UI and **Video** / **Demo** modes still work; only the live camera is blocked.

1. Start `npm run dev`.
2. Expose it over HTTPS, e.g. `bunx localtunnel --port 4173` or `cloudflared tunnel --url http://localhost:4173`, or deploy the folder to Netlify / Vercel / GitHub Pages / Cloudflare Pages.
3. Open the HTTPS URL on the phone (or `http://localhost:4173` with USB port-forwarding).
4. Pick **Camera** (default on touch devices), tap **Start tracking** and allow camera access. Add to Home Screen for the full-screen installed app.

Default input: **Camera** on touch devices, **Demo** on desktop.

Video tips: MP4 (H.264) and WebM give the widest browser support. The file never leaves the device — it is read through a temporary in-memory URL and played muted on loop.

## How the numbers work

| Metric | Meaning |
| --- | --- |
| Motion index (0–100) | Each frame is drawn to a 96×72 luminance buffer and compared with the previous frame. The smoothed mean absolute difference maps through `clamp((Δ − 0.008) × 650, 0, 100)`. |
| Active time | Seconds where the live index is `≥ 8`. |
| Avg. motion | Time-weighted mean index over the session. |
| Peak motion | Highest motion index reached. |
| Categories | Distinct labels recognised with confidence `≥ 0.5` during the session, capped at 12. The tracker labels moving subjects with solid brackets and idle ones with a dashed outline. Demo plays simulated `person` and `car` labels. |
| Heatmap | The preview is split into 12×9 cells. Cells glow when local change rises above the threshold; moving boxes use the active accent colour. |

Sessions shorter than 0.8 s are not saved. `localStorage` key: `kinetic.sessions.v2`.

## Project map

```
motion-tracker/
├── index.html               # Semantic app shell, inline SVG icon sprite
├── styles.css               # Mobile-first design system, responsive layout
├── js/
│   ├── app.js               # UI orchestration, session lifecycle, routing, PWA glue
│   ├── signal.js            # Pure helpers: motion mapping, box math, tracker, demo scene
│   ├── detector.js          # Lazy TensorFlow.js + COCO-SSD loader and inference wrapper
│   ├── camera.js            # SceneTracker: camera/video/demo frames, heatmap + overlay
│   ├── stage.js             # Canvas orb, waveform chart, sparkline SVG
│   └── store.js             # Session validation, localStorage, CSV/JSON exports
├── sw.js                    # Network-first service worker (offline shell + model cache)
├── manifest.webmanifest     # PWA metadata + shortcuts
├── server.mjs               # Zero-dependency static dev server
├── assets/fonts/            # Vendored woff2 fonts + licenses
├── assets/icons/            # App icons, favicon
└── tests/signal.test.mjs    # node:test unit suite
```

## Privacy & limitations

- No analytics, cookies, accounts or uploads. Camera frames and uploaded clips stay in memory inside the tab; only frames sampled for detection are processed locally.
- The recognition model (TensorFlow.js + COCO-SSD, ~18 MB first load) is fetched from jsDelivr / Google storage the first time a Camera or Video session starts, then cached by the browser. No image data is sent with those requests.
- Object labels are probabilistic estimates covering 80 everyday COCO classes. They do not read text, licence plates or faces, and small, fast or poorly lit subjects may be missed. Kinetic is an awareness/play tool — not a security, safety or medical device.
- Service worker registration is skipped on insecure origins and failures are ignored, so previews/sandboxed hosts still work. In sandboxed previews the CDN may be unavailable; motion tracking falls back to heatmap + brackets automatically.
- On sandboxed preview hosts that block `localStorage` and file downloads, sessions are kept in memory for the visit and CSV/JSON exports open in a copyable dialog. Run the site from its own origin for persistent storage and direct downloads.
- Camera mode needs permission each time tracking (re)starts; pausing releases the camera hardware, and hiding the tab auto-pauses the session.

## License

Site code MIT. Fonts under the SIL Open Font License (see `assets/fonts/LICENSES.md`).
