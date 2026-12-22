# Chrome Web Store 公開に向けた検討

> **注意:** 本書は v1.2.0 時点の検討・記録であり、現行版（v1.3.8）の掲載文・審査用コメント・
> 実機確認項目は `store/listing-en.md`、`store/listing-ja.md`、`store/reviewer-notes.md`、
> `docs/manual-tests.md` を参照してください。画像・ZIP 手順の一部も本書の記載時点のものです。

対象: `Muse Notify`（v1.2.0、Manifest V3、非公式拡張）
最終更新: 2026-12-07

## 結論（要約）

- **技術的には公開可能**。MV3、権限は最小（`storage` / `scripting` / `alarms` /
  `notifications` / `offscreen`＋`https://muse.ai/*`）、リモートコードなし、データ収集なし、
  単一目的（muse.ai の完了通知と状態表示）で説明できる。
- **最大のリスクは名称**。`muse.ai` は第三者の商標であり、拡張名・説明で公式を想起させる形は
  ストア審査で拒否され得る。提出前に **「Muse Notify（非公式）」等への改名**と、
  「Meta / muse.ai とは無関係」の明記を必須とする（本リポジトリは `Muse Notify (Unofficial)`、
  日本語 UI では `Muse Notify（非公式）`）。
- **次点のリスクは私的プロトコル依存**。Provider 面・DOM セレクタは予告なく変わり得る。
  審査では「観測が中心で、書き込みはプロンプト履歴（既定 ON・↑ / ↓ 時の composer テキスト
  置換のみ）、リスト継続（既定 ON・Shift+Enter 時の composer テキスト置換のみ）、自動承認
  （既定 OFF・有効時のみ decision 送信）の3つの有界な例外に限る」「会話内容を送信しない」を
  説明し、検出不能時はバッジ「!」と popup で可視化する設計を提示する。
- **Phase 0 未実施**であることはストア上は問題にならないが、審査員の環境で検出できないと
  「機能しない」判定になり得る。提出前に実機プローブ（`docs/phase0-probes.md`）を完了し、
  既定値を確定させることが望ましい。

## 1. ストア掲載に必要な変更（提出前チェックリスト）

### 必須

- [x] **名称の変更**（商標回避・実施済み）。候補:
  - `Muse Notify (Unofficial)`（採用。45 文字以内）
  - `Notify for Muse (Unofficial)`
  - `Muse Chat Notifier (Unofficial)`
  - manifest `name` / `short_name`、popup の `<title>`・ヘッダを変更済み。説明文では
    「for muse.ai」と用途を示す。
- [x] `description` を英語 132 文字以内の短文に（実施済み。§4）。
- [ ] README / PRIVACY / SECURITY のディスクレーマーを維持。
- [x] `docs/images/popup.png` と `store/` の画像を最新の UI で再生成（実施済み）。
- [ ] 自動承認（v1.1）の実機確認 §11 を実施し、`docs/manual-tests.md` に記録。
- [ ] Phase 0 プローブを実機で実行し、`provider` / `collectMessages` / `stop` /
      `approval` の実測を `docs/phase0-probes.md` に記録（審査時の動作説明に使う）。
- [x] ストア用のサポート URL（GitHub Issues）とプライバシーポリシー URL
      （`https://github.com/wai55555/muse-ai-notify/blob/main/PRIVACY.md`）を用意。
- [x] デベロッパーアカウント（$5）と本人確認を完了（公開済み）。

### 推奨

- [ ] `homepage_url`（設定済み）と `author` をストア情報と一致させる。
- [ ] 公開範囲は最初 **Unlisted（限定公開）** で審査を通し、動作確認後に Public へ。
- [ ] スクリーンショット 3〜5 枚（1280×800）: 設定、承認タブ、診断、サイドバー状態。
- [ ] 小型プロモ画像 440×280、マーキー 1400×560（任意）。
- [ ] リリースノート（ストアの「新機能」欄）に v1.2.0 の概要を英語で記載
      （GitHub Release は作らない方針だが、ストア欄は別）。

## 2. 名称・商標の整理

- Chrome Web Store のポリシーは、他者の商標を拡張名・アイコン・説明で**誤認を招く形**で
  使うことを禁じている。`muse.ai` を名乗る場合は「for」「unofficial」を明示し、
  公式ロゴ・公式スクリーンショットを使わない。
- アイコンは自前生成（`tools/make_icons.py`）。muse.ai のロゴを使用しない。
- 説明の冒頭に「Unofficial extension for muse.ai. Not affiliated with Meta.」を置く。
- ストアの「作者」欄に個人名/ハンドルを設定し、公式と誤認させない。

