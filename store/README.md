# Store assets

Generated from the real popup UI and original artwork. Do not add official muse.ai or Meta
logos.

| File | Size | Purpose |
| --- | --- | --- |
| `screenshot-1-1280x800.png` | 1280×800 | Settings screen |
| `screenshot-2-1280x800.png` | 1280×800 | Approval settings |
| `screenshot-3-1280x800.png` | 1280×800 | Sidebar encoding illustration |
| `small-promo-440x280.png` | 440×280 | Small promotional tile |
| `marquee-1400x560.png` | 1400×560 | Marquee (optional) |
| `popup-settings.png` | 800×1300 | Raw popup capture, Japanese UI (settings tab) |
| `popup-approval.png` | 800×1300 | Raw popup capture, Japanese UI (approval tab) |
| `popup-failure.png` | 800×1300 | Raw popup capture, Japanese UI (failure tab) |
| `popup-settings-en.png` | 800×1300 | Raw popup capture, English UI (settings tab) |
| `popup-approval-en.png` | 800×1300 | Raw popup capture, English UI (approval tab) |
| `popup-failure-en.png` | 800×1300 | Raw popup capture, English UI (failure tab) |
| `reviewer-notes.md` | — | Paste-ready reviewer notes (English and Japanese) |

Screenshot 3 is an **illustration of the encoding**, not a muse.ai screenshot; it is labelled
as such in the image.

## Rebuild

The raw popup captures are produced by loading the unpacked extension in headless Chrome and
using the DevTools protocol (`Extensions.loadUnpacked`, `Emulation.setDeviceMetricsOverride`,
`Page.captureScreenshot`). The composed store images are rendered from HTML templates with
Chrome's `--screenshot --window-size` (see `docs/chrome-smoke.md` for the CDP setup).

## ZIP for the Chrome Web Store

Include only the runtime files:

```bash
npm run package   # → dist/muse-notify-1.1.0.zip
```

`test/`, `docs/`, `store/`, `tools/`, `doc/`, and `.github/` are not part of the package; `_locales/` is.
