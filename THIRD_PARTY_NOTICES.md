# Third-Party Notices

This project is MIT-licensed (see `LICENSE`). It includes logic adapted from the following
MIT-licensed project.

## Tompes/muse-auto-approve

- Project: muse-auto-approve — https://github.com/Tompes/muse-auto-approve
- Copyright: Copyright (c) 2026 Tompes
- License: MIT
- Fixed commit: `3b43ba8` (version 0.3.0, 2026-09-24)
- Adapted into:
  - `src/main-world/provider-rpc.js` — the `decide-approval` path, `decisionFor`, and
    target-key revalidation (adapted to the existing provider discovery and RPC helpers).
  - `src/background/core.js` — the automatic-approval run, approval queue, retry cooldown,
    probe, and run serialization (adapted to the existing state machine and scan driver;
    deviations D-1 to D-5 are listed in the v1.1 specification).
  - `src/popup/popup.js` / `src/popup/popup.html` — the enable-time risk confirmation and
    the last-event/probe presentation.
- Not copied: release scripts, CRX signing, icons, store assets, content-script polling,
  incremental protocol definitions, and the upstream i18n catalogs. The extension uses its
  own icons, copy, and module structure.

### MIT License

```
MIT License

Copyright (c) 2026 Tompes

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