## 3. 単一目的（Single purpose）の説明文

> Muse Notify adds completion notifications and a sidebar status view to muse.ai. It observes
> the page the user already has open and reports reply completion, approval requests, and
> background-task completion through local sound, desktop notifications, a toolbar badge, and
> a sidebar marker. An optional, off-by-default automatic-approval mode can submit eligible
> approval decisions through the page's existing connection. Prompt history (on by default,
in tab memory only) recalls earlier prompts from the same chat when the user presses the
arrow keys in the composer; it never sends automatically.

## 4. リスティング文案

### 英語（short description, ≤132 chars）

> Unofficial muse.ai helper: sound and desktop notifications, sidebar status, and opt-in automatic approval (default off).

### 英語（detailed description）

> Muse Notify is an unofficial companion for muse.ai. It watches the muse.ai tab you already
> have open and tells you when something needs your attention.
>
> • Reply completion: a sound and a desktop notification when a reply finishes. Short replies
>   are included by default (the minimum-duration threshold is configurable).
> • Approval requests: an immediate notification with the approval type; the notification is
>   cleared when the request is resolved.
> • Background tasks: completion of background work, plus a separate failure channel
>   (quota, refusal, delivery unconfirmed, type mismatch, system cancellation, stalled).
> • Automatic approval (opt-in, default OFF): when explicitly enabled, approves eligible
>   muse.ai approval requests (network only, or all non-payment types) through the page's
>   existing connection. It never denies, never invents a scope, never clicks the DOM, and
>   always excludes checkout/payment requests. Every enable requires a risk confirmation.
>   A run is limited to 60 seconds; remaining approvals continue on the next scan. While it
>   is on, the toolbar badge is purple and the popup shows an active-mode banner.
> • Sidebar status: running / waiting-for-approval / done-unread markers on side-chat rows,
>   drawn with CSS pseudo-elements (the page text is never modified).
> • Visual channels: toolbar badge, tooltip, and a favicon dot on the tab that owns the event.
> • Settings: per-kind sound, volume, foreground sound/balloon, visual notifications,
>   minimum generation time, priority, global or timed mute, custom sounds, and test fire.
> • Diagnostics: detection health, playback attempts, reasons a notification was suppressed,
>   undetermined sessions, and a masked diagnostics copy. No telemetry.
>
> Privacy: no data collection and no network requests. Conversation content never leaves the
> page. Automatic approval is off by default; while enabled it submits only server-offered
> decisions for eligible requests (payment/checkout excluded). It never changes permissions
> and never reloads your tabs. It runs only on https://muse.ai/* chat pages; /s/ share pages
> are excluded.
>
> The extension UI follows the browser language (Japanese or English).
>
> This extension is not affiliated with Meta or muse.ai.

### 英語（What's new in 1.1.0）

> • Optional automatic approval for eligible requests, with a risk confirmation and default OFF.
> • Scope choice: network only, or all non-payment types.
> • Purple toolbar badge, A marker, and popup banner while automatic approval is on.
> • A 60-second per-run limit; remaining approvals are deferred to the next scan.
> • Share pages under /s/ are excluded from monitoring.
> • Stale running markers and duplicate stalled notifications are fixed.

### 日本語（short description）

> muse.ai の非公式ヘルパー。返信・承認・背景作業を通知し、サイドバーに状態を表示。自動承認は任意・既定OFF。

### 日本語（detailed description）

> Muse Notify は muse.ai の非公式拡張です。開いている muse.ai のタブを監視し、確認が必要な
> タイミングを知らせます。
>
> ・返信完了: 返信が終わると音とデスクトップ通知。短い返信も既定で通知します（生成時間の
>   しきい値は設定で変更可能）。
> ・承認リクエスト: 出現時に即時通知し、解消されると通知を消します。
> ・背景作業: 背景タスクの完了を通知。失敗系（制限到達・生成不可・配信未確定・種別不一致・
>   システム取消・停滞）は別文面・別音で通知します。
> ・自動承認（任意・既定 OFF）: 明示的に有効化した場合のみ、対象の承認（ネットワークのみ、
>   または決済以外の全種別）をページの既存接続で自動承認します。拒否は行わず、サーバが
>   提示していない scope を作らず、DOM クリックも行いません。決済系は常に対象外です。
>   有効化のたびにリスク確認を表示します。1回の実行は60秒で区切り、残りは次のスキャンに
>   繰り越します。有効中はバッジが紫になり、popup にバナーを表示します。
> ・サイドバー状態: サイドチャット行に稼働中／承認待ち／完了（未読）を CSS で表示します
>   （ページのテキストは変更しません）。
> ・視覚通知: バッジ、ツールチップ、帰属タブの favicon。
> ・設定: 種別ごとの音・音量・前面可否・視覚通知・しきい値・priority、ミュート（全体／
>   タイマー）、カスタム音声、テスト再生。
> ・自己診断: 検出 health、再生試行、鳴らなかった理由、確定不能、マスク済み診断コピー。
>   テレメトリ送信はありません。
>
> プライバシー: データ収集・外部通信はありません。会話内容はページ外へ出しません。権限変更・
> タブのリロードは行いません。自動承認は既定で無効で、有効時のみサーバ提示の decision を
> 送信します。動作対象は https://muse.ai/* のチャットページのみです（/s/ の共有ページは除外）。
>
> UI はブラウザの言語に追従します（日本語／英語）。
>
> 本拡張は Meta および muse.ai とは無関係です。

