# Reviewer notes / 審査用コメント

Paste the matching section into the Chrome Web Store "Reviewer notes" field (or attach this
file). Both languages say the same thing.

---

## English

### What the extension does

Muse Notify (Unofficial) v1.3.8 adds completion notifications and a sidebar status view to
muse.ai. It observes the muse.ai tab the user already has open and reports reply completion,
approval requests, and background-task completion through local sound, desktop notifications,
a toolbar badge, and a sidebar marker. Automatic approval is off by default; when explicitly
enabled it submits eligible approval decisions through the page's existing connection.
Prompt history and list continuation are on by default (both can be turned off in the popup).
Pressing ↑ / ↓ in the composer recalls an earlier prompt from the same chat (up to 50 entries);
that history is kept only in tab memory — never stored, sent, or included in diagnostics.
Entry is limited to the first display line with a collapsed selection; pressing ↑ at the
start of a wrapped second line leaves the draft unchanged. Shift+Enter inserts the next
Markdown list marker; on an empty item it exits the list only when the previous line is a
non-empty item of the same list, and otherwise keeps the marker and inserts a newline.
Whole-text replacement preserves the composer scroll position and keeps the caret line
visible near the height limit. No draft or history text leaves the page, and nothing is
sent on the user's behalf.

The extension is **not affiliated with Meta or muse.ai**.

### Single purpose

Observe an open muse.ai tab and notify the user about reply / approval / background-task
completion, plus show per-session status in the sidebar.

### How to test

The extension needs a muse.ai account; no test account is included. Without signing in, the
popup correctly reports a detection issue (`selector-missing`) and the toolbar badge shows
`!` — this is expected.

With a signed-in account:

1. Load the unpacked extension, open the popup, and complete the onboarding sound check
   (or press "Play test + notify").
2. Reply completion: open a chat, send a message, and wait for the reply to finish. A sound
   and a desktop notification appear; the chat row gets a green ✓; the favicon shows a dot.
3. Approval request: trigger any approval (for example a network or connector approval).
   A notification appears immediately, the chat row shows an amber ◆, and the notification
   clears when the approval is resolved.
4. Background task: start a background task and wait for completion. A distinct notification
   and sound are used.
5. Diagnostics: open the popup → "Status and diagnostics" shows detection health, playback
   attempts, and suppression reasons. "Copy diagnostics" produces masked output;
   "Phase 0 probe" reports provider/approval/task keys with values masked.
6. Prompt history (v1.2, on by default): send a couple of prompts in a chat, then press ↑ at
   the start of the composer to recall the previous one; ↓ past the newest entry restores
   your draft. Entry happens only on the first display line with a collapsed caret; at the
   start of a wrapped second line ↑ leaves the draft unchanged. Nothing is sent
   automatically, and reloading the tab clears the history.
7. List continuation (v1.3.8, on by default): type `- item` and press Shift+Enter; `- ` is
   inserted on the next line. Pressing Shift+Enter on an empty item removes the marker only
   when the previous line is a non-empty item of the same list; a lone marker (or one after
   plain text) keeps the marker and inserts a newline. Whole-text replacement preserves the
   composer scroll position and keeps the caret line visible near the height limit. Plain
   Enter still sends. The toggle in the popup turns this off.
8. Automatic approval (v1.1, default OFF): open the popup, read the risk confirmation, and
   enable it explicitly. Pick "network only" (or "all except payments"). Use "Check
   connection" to see pending/eligible counts without submitting anything. When an eligible
   approval appears it is approved through the page's existing connection and no approval
   sound plays. Checkout/payment approvals are never auto-approved. Turning the switch off
   during a run stops the remaining submissions.

Apart from the three bounded writes in this note (composer replacement when you press ↑ / ↓
for prompt history, composer replacement when you press Shift+Enter for list continuation,
and opt-in automatic approval decisions), the extension only reads the page. Prompt history
and list continuation are on by default, and draft/history text never leaves the page or
enters storage, diagnostics, or notifications. Automatic approval is opt-in and off by
default; while enabled it submits only server-offered decisions for eligible requests. It
never denies, never invents a scope, never changes permissions, and never reloads a tab.

