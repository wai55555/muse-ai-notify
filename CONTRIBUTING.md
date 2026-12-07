# Contributing

Muse Notify is an unofficial Chrome extension for muse.ai. Contributions are welcome.

## Project language policy

- **Code, comments, JSDoc, test names, commit messages, and the README:** English.
- **`docs/` and `doc/muse-ai-notify-v1-spec.md`:** Japanese (kept as the design record).
- **User-facing strings:** localized in `src/shared/i18n.js` (Japanese and English). The popup
  follows the browser language (`ja*` → Japanese, otherwise English); notification copy does the
  same. `selectors.js` keeps Japanese approval vocabularies because they match the page.
  Do not remove either language.
- **Store listing drafts** (`store/listing-*.md`) are bilingual by design.
- **Test fixture data and assertion messages** may stay Japanese where they verify Japanese UI
  copy or Japanese approval vocabularies.

## Requirements

- Node.js 20 or newer (no npm dependencies).
- Chrome 116 or newer for manual testing.

## Setup

1. Load the extension: `chrome://extensions` → enable Developer mode → **Load unpacked** →
   select this repository root.
2. Open a logged-in muse.ai tab.
3. Open the extension popup and complete the onboarding sound check.

## Checks

```bash
npm test                # Node's built-in test runner (155 tests, no dependencies)
npm run test:coverage   # V8 coverage (line/branch/function)
node tools/make_fixture_html.js   # regenerate the Chrome smoke-test fixture
```

All tests must pass. Do not add npm dependencies without a strong reason; the test harness
(fake Chrome / fake DOM) is intentionally dependency-free.

## Manual verification

- `docs/manual-tests.md` — real-device checklist mapped to the specification.
- `docs/chrome-smoke.md` — load the extension in headless Chrome via the DevTools protocol
  and exercise the popup, reply completion, approvals, and content-script reinjection.

## Invariants (do not break)

- Read-only RPC by default. The only write is the opt-in `egress.approval.decide` path
  (automatic approval); never call permission changes, never deny, and never invent a scope.
- No credentials; no reimplementation of muse.ai's encrypted WebSocket protocol.
- Conversation content must not leave the page. Only allow-listed fields may cross contexts.
- Never reload monitored tabs automatically and never front-load them except on notification click.
- Do not modify page APIs, synthesize clicks, or use class-name-based selectors.
- `manifest.json` permissions must stay exactly:
  `storage`, `scripting`, `alarms`, `notifications`, `offscreen`, host `https://muse.ai/*`.
  `test/manifest.test.js` enforces this.

## Pull requests

- Keep commits focused and messages in English (imperative mood).
- Add or update tests for behavior changes.
- Update `docs/requirements-traceability.md` when a requirement's implementation or evidence moves.
- Do not include `docs/repo-publication-plan.md` or the research memo in a PR.
