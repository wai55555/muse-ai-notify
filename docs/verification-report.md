# 実装検証レポート（v1）

仕様書 `doc/muse-ai-notify-v1-spec.md` に対する実装の検証結果。自動検証は
`npm test` / `npm run test:coverage` で再現できる。

## 1. 自動テスト

```
$ npm test
# tests 245
# pass 245
# fail 0
```

| ファイル | 対象 | 主な検証内容 |
|---|---|---|
| `test/settings.test.js` | `settings.js` | 既定構造（REQ-8.1）、normalize の型強制・冪等性・旧キー移行、ミュート判定、音源 ID のフォールバック |
| `test/state-machine.test.js` | `state-machine.js` | arming、AND 確定、しきい値、承認待ちの park、表示優先順位、未読保持/再未読化、Stop、失敗系、stalled、要確認、dedupe キー |
| `test/dom-utils.test.js` | `dom-utils.js` + フィクスチャ | 有効 stop 件数の除外条件、ログ内スコープ、anchor 帰属、メディア ready、スコープ限定の失敗分類、承認カードの文脈必須、行の特定・同名、パス ID、dead shell |
| `test/notifier.test.js` | `notifier.js` / `badge.js` / `masking.js` / `i18n.js` | 抑制計画（ミュート／前面／しきい値／全体無効）、テストのバイパス、通知 ID、バッジ優先順位、マスキング、種別文面・集約文面 |
| `test/main-world.test.js` | `provider-rpc.js` | 自己完結性（関数本体を隔離文脈で評価）、Provider 特定・購読の単一化、wake のペイロード非読取、承認の id dedupe、targetKey 不一致、タスク候補の順試行と正規化、bridge 経路、実ファイル読込経路 |
| `test/content.test.js` | `content.js` | スナップショットの許可リスト、CSS 属性描画（textContent 不変）、名前学習、arm/baseline、Stop 捕捉、失敗コードのみ送信、メディア新規/要確認、favicon/title の復元、push デバウンス、活動時のみのポーリング、dead shell、非対象ページで起動しない |
| `test/core.test.js` | `core.js` | 承認の即時通知と解消クリア、返信完了の通知・未読・バッジ・視覚、しきい値抑止、ミュートと解除時通知（再起動跨ぎ含む）、前面抑制、集約、クリック前面化（reload なし）、health 4 コードとバッジ「!」、DOM フォールバックと経路切替、dedupe の再起動跨ぎ、診断の実値なし、コスト制御（1 スキャン 1 タブ・間引き）、タスクの arming、帰属タブの永続化、popup 状態 |
| `test/audio.test.js` | `audio.js` | offscreen の単一生成（AUDIO_PLAYBACK のみ）、再生ジョブの直列化、失敗を成功にしない、offscreen 不在時の理由 |
| `test/offscreen.test.js` | `offscreen.js` | プリセット合成の音形（種別差）、AudioContext 不在、カスタム Blob 再生、再生拒否 |
| `test/service-worker.test.js` | `service-worker.js` | リスナ同期登録、popup メッセージ応答、alarm/タブ削除/コマンド、インストール時スキャン |
| `test/popup.test.js` | `popup.html/js` | 種別タブと設定の出し分け、設定保存、テスト再生、ミュート操作・残り時間、有効/無効、自己診断・コピー・プローブ、オンボーディング、カスタム音声の検証 |
| `test/e2e.test.js` | 全層の配線 | フィクスチャ DOM → content → SW → 通知・バッジ・サイドバー描画 → 可視化で未読解消 |
| `test/manifest.test.js` | 配布物 | 権限の完全一致、host 限定、content の対象/順序、参照ファイル・アイコン実在、禁止 token（決定系 RPC・reload 等）、外部 URL/fetch 不在、ESM 不使用、インライン script 不在、popup/offscreen の配線 |

## 2. カバレッジ

```
$ npm run test:coverage
# all files | 93.47 | 76.62 | 89.88 |
```

