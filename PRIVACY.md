# Privacy Policy / プライバシーポリシー

Muse Notify (the "extension") is an unofficial browser extension that adds completion
notifications and a sidebar status view to muse.ai. This document explains what the
extension does with data.

## English

- **No data collection.** The extension does not collect, transmit, sell, or share personal
  data, conversation content, or usage analytics. There is no telemetry endpoint.
- **No conversation content leaves the page.** Content scripts read the page only to derive
  allow-listed values (conversation id, event id, message id, type, status, counts, hashes).
  Reply text, prompts, and titles are never sent to the background worker, notifications, or
  diagnostics. Diagnostics mask strings and identifiers (lengths or placeholders only).
- **Local storage only.** Settings, a deduplication journal, thread-name mappings, and
  optional custom notification sounds are stored locally in the browser
  (`chrome.storage` and IndexedDB). Nothing is synced to a server controlled by the author.
- **Automatic approval (opt-in, off by default).** When you explicitly enable automatic
  approval, the extension asks the muse.ai page you already have open to submit a decision for
  eligible approval requests (network only, or all non-payment types; checkout/payment requests
  are always excluded). The decision is sent through the page's existing authenticated
  connection; it is not sent to the author or to any third-party server. Only the approval id,
  type, decision name, and status are retained in local state.
- **Prompt history (on by default; can be turned off in the popup).** Prompts you
  already sent in the current chat can be recalled with the up/down arrow keys in the
  composer. The history (at most 50 prompts per chat) is kept only in the tab's memory:
  it is never written to storage, sent to the background worker, or included in
  diagnostics, and it disappears when the tab reloads.
- **List continuation (on by default; can be turned off in the popup).** When you press
  Shift+Enter in the composer, the extension reads the current draft only inside the page
  to insert the next list marker. Draft text is never stored, sent, or included in
  diagnostics.
- **Network.** The extension makes no network requests except the browser loading the
  extension's own files, and `chrome.scripting` calls into the muse.ai page that is already
  open. It does not open WebSockets or reimplement muse.ai's private protocol.
- **Permissions.** `storage` (settings/journal), `scripting` (read the open muse.ai page),
  `alarms` (periodic rescan), `notifications` (desktop notifications), `offscreen` (play
  notification sounds), and host access to `https://muse.ai/*` only.
- **Third parties.** No third-party SDKs, analytics, ads, or remote code. Notification sounds
  are synthesized locally with Web Audio.
- **Removal.** Uninstalling the extension removes its local storage and IndexedDB data.

## 日本語（要約）

- 収集・送信・販売・共有は行いません。テレメトリ送信先はありません。
- 会話本文・プロンプト・タイトルはページ外（service worker／通知／診断）へ出しません。
  診断は文字列を長さや伏せ字にマスクします。
- 自動承認は既定で無効です。有効化した場合のみ、開いている muse.ai ページの既存接続を使って
  対象の承認（ネットワークのみ、または決済以外の全種別）を決定します。決済系は常に対象外です。
  決定は作者や第三者サーバへ送信されません。保存するのは承認 ID・種別・decision 名・状態のみです。
- プロンプト履歴（既定で有効。popup で無効化できます）: 入力欄で ↑ / ↓ を押してこの
  会話で以前送ったプロンプトを呼び戻せます。履歴（会話あたり最大50件）はタブのメモリ内に
  だけ保持され、保存・送信・診断への混入はなく、再読み込みで消えます。
- リスト継続（既定で有効。popup で無効化できます）: Shift+Enter 時に下書きをページ内で
  読んで次の項目マーカーを挿入するだけです。下書きは保存・送信されず、診断にも含まれません。
- 保存はブラウザ内のみ（`chrome.storage` と IndexedDB）。作者のサーバへ同期しません。
- 通信は拡張自身のファイル読み込みと、開いている muse.ai ページへの `chrome.scripting`
  呼び出しのみです。独自 WebSocket やプロトコル再実装は行いません。
- 権限は `storage` / `scripting` / `alarms` / `notifications` / `offscreen` と
  `https://muse.ai/*` のみです。
- 第三者 SDK・解析・広告・リモートコードはありません。通知音は Web Audio で端末内生成します。
- アンインストールでローカルデータは削除されます。

Contact: open an issue at <https://github.com/wai55555/muse-ai-notify/issues>.