### 日本語（1.1.0 の更新内容）

> ・対象の承認を自動承認できる任意機能を追加（既定 OFF・リスク確認あり）。
> ・対象範囲は「ネットワークのみ」または「決済以外の全種別」から選択。
> ・自動承認の有効中はバッジが紫、件数 0 のときは A、popup にバナーを表示。
> ・1回の実行は60秒上限。残りの承認は次のスキャンへ繰り越し。
> ・/s/ の共有ページを監視対象から除外。
> ・稼働中表示が残る問題と、停滞通知の重複を修正。

### 言語別のストア表示（v1.2.0）

Chrome Web Store の **名前と短い説明** は manifest の `_locales` から、**詳細説明** は
デベロッパーダッシュボードの言語別設定から表示されます。

- `_locales/en/messages.json` / `_locales/ja/messages.json` を追加し、manifest の
  `name` / `short_name` / `description` / `action.default_title` /
  `commands.toggle-mute.description` を `__MSG_*__` に変更済み（`default_locale: en`）。
- これにより Chrome の UI 言語に応じて拡張名と短い説明が切り替わります。
  **manifest の変更は新しいパッケージのアップロードが必要**です（v1.2.0）。
- ストアの **詳細説明を日本語でも出す** には、ダッシュボードで追加します:
  1. Developer Dashboard → 対象アイテム → **Store listing**
  2. 言語セレクタ / **Add language** で **Japanese** を追加
  3. 詳細説明に `store/listing-ja.md` の「詳細説明」本文を貼り付ける（Markdown 記号は除く）
  4. 英語の詳細説明は既存の `store/listing-en.md` と一致させる
  5. 保存して審査へ提出
- アップロード・審査通過後、`https://chromewebstore.google.com/detail/...?...&hl=ja` で
  日本語の名前・短い説明・詳細説明が表示されることを確認します。ストアの **Languages**
  にも Japanese が追加されます（manifest の locales 由来）。
- Chrome Web Store API ではストア掲載文の更新はできないため、この手順は手動です。
- **提出は利用者の担当**（U-A4 の方針どおり §11 の実機確認と現行版の審査状況を確認後、
  **Unlisted で提出 → 問題なければ Public**）。説明文・プライバシー表記のドラフトと
  審査用コメントは `store/listing-*.md` / `store/reviewer-notes.md` に更新済みです。

### カテゴリ・言語

- Category: **Productivity**（または Tools）
- Language: English + Japanese
- UI: ブラウザ言語に追従（`ja*` → 日本語、それ以外 → 英語）。ストア画像は英語 UI を使用。
- Visibility: 最初は Unlisted、確認後に Public

## 5. 権限の justification（審査用の回答）

| Permission | Justification |
| --- | --- |
| `storage` | Persist the user's notification settings and a deduplication journal so the same event is not notified twice across restarts. |
| `scripting` | Inject a self-contained function into the open muse.ai page to read pending approvals and task status. That function's only write path is used only by opt-in automatic approval (`egress.approval.decide`). Prompt history and list continuation (both on by default) separately replace composer text in the content script only when the user presses ↑ / ↓ or Shift+Enter; neither sends. |
| `alarms` | Run a periodic (~30 s) rescan so completions are not missed when background timers are throttled. |
| `notifications` | Show local desktop notifications for completion, approval, and failure events. |
| `offscreen` | Play notification sounds through a dedicated offscreen document (`AUDIO_PLAYBACK` only). |
| Host `https://muse.ai/*` | The extension only operates on muse.ai; it must observe that page's DOM and provider. No other host is requested. |
| Remote code | **None.** All code ships in the package; no eval, no remote scripts, no WebSocket client. |