（行 / 分岐 / 関数）。MAIN world 関数は「関数本体だけを隔離した文脈」でも評価しており、
その実行分は V8 のファイル単位カバレッジに算入されないため、`provider-rpc.js` の表示値は
実態より低く出る（`test/main-world.test.js` が同じファイルを 2 経路で実行している）。

## 3. 静的・構造の検証

- `manifest.json`: MV3、`permissions` は `storage/scripting/alarms/notifications/offscreen` の
  完全一致、host は `https://muse.ai/*` のみ、`tabs`/`unlimitedStorage`/`debugger` 等を要求しない。
- ソース全域: `fetch` / `XHR` / `WebSocket` / `sendBeacon` が無い。`https://muse.ai` と W3C の
  名前空間以外の外部 URL が無い（テレメトリ送信なし）。
- 禁止挙動の不在: `tabs.reload`、`document.title =`、`attachShadow` 書換え、`innerText` 依存、
  `class*=` セレクタ、`drawAttention`、`chrome.idle`、`setIcon`、`import`/`export`（classic script）。
- アイコン: `tools/make_icons.py` が生成。PNG シグネチャ・寸法・IHDR/IDAT を検証済み。
- HTML/CSS: インライン script・`onclick=` 属性なし。popup の DOM id 参照と script 読み込み順を検証。
- Chrome 本体によるパッケージ検証: 同梱の Chrome 158（Windows）で
  `chrome.exe --pack-extension=<拡張ルート>` を実行し、CRX の生成に成功した
  （Chrome 自身の manifest パーサとファイル解決を通った）。検証後、生成物は削除した。
  なお Chrome 158 は `--load-extension` / `--disable-extensions-except` を CLI から
  受け付けない（`--disable-extensions-except is not allowed in Google Chrome`）ため、
  ヘッドレスでの実読み込みはこの環境では行えない。実読み込みは
  `chrome://extensions` の「パッケージ化されていない拡張を読み込む」で行う。

## 4. 仕様の網羅

- REQ 140 件すべてを `docs/requirements-traceability.md` に対応付け（実装箇所・検証・状態）。
- 未決事項 U-1〜U-25 の採用値を `docs/decisions.md` に明記。
- Phase 0 の P-0〜P-16 の手順・記録様式・反映先を `docs/phase0-probes.md` に用意。
- 実機の手動検証項目（REQ-10.5）を `docs/manual-tests.md` に Phase 0 対応付きで列挙。

## 4.1 実 Chrome での疎通確認

`docs/chrome-smoke.md` の手順で、Chrome 158（headless=new）に
`Extensions.loadUnpacked` で本拡張を読み込み、`Fetch` で `https://muse.ai/*` の
document を `test/fixtures/muse-page.html` に差し替えて主要経路を実測した。

- 拡張の読み込み・service worker 起動・`Muse.core.runtime.memory.initialized = true`
- popup が「muse.ai タブ 1 件…」を表示（修正後。初回実測で `popup-get-state` に `ok` が
  無い不具合を検出し修正、回帰テスト化）
- 返信完了（既定しきい値 0 のため 2 秒・8 秒いずれも）: 通知 `muse:<tabId>:reply:<msg>`、
  音 `preset:soft-chime` 成功、未読 1、サイドバー `done-unread`、favicon 差し替え、title 前置。
  しきい値を明示設定した場合のみ、しきい値未満で音・バルーンが抑止される
- しきい値未満（3 秒）: 音・バルーンなし、未読／サイドバー／favicon は通常どおり（REQ-2.6）
- 承認（拒否＋許可の併存）: RPC 失敗（`no-fiber`）→ `route: dom` → DOM フォールバックで検出、
  通知＋`preset:bright-bell` 成功、サイドバー `waiting`、解消で通知クリア・`idle` 復帰
- ログアウト状態の muse.ai: `selector-missing` を health に記録しバッジ「!」／popup に表示
- 孤児化からの自己回復: 拡張を再読み込みして content script を孤児化させても、次のスキャンで
  再注入して health `ok`・サイドバー描画が復帰（タブはリロードしない。REQ-8.13）