### Permissions

| Permission | Why it is needed |
| --- | --- |
| `storage` | Save user settings and a deduplication journal locally. |
| `scripting` | Inject a self-contained function into the open muse.ai page to read pending approvals and task status; that function's only write is the opt-in `egress.approval.decide` path. The content script separately replaces composer text only when you press ↑ / ↓ (prompt history) or Shift+Enter (list continuation). |
| `alarms` | Run a periodic (~30 s) rescan so completions are not missed while timers are throttled. |
| `notifications` | Show local desktop notifications. |
| `offscreen` | Play notification sounds in a dedicated offscreen document (`AUDIO_PLAYBACK` only). |
| Host `https://muse.ai/*` | The extension only operates on muse.ai. No other host is requested. |

No `tabs`, `unlimitedStorage`, `debugger`, `cookies`, `webRequest`, or activeTab permission.

### Data usage (privacy practices answers)

- User data collected: **none**.
- Sold or shared with third parties: **no**.
- Authentication information: **not handled**.
- Network requests: **none** (only the extension's own files and injection into the open page).
- Conversation content: **never leaves the page**. Only allow-listed ids, types, statuses,
  counts, and hashes cross contexts. Diagnostics mask strings/identifiers.
- Storage: local only (`chrome.storage`, IndexedDB). Removed on uninstall.
- Remote code: **none**. No eval, no remote scripts, no WebSocket client.

Privacy policy: https://github.com/wai55555/muse-ai-notify/blob/main/PRIVACY.md

### Known limitations

- Phase 0 (real-device probes) has not been fully executed; selectors and private page RPCs
  are provisional. The popup's "Phase 0 probe" exists for exactly this verification.
- muse.ai may change its DOM or private protocol at any time. Detection failures are surfaced
  in the popup and with a `!` badge instead of failing silently.
- The extension UI follows the browser language (Japanese or English).

### Contact

https://github.com/wai55555/muse-ai-notify/issues

---

## 日本語

### 拡張の目的

Muse Notify (Unofficial) v1.3.8 は、muse.ai に完了通知とサイドバー状態表示を追加します。
ユーザーが既に開いている muse.ai のタブを観測し、返信完了・承認リクエスト・
背景作業の完了を、ローカルの音・デスクトップ通知・ツールバーバッジ・サイドバーのマーカーで
知らせます。

本拡張は **Meta および muse.ai とは無関係**です。

### 単一目的

開いている muse.ai タブを観測し、返信／承認／背景作業の完了を通知し、セッションごとの状態を
サイドバーに表示すること。

### 審査での確認手順

muse.ai のアカウントが必要です（テストアカウントは同梱していません）。未ログインの場合、
popup は検出異常（`selector-missing`）を表示し、バッジが「!」になります（想定どおりの動作）。

ログイン済みの場合:

1. 拡張を読み込み、popup を開いてオンボーディングの音確認を完了（または「テスト再生＋通知」）。
2. 返信完了: チャットでメッセージを送信し、返信の完了を待つ。音とデスクトップ通知が出て、
   行に緑の ✓、favicon にドットが付きます。
3. 承認リクエスト: 任意の承認（network／connector 等）を発生させる。即時に通知が出て行が
   琥珀色の ◆ になり、承認が解消されると通知が消えます。
4. 背景作業: 背景タスクを開始して完了を待つ。専用の通知と音が出ます。
5. 自己診断: popup の「状態と自己診断」で health・再生試行・抑制理由を確認。
   「診断情報をコピー」はマスク済みの出力を返し、「Phase 0 プローブ」は Provider・承認・
   タスクのキーを値なしで表示します。
6. プロンプト履歴（v1.2・既定 ON）: チャットでプロンプトを数件送った後、入力欄の先頭で
   ↑ を押すと直前のプロンプトが呼び出され、最新より先で ↓ すると下書きが復元されます。
   履歴へ入るのは表示1行目でカーソルが collapsed のときだけです。折り返し表示の2行目
   先頭で ↑ を押した場合は履歴へ入らず、下書きはそのまま残ります。自動で送信される
   ことはなく、タブの再読み込みで履歴は消えます。popup のトグルで無効化できます。
7. リスト継続（v1.3.8・既定 ON）: `- 項目` と入力して Shift+Enter を押すと次行に `- ` が
   入ります。空項目で Shift+Enter を押したとき、マーカーが消えてリスト終了になるのは
   直前の行が本文のある同じリストの項目である場合だけで、単独のマーカーや前文の後の
   マーカーは残したまま改行だけが入ります。全文置換でも入力欄のスクロール位置を保持し、
   高さ上限付近でもカーソル行が見える位置へ追従します。Enter 単独は従来どおり送信です。
   popup のトグルで無効化できます。
8. 自動承認（v1.1・既定 OFF）: popup でリスク確認を読み、明示的に有効化します。
   「ネットワークのみ」または「決済を除くすべて」を選び、「接続確認」で保留・対象件数を
   確認できます（何も送信しません）。対象の承認が出るとページの既存接続で自動承認され、
   承認音は鳴りません。決済系は常に対象外です。実行中に無効化すると残りの送信は止まります。

3つの有界な書き込み（プロンプト履歴の ↑ / ↓ による composer テキスト置換、リスト継続の
Shift+Enter による composer テキスト置換、任意の自動承認による decision 送信）を除き、
既定ではページを読むだけです。プロンプト履歴とリスト継続は既定で有効で、popup から
無効化できます。プロンプト履歴は ↑ / ↓ を押したときだけ同じ会話の過去プロンプト
（最大50件、タブのメモリ内のみ）を呼び戻し、リスト継続は Shift+Enter のときだけ次項目
マーカーや空項目の改行を挿入します。いずれも下書き・履歴本文をページ外・保存・診断・
通知へ送らず、自動送信もしません。自動承認は任意・既定 OFF で、有効時のみ対象の承認に
サーバ提示の decision を送信します。拒否・scope の生成・権限変更・タブのリロードは
行いません。

### 権限

| 権限 | 用途 |
| --- | --- |
| `storage` | 設定と重複排除ジャーナルをローカル保存。 |
| `scripting` | 開いている muse.ai ページへ自己完結関数を注入し、既存 Provider から承認・タスク状態を取得する（この関数の書き込みは任意の自動承認の decision のみ）。content script はプロンプト履歴の ↑ / ↓ 時とリスト継続の Shift+Enter 時のみ composer テキストを置換する。 |
| `alarms` | 約 30 秒ごとの再スキャン（タイマ抑制時の取りこぼし防止）。 |
| `notifications` | ローカルのデスクトップ通知。 |
| `offscreen` | 通知音の再生専用（`AUDIO_PLAYBACK` のみ）。 |
| ホスト `https://muse.ai/*` | 動作対象は muse.ai のみ。他ホストは要求しません。 |

`tabs` / `unlimitedStorage` / `debugger` / `cookies` / `webRequest` / activeTab は要求しません。

### データ使用（プライバシー回答）

- 収集するユーザーデータ: **なし**
- 販売・第三者提供: **なし**
- 認証情報: **扱わない**
- 通信: **なし**（拡張自身のファイルと、開いているページへの注入のみ）
- 会話内容: **ページ外へ出さない**（許可リストの ID・種別・状態・件数・ハッシュのみ）
- 保存: ブラウザ内のみ（`chrome.storage` / IndexedDB）。アンインストールで削除。
- リモートコード: **なし**（eval・リモートスクリプト・WebSocket クライアントなし）

プライバシーポリシー: https://github.com/wai55555/muse-ai-notify/blob/main/PRIVACY.md

### 既知の制限

- Phase 0（実機プローブ）は未完了で、セレクタと私的 RPC は暫定値です。popup の
  「Phase 0 プローブ」がその確認用です。
- muse.ai の DOM／私的プロトコルは予告なく変わり得ます。検出不能時はバッジ「!」と popup で
  可視化し、黙って鳴らない状態を作りません。
- UI はブラウザの言語に追従します（日本語／英語）。

### 連絡先

https://github.com/wai55555/muse-ai-notify/issues
