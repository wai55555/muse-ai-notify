# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.x | Yes |

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/wai55555/muse-ai-notify/security/advisories/new)
instead of a public issue. Include the extension version, Chrome version, and reproduction
steps. Do not include conversation content or account credentials.

## Design boundaries

The extension observes muse.ai read-only by default. Automatic approval is the single
page-write RPC feature. Prompt history (on by default; turn it off in the popup) is the second bounded
exception: while browsing that history with the arrow keys, it replaces only the composer
text — it never sends a prompt, clicks anything, or touches attachments. Draft text is
stashed and restored, manual edits exit browsing without losing the edit, and the history
text itself never leaves the content script (no storage, service worker, or diagnostics).
List continuation (on by default; turn it off in the popup) is a third bounded exception:
on Shift+Enter only, it inserts the next list marker or removes an empty item's marker in
the composer. It never sends a prompt, and draft text is read only inside the content
script to decide.
Automatic approval is bounded as follows:

- **Off by default.** Installation and updates never enable it. Every enable requires an
  explicit risk confirmation in the popup; only the popup writes the setting.
- **One write RPC.** It calls `egress.approval.decide` (plus a confirmation read-back) and only
  while the user enabled automatic approval. It never denies, never invents or widens a scope,
  never changes `egress.permissions*`, and never synthesizes DOM clicks or React handlers.
- **Scope.** Network-only or all non-payment types. Checkout/payment types
  (`browser_checkout`, `stripe_link_checkout`, `shopify_checkout`) are always excluded.
- **Decision source.** It may select a server-offered `allow_always` only when the server
  offers it with one of the allowed scopes; otherwise `allow_once`.
- **Confirmation.** A decision counts as approved only when the page reports `status:
  'approved'` for the same id; a vanished request is not success.
- It does not store account credentials and does not reimplement muse.ai's encrypted
  WebSocket protocol.
- Conversation content never leaves the page. Only allow-listed values (ids, types,
  statuses, decisions, counts, hashes) cross into the service worker, notifications, or
  diagnostics.
- It never reloads monitored tabs, never front-loads a tab except when the user clicks a
  notification, and never reloads discarded tabs for automatic approval.
- It does not modify page APIs, synthesize clicks, or depend on class-name selectors.

These boundaries are enforced by automated tests (`test/manifest.test.js`) in addition to
code review.
