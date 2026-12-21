# Muse Notify (unofficial)

[![test](https://github.com/wai55555/muse-ai-notify/actions/workflows/test.yml/badge.svg)](https://github.com/wai55555/muse-ai-notify/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Manifest V3](https://img.shields.io/badge/manifest-v3-informational)

A Chrome extension (Manifest V3) that observes **muse.ai** and adds:

1. **Completion notifications** — sound and desktop notifications for reply completion,
   approval requests, and background-task completion (plus a separate failure kind:
   quota, refusal, delivery unconfirmed, type mismatch, system cancellation, stalled).
2. **Sidebar status** — a shape-and-color marker on each side-chat row for
   running / waiting-for-approval / done-unread (idle rows show nothing).
3. **Prompt history (on by default)** — press ↑ / ↓ in the composer to recall prompts
   you sent earlier in the same chat (up to 50, in tab memory only; never stored or sent,
   cleared on reload). Your draft is stashed and restored, and nothing is sent for you.
4. **List continuation (on by default)** — Shift+Enter in the composer inserts the next
   Markdown list marker (`- `, `2. `, …). On an empty item it ends the list only when the
   previous line is a non-empty item of the same list; otherwise it keeps the marker and
   inserts a newline. It never sends for you, and draft text never leaves the page.
5. **Automatic approval (opt-in, default OFF)** — when you explicitly enable it, the extension
   can approve eligible muse.ai approval requests (network, or all non-payment types) without
   waiting for you. It only uses the page's existing connection, never clicks the DOM, never
   denies, never invents a scope, and always excludes checkout/payment requests. The switch is
   off by default after installation, updates preserve the saved choice, and every enable
   requires a risk confirmation. See
   [the v1.1 specification](doc/muse-notify-auto-approve-v1.1-spec.md).
6. **Visual channels** — toolbar badge (unread count, or "!" on detection errors), tooltip,
   and a favicon dot on the attributed tab.
7. **Settings and self-diagnostics** — per-kind sound/volume/foreground/visual/threshold/priority,
   mute (global or timed), test fire, health, playback attempts, suppression reasons, masked
   diagnostics copy, and a Phase 0 probe. The UI follows the browser language
   (Japanese for `ja*`, English otherwise); notification copy does the same.
   The extension **name and short description** are localized through `_locales/en` and
   `_locales/ja`; the Chrome Web Store detailed description is set per language in the
   developer dashboard.

<p align="center"><img src="docs/images/popup.png" alt="Popup: per-kind settings" width="380"></p>

> **Unofficial.** Not affiliated with Meta or muse.ai. By default the extension only observes
> muse.ai. Three bounded writes exist: prompt history (on by default) replaces only the
> composer text when you press ↑ / ↓ — it never sends, stores, or transmits prompt text;
> list continuation (on by default) replaces only the composer text when you press Shift+Enter
> and never sends, stores, or transmits draft text; automatic approval is opt-in and, while
> enabled, submits only server-offered decisions for eligible requests through the page's
> existing connection. It never sends conversation content anywhere, never changes
> permissions, and never synthesizes clicks.

## Install (development)

1. Open `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select this repository root.
3. Open a logged-in muse.ai tab.
4. Open the extension popup and complete the onboarding sound check.

Chrome 116 or newer. No build step, no npm dependencies.

Automatic approval is **off by default**. To use it, open the popup, read the risk
confirmation, and enable it explicitly. The scope is either **network only** or **all except
payments**; checkout/payment requests are always excluded.

## How it works

- **Service worker** — state machine, dedupe journal, notifications, badge, health, settings.
- **Content script (isolated world)** — scoped `MutationObserver`, low-frequency polling only
  while active, sidebar painting with `::after` (row `textContent` is never modified),
  favicon/title flags. It makes no decisions.
- **MAIN-world function** — injected with `chrome.scripting.executeScript` to discover the
  page's RPC provider, subscribe to push wakes, and read pending approvals. The only write
  operation is `decide-approval`, used solely by an opt-in automatic-approval run; when the
  provider cannot be found, a React Query **bridge** is used for read-only approvals.
- **Offscreen document** — sound only (`AUDIO_PLAYBACK`): Web Audio preset synthesis and
  IndexedDB blobs for custom sounds.

Push wakes are used only as a re-query trigger. RPC re-queries are limited to one leader tab
per scan. Detection falls back to `[data-message-item]` when `aria-label` / `role="log"`
anchors are absent, and an orphaned content script is reinjected without reloading the tab.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | settings, dedupe journal, thread-name map |
| `scripting` | read the open muse.ai page (MAIN-world RPC); the only write is the opt-in `decide-approval` |
| `alarms` | periodic rescan (about 30 s) |
| `notifications` | desktop notifications |
| `offscreen` | play notification sounds |
| `https://muse.ai/*` | the only host the extension runs on; `/s/` share pages are excluded |

No `tabs`, `unlimitedStorage`, `debugger`, `cookies`, or remote code.

## Privacy

No data collection, no telemetry, no external requests. Conversation text never leaves the
page; only allow-listed ids, types, statuses, counts, and hashes cross contexts. Local storage
only (`chrome.storage` and IndexedDB). See [PRIVACY.md](PRIVACY.md).

## Status

- **Phase 0 (real-device probes) is not yet executed.** Values marked "仮" live in
  `src/shared/config.js` and `src/shared/selectors.js`. The popup's **Phase 0 probe** reports
  provider connectivity, push events, approval response keys, task RPC availability, the
  bridge route, and fiber `createdAt` coverage with masked values.
- Decisions and their defaults: [docs/decisions.md](docs/decisions.md).
- Requirement-by-requirement trace: [docs/requirements-traceability.md](docs/requirements-traceability.md).

## Testing

```bash
npm test                # 412 tests, Node's built-in runner, no dependencies
npm run test:coverage   # V8 coverage
node tools/make_fixture_html.js   # regenerate the Chrome smoke fixture
```

The suite covers the state machine, dedupe, aggregation, foreground suppression, notification
planning, badge, masking, selectors, content observation, service-worker glue, offscreen audio,
the popup UI, manifest invariants, MAIN-world self-containment, automatic-approval decisions and
runs, and an end-to-end pipeline.

- [docs/manual-tests.md](docs/manual-tests.md) — real-device checklist mapped to the spec
  (including the v1.1 automatic-approval items, currently unverified).
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) — MIT attribution for the automatic-approval
  logic adapted from Tompes/muse-auto-approve at commit 3b43ba8.
- [docs/chrome-smoke.md](docs/chrome-smoke.md) — headless Chrome + DevTools protocol smoke run.

## Repository layout

```
manifest.json                 MV3 manifest
src/shared/                   pure logic shared by every context (no dependencies)
src/main-world/provider-rpc.js  self-contained injected function
src/content/content.js        observation, wake relay, sidebar/visual painting
src/background/               service worker, state machine driving, notifications, audio
src/offscreen/                sound-only offscreen document
src/popup/                    popup UI
test/                         fake Chrome / fake DOM harness and 412 tests
tools/                        icon generator and fixture generator
docs/                         design records, probes, manual tests, Web Store notes
doc/                          the v1 specification (Japanese)
```

Design rationale for every requirement lives in
[docs/requirements-traceability.md](docs/requirements-traceability.md) and the
[v1 specification](doc/muse-ai-notify-v1-spec.md) (Japanese).

## Chrome Web Store

Store readiness notes, listing drafts, permission justifications, reviewer notes (English and
Japanese), and store assets are in [docs/webstore.md](docs/webstore.md) and [`store/`](store/). The manifest name is
**Muse Notify (Unofficial)** to avoid implying affiliation; the store checklist covers the
remaining submission steps.

## 日本語（要約）

muse.ai の使い勝手を上げる**非公式**の Chrome 拡張（Manifest V3）です。

- **完了通知**: 通常返信・承認リクエスト・背景作業の完了を、種別ごとの音とデスクトップ通知で
  知らせます。失敗系（制限到達・生成不可・配信未確定・種別不一致・システム取消・停滞）は
  完了とは別文面・別音で通知します。
- **サイドバー状態表示**: サイドチャット欄の各行に、稼働中（●）／承認待ち（◆）／
  完了（未読）（✓）を CSS の `::after` で表示します（停止中は無表示）。
- **プロンプト履歴（既定 ON）**: 入力欄で ↑ / ↓ を押すと、この会話で以前送った
  プロンプト（最大50件）を呼び戻せます。履歴はタブのメモリ内にだけ保持し、保存・送信は
  せず、再読み込みで消えます。下書きは退避・復元され、送信は行いません。
- **リスト継続（既定 ON）**: 入力欄で Shift+Enter を押すと、次の Markdown 項目マーカー
  （`- `、`2. ` など）が自動入力されます。空項目では、直前の行が本文のある同じリストの
  項目である場合だけマーカーを消してリストを終了し、それ以外はマーカーを残して改行します。
  自動送信はせず、下書きはページ外へ出しません。
- **視覚通知**: バッジ（未読件数、検出異常時は「!」）、ツールチップ、favicon。
- **設定・自己診断**: 種別ごとの音・音量・前面可否・視覚通知・しきい値（既定 0）・priority、
  ミュート（全体／タイマー）、テスト再生、health・再生試行・抑制理由の表示、
  マスク済み診断コピー、Phase 0 プローブ。UI と通知文面はブラウザの言語に追従します
  （日本語 UI 以外では英語）。

観測が中心の方針で、書き込みは3つの有界な例外に限ります。プロンプト履歴（既定 ON）は
↑ / ↓ を押したときだけ composer のテキストを置換し（保存・送信・診断への混入なし。
popup で無効化できます）、リスト継続（既定 ON）は Shift+Enter のときだけ composer の
テキストを置換します（保存・送信・診断への混入なし。popup で無効化できます）。
自動承認（既定 OFF）は有効時のみサーバ提示の decision を送ります。権限変更・会話本文の
外部送信・タブのリロードは行いません。
権限は `storage` / `scripting` / `alarms` / `notifications` /
`offscreen` と `https://muse.ai/*`（共有ページ `/s/` を除く）のみです。詳細は
[docs/requirements-traceability.md](docs/requirements-traceability.md) と仕様書
[doc/muse-ai-notify-v1-spec.md](doc/muse-ai-notify-v1-spec.md) を参照してください。

インストールは `chrome://extensions` → デベロッパーモード → 「パッケージ化されていない拡張を
読み込む」でこのリポジトリを指定します（Chrome 116 以上、ビルド不要）。

## License

MIT © 2026 wai55555. See [LICENSE](LICENSE).