## 6. データ使用（Privacy practices）の回答

- 収集するユーザーデータ: **なし**
- データの販売・第三者提供: **なし**
- 認証情報: **扱わない**
- 通信: 外部送信なし（拡張自身のファイル読み込みと、開いているページへの注入のみ）
- 会話内容: ページ外へ出さない（許可リスト項目のみ）
- 保存: ブラウザ内（`chrome.storage` / IndexedDB）のみ
- 削除: アンインストールで消える

ポリシー URL は `PRIVACY.md` を GitHub で公開したものを使う。

## 7. 画像アセット

| 用途 | サイズ | パス | 状態 |
| --- | --- | --- | --- |
| ストアアイコン | 128×128 | `icons/icon-128.png` | あり（自前生成） |
| スクリーンショット 1 | 1280×800 | `store/screenshot-1-1280x800.png` | 生成済み |
| スクリーンショット 2 | 1280×800 | `store/screenshot-2-1280x800.png` | 生成済み |
| スクリーンショット 3 | 1280×800 | `store/screenshot-3-1280x800.png` | 生成済み |
| 小型プロモ | 440×280 | `store/small-promo-440x280.png` | 生成済み |
| マーキー | 1400×560 | `store/marquee-1400x560.png` | 生成済み |
| README 用 | 800×1300 | `docs/images/popup.png` | 生成済み |
| リスティング文案 | — | `store/listing-en.md` / `store/listing-ja.md` | 作成済み |
| 審査用コメント | — | `store/reviewer-notes.md`（英日） | 作成済み |
| 英語 UI の popup | 800×1300 | `store/popup-*-en.png` | 作成済み |

- 24-bit PNG（アルファなし）で書き出す。スクリーンショットに公式ロゴ・他社 UI を入れない。
- 3 枚目は「サイドバー状態」の模式図（muse.ai の実画面ではなく、本拡張の描画ルールを
  示す図）として扱い、画像内にもその旨を明記している。

## 8. 審査で質問されやすい点と回答

1. **なぜホスト権限が muse.ai 全体か** — DOM 観測とページ内 Provider の参照に必要。
   他サイトでは動作しない（content script の matches は `https://muse.ai/*`、共有ページの
   `/s/` は除外）。
2. **自動操作ではないか** — 観測が中心。自動承認は任意・既定 OFF で、有効時のみ対象の
   承認にサーバ提示の decision を送る。プロンプト履歴とリスト継続は既定 ON だが、
   それぞれ ↑ / ↓、Shift+Enter のときだけ composer テキストを置換し、自動送信・保存・
   送信はしない。拒否・DOM クリック・権限変更は行わない。
3. **会話内容を送っているのでは** — 送らない。SW/通知/診断へ渡すのは ID・種別・状態・件数・
   ハッシュのみ。診断はマスク済み。
4. **通知音の権利** — Web Audio による自前合成。第三者の音源ファイルを同梱しない。
5. **タブのリロード** — 行わない。拡張更新で content script が孤児化した場合は再注入で回復。
6. **プライバシー** — 収集なし・外部送信なし。ポリシーは PRIVACY.md。

## 9. 公開後の運用

- Phase 0 の実測結果を `docs/phase0-probes.md` に記録し、`config.js` / `selectors.js` を確定。
- muse.ai の DOM 変更で検出が壊れた場合は、バッジ「!」と popup の health で可視化される。
  修正版を 1.0.x として提出する（ストアのバージョンは manifest と一致）。
- セレクタのリモート配布・テレメトリ送信は行わない（v1 の範囲外）。
- ストアの「限定公開」で段階的に配布し、問題があれば Unlisted に戻す。

## 10. 提出手順（要約）

1. 名称変更と文案確定（§1〜§4）。
2. `npm test` / `npm run test:coverage` / Chrome での手動確認。
3. ZIP 作成: リポジトリ直下から `manifest.json`, `src/`, `icons/`, `_locales/` を含める
   （`test/`, `docs/`, `store/`, `tools/`, `doc/`, `.github/` は不要）。
4. Chrome Web Store Developer Dashboard → New item → ZIP アップロード。
5. ストア情報（名称・説明・カテゴリ・言語・画像・URL）を入力。
6. 権限 justification とデータ使用を回答し、審査へ提出。
7. 審査通過後、Unlisted で動作確認してから Public に切り替え。

ZIP 作成:

```bash
npm run package   # → dist/muse-notify-1.1.0.zip（manifest.json + src/ + icons/ + _locales/）
```
