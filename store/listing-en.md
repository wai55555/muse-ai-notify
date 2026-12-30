# Chrome Web Store listing — English

## Name

Muse Notify (Unofficial)

## Short description (≤132 characters)

Unofficial muse.ai helper: notifications, sidebar status, prompt history, list continuation (on by default), opt-in auto-approval.

## Detailed description

Muse Notify is an unofficial companion for muse.ai. It watches the muse.ai tab you already have open and tells you when something needs your attention.

- **Reply completion** — a sound and a desktop notification when a reply finishes. Short replies are included by default; the minimum generation time is configurable.
- **Approval requests** — an immediate notification with the approval type. The notification is cleared when the request is resolved.
- **Background tasks** — completion of background work, plus a separate failure channel (quota, refusal, delivery unconfirmed, type mismatch, system cancellation, stalled).
- **Prompt history (on by default)** — press ↑ / ↓ in the composer to recall prompts you sent earlier in the same chat (up to 50). History stays only in tab memory: it is never stored or sent, your draft is restored when you browse past the newest entry, and nothing is sent on your behalf.
- **List continuation (on by default)** — Shift+Enter in the composer inserts the next Markdown list marker (for example `- ` or `2. `). On an empty item it ends the list only when the previous line is a non-empty item of the same list; otherwise it keeps the marker and inserts a newline. It never sends for you, and draft text never leaves the page.
- **Automatic approval (opt-in, default OFF)** — when explicitly enabled, approves eligible muse.ai approval requests (network only, or all non-payment types) through the page's existing connection. It never denies, never invents a scope, never clicks the DOM, and always excludes checkout/payment requests. Every enable requires a risk confirmation. A run is limited to 60 seconds; remaining approvals continue on the next scan. While it is on, the toolbar badge is purple and the popup shows an active-mode banner.
- **Sidebar status** — running / waiting-for-approval / done-unread markers on side-chat rows, drawn with CSS pseudo-elements. The page text is never modified.
- **Visual channels** — toolbar badge, tooltip, and a favicon dot on the tab that owns the event.
- **Settings** — per-kind sound, volume, foreground sound/balloon, visual notifications, minimum generation time, priority, global or timed mute, custom sounds, and test fire.
- **Diagnostics** — detection health, playback attempts, reasons a notification was suppressed, undetermined sessions, and a masked diagnostics copy. No telemetry.

Privacy: no data collection and no network requests. Conversation content never leaves the page. The extension never changes permissions and never reloads your tabs. Prompt history stays only in tab memory and is never stored or sent. Automatic approval is off by default and only submits server-offered decisions while enabled. It runs only on `https://muse.ai/*` chat pages; `/s/` share pages are excluded.

The extension UI follows the browser language (Japanese or English).

This extension is not affiliated with Meta or muse.ai.

## What's new in 1.3.9

- Fix prompt history recall so the leading speaker label (`ユーザーメッセージ:` / `User message:`) is stripped from recalled prompts.

## What's new in 1.3.8

- Fix the composer scroll jump during list continuation whole-text replacement.
- Follow the caret line so it stays visible when inserting a newline near the composer height limit.
- Fix prompt history being entered when pressing ↑ at the start of a wrapped second display line.

## What's new in 1.3.6

- Prompt history (introduced in 1.2.0) and list continuation (introduced in 1.3.0) remain on by default and can be turned off in the popup.
- Draft-preserving safeguards: list continuation checks the inserted text at multiple checkpoints and restores the draft when possible; if restoration also fails, it records the failure and auto-disables continuation for the tab.
- Recovery after long-running or idle startup: the content script is reinjected without reloading the tab, and stale list continuation verification is safely abandoned.
- Empty-item handling: a list marker you placed as a list start is kept and a newline is inserted; an empty item after a non-empty item in the same list exits the list by removing the marker.
- Prompt history and list continuation keep all draft and history text on the page; nothing is stored or sent.

## What's new in 1.3.0

- List continuation: Shift+Enter inserts the next Markdown list marker in the composer (on by default; turn it off in the popup).

## What's new in 1.2.0

- Prompt history is on by default: press ↑ / ↓ in the composer to recall earlier prompts from the same chat (up to 50, tab memory only). Turn it off in the popup at any time.

## What's new in 1.1.0

- Optional automatic approval for eligible requests, with a risk confirmation and default OFF.
- Scope choice: network only, or all non-payment types.
- Purple toolbar badge, `A` marker, and popup banner while automatic approval is on.
- A 60-second per-run limit; remaining approvals are deferred to the next scan.
- Share pages under `/s/` are excluded from monitoring.
- Stale running markers and duplicate stalled notifications are fixed.

## Category

Productivity

## Language

English, Japanese

## Support

- Homepage: https://github.com/wai55555/muse-ai-notify
- Issues: https://github.com/wai55555/muse-ai-notify/issues
- Privacy policy: https://github.com/wai55555/muse-ai-notify/blob/main/PRIVACY.md