- 診断出力のビルド識別（`version` / `build.settingsSchema` / `build.capabilities`）と、
  popup を開いたときの自動再照会（1 回）を追加（古いビルド・孤児化の切り分け用）
- **UI のロケール対応**: ブラウザ言語が `ja*` 以外なら英語 UI／英語通知、`ja*` なら日本語。
  popup は実 Chrome を `--lang=en-US` で起動して英語表示を確認し、英語 UI のストア画像も生成
- 実測（v1.0.0）: マニフェスト `1.0.0` / `settingsSchema 2` / `replyThreshold 0`、
  拡張再読み込み（孤児化）後のスキャンで `reinjectAt` 記録・health `ok`・スナップショット復帰。
  popup は `v1.0.0` を表示し、`capabilities` に 3 機能が並ぶ
- 再起動時に、busy 上限を超えた古い実行と 1 時間より前の失敗コードを捨てる（表示の陳腐化防止）
- 実ページでアンカーが無い場合のフォールバック（`[data-message-item]`）と、Provider 不可時の
  bridge（React Query）承認経路を追加（P-9 / P-5 の実測に基づく）

## 4.2 1.0.1 の修正

- **サイドバーの稼働中 ● が消えない**: 表示中でない会話の `run` は完了判定が届かず残っていた。
  `state-machine` に `expire-run` を追加し、`scan`（30 秒アラーム）で全セッションの
  `busyUpperBoundMs`（30 分）超過 run を**無音で**失効させる（stalled 通知は出さない）。
  テスト +3。
- **通知アイコン `Unable to download all specified images.`**: `iconUrl` が相対パスだと
  Chrome が取得できない（実 Chrome で再現）。`chrome.runtime.getURL()` の絶対 URL に変更し、
  `notifications.create` の `lastError` を消費。失敗は `notificationErrors` として診断に記録。
  テスト +2。

実測: 実 Chrome の `runTest('reply')` で `balloonCreated: true` / `notificationErrors: []`。

## 4.3 1.0.2 の変更（Web Store の日英表示）

- `_locales/en/messages.json` / `_locales/ja/messages.json` を追加し、manifest の
  `name` / `short_name` / `description` / `action.default_title` /
  `commands.toggle-mute.description` を `__MSG_*__` に変更。`default_locale: en`。
- Chrome の UI 言語に応じて拡張名と短い説明が切り替わる。Chrome Web Store の
  **詳細説明**は manifest ではなくダッシュボードの言語別設定（`store/listing-*.md` を貼付）。
- `chrome --pack-extension` で `_locales` を含む CRX 生成に成功（80.0 KiB）。
- テスト +1（placeholders の解決・長さ上限・日英文言）。

## 4.4 1.1.0 の追加（任意の自動承認）

- **既定 OFF**。設定スキーマ v3 の `global.autoApprove`（`enabled` / `scope`）。有効化は
  popup の明示操作とリスク確認を経た場合だけ。
- **ページ側**: `decide-approval` を追加。対象の承認だけを、サーバ提示の decision と
  許可リスト内の `allow_always` scope で決定。決済系 3 種は常に対象外（D-1）。
  targetKey と sendRequest の送信直前再確認、認可 5 秒、`status === 'approved'` の明示確認
  （消滅だけでは成功にしない）、全 RPC への `expectedTargetKey`。
- **SW 側**: 承認一覧→eligible のみ最大 20 件→1 件ごとの設定再読込→decide。
  60 秒クールダウン（タイムアウトは次回一覧で確認）、ラン直列化＋追随 1 回、
  1 ラン 60 秒上限と繰り越し、probe、`autoDiscardable:false` の有効時のみ適用（D-5）、
  discarded タブのスキップ（D-2）。
- **通知**: 自動承認成功は silent に状態機械へ追加→`approval-removed` として解決し、
  音・バルーンを出さない。失敗・対象外は通常通知。DOM フォールバックは対象外。
- **テスト**: 163 → **206**（+43）。ページ決定の全分岐、targetKey と sendRequest、readback、認可期限、
  SW の再読込・クールダウン・直列化・最大件数・無効時非実行、設定 v3、manifest 権限。
  `/s/` 共有ページは content script・監視・probe の対象外。
- **実機確認**（§11）は未実施。`docs/manual-tests.md` の I-1〜I-6 を「未確認」として記録。
- **U-A の決定**: U-A1 は現行案（allow_always）／U-A2 は 2 値維持。U-A3 は推奨 A
  （バッジ紫＋件数 0 時の `A`＋ツールチップ＋popup バナー）。U-A4 は推奨 2（§11 と現行版
  審査後に Unlisted→Public、v1.1.0 は未提出）。U-A5 は推奨 1（成功時は通知なし）。

## 4.5 1.2.0 の追加（プロンプト履歴）

- **既定 ON**。設定スキーマ v4 の `global.promptHistory.enabled`。無効化は popup の
  トグルだけ。権限の追加なし、バージョンは 1.2.0。
- **履歴**: 会話ごとに最大50件（合計1,000,000文字まで）、連続重複を畳む。保持は
  content script のメモリ内のみで、storage・SW・診断へは送らない。再読み込み・
  会話切替で破棄する。
- **操作**: 先頭行で `↑` して履歴へ入り、閲覧中は位置によらず `↑` / `↓` で移動する。
  下書きを退避・復元し、手編集・`Esc`・IME開始・マウス移動で安全に解除する。
  添付がある状態では履歴に入らず、挿入失敗時は元のテキストへ復元する。自動送信なし。
- **テスト**: 216 → **232**（+16）。履歴の上限・重複畳み込み・閲覧と下書き復元・
  位置無関係移動・手編集/Esc の安全策・無効/IME/修飾キー・添付と挿入失敗・
  会話切替での破棄と本文の非混入、設定 v4。実機の Phase 0（挿入認識）と
  §10 の確認項目は `docs/manual-tests.md` の J-0〜J-5 に未確認として記録。

## 4.6 1.3.0 の追加（リスト継続）

- **既定 ON**。設定スキーマ v5 の `global.listContinuation.enabled`。
- **純関数層**（`src/shared/list-continuation.js`）: 箇条書き・数字・タスクの次項目、
  桁上がりと先行ゼロ維持、空項目でのリスト終了（v1.3.0 当時。v1.3.6 で開始マーカーは残して改行する形へ改訂）、水平線・引用・フェンス内の除外。
- **書き込み**: Shift+Enter のときだけ、成功した場合のみイベントを消費する。
  失敗時は通常の改行に任せ、DOM 直接書き換えへのフォールバックはしない。
  空項目削除は範囲選択＋`execCommand('delete')`。
- **テスト**: 232 → **245**（+13）。純関数の表駆動ケース、発火ガード、textarea と
  contenteditable（Selection/Range・execCommand）の実経路、設定 v5、popup。
  実機確認は `docs/manual-tests.md` の K-0b・K-1〜K-9 が未確認。

## 5. 残る外部作業（実装では代替できないもの）

1. **Phase 0 プローブの実測**（P-0〜P-16）。ログイン済みの実 muse.ai と Chrome が必要で、
   このビルド環境では実行できない。popup の「Phase 0 プローブ」ボタンと SW コンソール
   （`Muse.core.runtime.probePhase0()`）で、値を伏せたレポートを取得できる。
2. 上記結果に基づく「仮」の確定（`src/shared/config.js` / `src/shared/selectors.js` の 1 か所）。
3. 実機の手動検証（`docs/manual-tests.md` の A〜H）。

いずれもコード変更を伴う場合があるが、実装は叩き台の値で動作し、値の差し替えだけで
追従できる構造になっている（数値・方式は `config.js`、セレクタ・語彙は `selectors.js`）。
