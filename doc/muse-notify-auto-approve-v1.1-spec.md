# Muse Notify 自動承認機能 仕様書（v1.1 追加機能）

- 作成：2026-12-07
- 状態：叩き台 v0.1（コピー元と逸脱点は確定。§12 の未決事項は実装前に潰す）
- 対象：公開済み Chrome 拡張「Muse Notify (Unofficial)」（repo: `~/workspace/muse-ai-extension-repo`、現行 v1.0 系）
- 前提仕様：v1 仕様書 `~/workspace/muse-ai-extension/muse-ai-extension-v1-spec.md`。本書は v1 への追加仕様であり、本書と v1 が矛盾する箇所は §2 の改訂一覧に列挙した範囲でのみ本書が優先する

## 0. 目的・範囲

- 目的：muse.ai の承認リクエストを、利用者が事前に有効化した場合に限り自動で承認し、離席中や背景作業中に承認待ちで処理が止まるのを防ぐ
- REQ-A0.1：自動承認は既定で **無効（OFF）** とする。インストール時・更新時のいずれでも自動で有効化しない
- REQ-A0.2：対象は muse.ai のタブが開いている状態に限る（v1 REQ-0.3 と同じ。ゼロタブでは何もしない）
- REQ-A0.3：行わないこと
  - 拒否（deny）の自動送信
  - サーバが提示していない decision や scope の生成・拡大
  - DOM クリック代行（ボタンの合成クリック、React ハンドラの直接実行）
  - ページ全体の API 改変（`attachShadow` 書換え等。v1 REQ-0.9 を維持）
  - 認証情報の取得・保持、暗号化 WebSocket プロトコルの再実装（v1 REQ-0.6 を維持）
  - `egress.permissions*` 等、承認決定以外のポリシー変更 RPC の呼び出し

## 1. コピー元とライセンス

### 1.1 正本

- コピー元：Tompes/muse-auto-approve（https://github.com/Tompes/muse-auto-approve）
- 固定する版：commit `3b43ba8`（2026-09-24 時点の HEAD、version 0.3.0）。実装開始時にこの commit から取得し、後続 commit への追随はしない
- ライセンス：MIT（Copyright (c) 2026 Tompes）。本拡張も MIT のためライセンス互換の問題はない

### 1.2 流用に伴う義務

- REQ-A1.1：流用したコードを含むファイルには、元の著作権表示と MIT ライセンス文への参照を残す
- REQ-A1.2：repo 直下に `THIRD_PARTY_NOTICES.md` を新設し、プロジェクト名・著作権者・ライセンス全文・取得 commit を記載する
- REQ-A1.3：流用は §3 の対応表の範囲に限る。対応表に無いファイル（リリース用スクリプト、CRX 署名、アイコン、ストア素材等）は取り込まない

## 2. v1 仕様からの方針転換（改訂一覧）

自動承認は v1 の読み取り専用方針と正面から矛盾する。次を改訂対象として明示し、実装と同一 PR で文書側も直す。

| 対象 | 現行 | 改訂後 |
|---|---|---|
| v1 仕様 REQ-0.5 | RPC は read-only のみ。`egress.approval.decide` は呼ばない | 例外を新設：§5 の条件を全て満たす場合に限り `egress.approval.decide` と確認用の `egress.approval` を呼んでよい。その他の書き込み RPC は引き続き禁止 |
| `SECURITY.md` の Design boundaries | "It never decides approvals" | 自動承認の条件（既定 OFF、リスク確認、対象範囲、決済除外）を書いた境界へ書き換え |
| `PRIVACY.md` | 送信は読み取り呼び出しのみ、という趣旨 | ページ外への送信が無い点は不変（決定は開いているページ内の既存接続で行う）。承認の決定を行う旨を追記 |
| README / ストア説明文 | 通知・状態表示のみ | 自動承認を第3の機能として追記。既定 OFF であることを明記 |
| manifest テスト | read-only 前提の検証を含む | decide を許可リスト方式で検証する形へ更新（§10） |

- REQ-A2.1：権限の追加はしない。コピー元が使う `storage` / `scripting` / `alarms` は全て現行 manifest に存在する。host も `https://muse.ai/*` のまま変えない
- REQ-A2.2：バージョンは v1.1.0 とする（package.json と manifest.json の一致を既存テストで担保）

## 3. ファイル対応表（流用・適合・新規）

現行 repo は ES module ではなく classic script + `Muse` 名前空間で構成されているため、コピー元の `.mjs` をそのまま置くのではなく、関数単位で移植し現行の流儀に合わせる。「そのまま」はロジックと不変条件についてであり、モジュール形式と命名は現行側に合わせる。

| コピー元（3b43ba8） | 取り込み先 | 扱い |
|---|---|---|
| `extension/lib/page-rpc.mjs` の `museRpc`（decide 経路、decisionFor、watch） | `src/main-world/provider-rpc.js` に `decide-approval` オペレーションを追加 | ロジック流用。既存の Provider 特定・購読・正規化と統合する（§4） |
| `extension/lib/worker.mjs`（run / approveOne / scan / probe） | `src/background/core.js` に自動承認ランを追加 | ロジック流用。既存の状態機械・駆動系と統合する（§5）。ただし §3.1 の逸脱あり |
| `extension/content.js`（tick / wake 中継） | 取り込まない | 現行 content script が同等の wake 中継とポーリングを持つため流用不要 |
| `extension/lib/popup-view.mjs`（有効化時のリスク確認、lastEvent 表示） | `src/popup/popup.js` / `popup.html` | 振る舞いを流用。文言は §8 の日英文案で置き換える |
| `extension/lib/i18n.mjs` と `_locales` | 取り込まない | 現行 `src/shared/i18n.js` にキーを追加する |
| `tests/page-rpc.test.mjs` / `tests/worker.test.mjs` | `test/main-world.test.js` / `test/core.test.js` へ相当テストを追加 | テストケースの観点を流用し、現行ハーネス（`node --test`、CommonJS 系）で書き直す |
| `docs/protocol.md` / `docs/architecture.md` | 本書 §4・§5 の出典として参照のみ | repo へはコピーしない |

### 3.1 コピー元からの逸脱（全件）

元コードのままにしない箇所はここに全件列挙する。これ以外で元ロジックを変えた場合は、逸脱として本節へ追記してから実装する。

- **D-1（安全側の逸脱）**：決済系 type を自動承認の対象から外す。コピー元は `scope: 'all'` のとき `browser_checkout` / `stripe_link_checkout` / `shopify_checkout` も承認し得るが、本拡張では scope によらず常に対象外とする（§4.3）
- **D-2**：コピー元の `scan()` にある「全タブが discarded の場合に最も最近のタブを reload する」挙動は取り込まない。v1 REQ-0.8（監視対象タブのリロード禁止）を優先し、discarded タブはスキップして検出不能として扱う
- **D-3**：コピー元の content script の無条件3秒ポーリングは取り込まない。駆動は現行の3段（push wake / 条件付きポーリング / alarms 30秒）をそのまま使う（§5.1）
- **D-4**：設定の保存形はコピー元の単独 `settings` キーではなく、現行の設定構造へ統合する（§6）
- **D-5**：コピー元は有効中 `autoDiscardable: false` を設定する。本拡張でも自動承認が有効な間に限り採用し、無効化したら元へ戻す。現行 config の `driving.preventDiscard` とは独立した条件とする

## 4. ページ側（MAIN world）の決定処理

取り込み先は既存の `src/main-world/provider-rpc.js`。既存オペレーション（`approvals` 等）とは別に、書き込みを伴う唯一のオペレーション `decide-approval` を追加する。

### 4.1 入出力の線引き

- REQ-A4.1：service worker からページへ渡すのは `{ approvalId, scope, authorizedUntil }` のみとする
- REQ-A4.2：`decision_options` の中身はページ外へ出さない。可否判定と decision の組み立ては全てページ内で行う（現行の許可リスト方式の維持。SW 側は id / type / status / decision 名だけを受け取る）
- REQ-A4.3：戻り値は `{ ok: true, status: 'approved', decision }` / `{ ok: true, status: 'no_longer_pending' }` / `{ ok: false, code }` のいずれかとし、例外は投げない（既存 `run()` の包み方に合わせる）

### 4.2 手順（コピー元の `museRpc` decide 経路どおり）

1. origin が `https://muse.ai` でなければ `wrong_origin`
2. Provider を再特定する（既存の特定手順）。取れなければ `rpc_unavailable_or_ambiguous`
3. `egress.approvals` を再照会し、対象 `approvalId` が pending に残っているか確認する。無ければ `no_longer_pending`
4. §4.3 で decision を組み立てる。組み立てられなければ `unsupported_decision`
5. 送信直前に Provider を再特定し、targetKey が手順2と同一でなければ `gateway_changed`。実装では安全側の追加条件として、手順2で取得した `sendRequest` と同一の関数であることも確認し、異なれば `gateway_changed` とする
6. `authorizedUntil` を過ぎていれば `authorization_expired`（認可の有効期間は発行から5秒。コピー元の `AUTHORIZATION_MS`）
7. `egress.approval.decide` を送る。引数は `approval_id`、decision 一式、`notification_channel: 'ui'`。`reason` / `expires_at_ms` は付けない
8. 成功判定は、decide の応答または確認用 `egress.approval` 照会で、同一 id の `status === 'approved'` が明示された場合のみ。pending から消えただけでは成功としない。確認できなければ `approval_not_confirmed`
9. 全 RPC 呼び出しに `expectedTargetKey` を付ける（現行 `send()` は付けていないため、decide 経路では targetKey をページ内で保持して渡す形に拡張する）

### 4.3 decision の組み立て（コピー元の `decisionFor` どおり＋D-1）

- 前提を満たさないものは対象外（null）とする：id が文字列でない／期限切れ／type が対象外
- `scope === 'network'` のときは type `network` のみ対象
- 対象 type（D-1 適用後）：`network` / `connector` / `device` / `browser_action` / `browser_task_confirmation` / `outgoing_media`
  - 対象外（常時）：`browser_checkout` / `stripe_link_checkout` / `shopify_checkout`、および未知の type
- decision の優先順位：
  1. サーバ提示の `allow_always` で、`label.kind === 'allow_always_scoped'` かつ scope が許可リスト（`destination` / `destination_domain` / `entity` / `connector_all_actions` / `recipient`）にある場合は、その scope をそのまま使って `allow_always`
  2. `allow_once` が提示されていれば `allow_once`
  3. どちらも無ければ対象外

## 5. service worker 側のラン

取り込み先は既存の `src/background/core.js`。既存の承認検出（RPC 照会と状態機械への `approval-added`）と別に、自動承認ランを持つ。

### 5.1 駆動

- REQ-A5.1：駆動源は現行の3段を共用する。push wake（`approvals.snapshot` / `task.status`、ペイロードは読まない）／content ポーリング（現行条件）／`chrome.alarms` 30秒スキャン
- REQ-A5.2：ランは同時に1つだけ。実行中のトリガは捨てず、追随ランをちょうど1回だけ予約する
- REQ-A5.3：1ランで処理する承認は最大20件（コピー元の `MAX_PER_RUN`）。ページ呼び出しのタイムアウトは現行 `injectionTimeoutMs`（15秒）を共用する

### 5.2 ランの手順

1. 設定を読む。自動承認が無効なら即終了する（probe 用途を除く）
2. 対象タブで承認一覧を取得し、対象（eligible）のみをキューにする。eligible の判定はページ側 §4.3 と同一基準で、SW 側は一覧取得時にページが付けた eligible フラグを使う
3. 失敗クールダウン中（§5.3）の id はキューから外す
4. **1件ごとに送信直前に設定を再読込する**。無効化されていた、または scope がラン開始時から変わっていたら、その場でランを打ち切る。あわせてラン開始から60秒を超えていれば、残りを送信せず終了する（§5.4）
5. `decide-approval` を呼び、`approved` の件数を数える
6. 結果を §6.2 の lastEvent へ記録する

### 5.3 失敗時の扱い

- REQ-A5.4：送信に失敗した、または確認できなかった承認は、60秒間は再送しない（コピー元の `RETRY_MS`。クールダウンは SW メモリ上で保持し、永続化しない）。ただし、ページ呼び出しが15秒でタイムアウトした場合は、ページ側で決定が適用された可能性があるため失敗扱いにせず、次回の一覧取得で pending の有無を確認する
- REQ-A5.5：失敗しても自動承認を勝手に無効化しない。失敗は記録して次回ランで再試行する（コピー元の不変条件1）
- REQ-A5.6：自動承認が有効な間、muse.ai タブへ `autoDiscardable: false` を設定する（D-5）。無効化・タブ消滅時に追随する。無効化時に戻すのは本機能が設定したタブだけとし、`preventDiscard` など他の機能が所有するタブは変更しない。追跡は session storage に保持し、Service Worker の再起動後も継続する

### 5.4 1ランの時間上限

- REQ-A5.7：ラン開始から60秒を上限とする。次の承認を送信する前に超過を確認し、超過時は残りを pending のまま次回ランへ繰り越す
- 繰り越し分は失敗扱いにせず、クールダウンしない。即時の追随ランは予約せず、次回のトリガまたは30秒スキャンに任せる
- この終了は `lastEvent` に status `retrying`、code `run_deadline` として記録する

## 6. 設定と記録

### 6.1 設定（現行 `src/shared/settings.js` へ統合。D-4）

現行設定の `global` に次を追加する。設定スキーマの version は 2 → 3 へ上げ、移行は既存の normalize 経路で行う（旧設定に項目が無ければ既定値で埋める）。

```js
autoApprove: {
  enabled: false,        // 既定 OFF（REQ-A0.1）
  scope: 'network'       // 'network' | 'all'。'all' でも決済系は対象外（D-1）
}
```

- REQ-A6.1：`enabled` を書くのは popup のユーザー操作だけとする。SW・content・MAIN world のいずれも `enabled` を書き換えない
- REQ-A6.2：scope の意味は「network のみ」か「決済系を除く全 type」か、の2値に限る。type 単位やサイト単位の細分は本版では持たない（信頼リスト方式は採らない）

### 6.2 記録

現行設定とは別キーで、次を `chrome.storage.local` に保持する（コピー元の `lastEvent` / `lastRun` 相当）。

```js
autoApproveState: {
  lastEvent: { status, code, type?, decision?, at } | null,
  lastRun: { at, reason } | null,
  approvedTotal: 0
}
```

- `lastEvent.code` は失敗コードだけを持ち、成功時は `null` とする
- REQ-A6.3：記録するのはコード・type・decision 名・時刻だけとする。承認の payload、宛先、会話内容は記録しない（v1 REQ-0.7 を維持）
- REQ-A6.4：履歴の一覧（活動ログ）は本版では持たない。popup に出すのは直近1件と累計件数までとする

## 7. 既存の通知機能との関係

自動承認が動くと、承認通知（音・バルーン・バッジ）との競合が起きる。次の順序で処理する。

- REQ-A7.1：RPC 経路で新規 pending を検出したら、自動承認が有効かつ eligible な承認については、通知より先に自動承認ランを試みる
- REQ-A7.2：自動承認が成功した承認については、承認リクエストの音・バルーンを出さない。状態機械上は通常の `approval-removed`（解決済み）として流し、サイドバー表示を承認待ちのまま残さない
- REQ-A7.3：eligible でない承認、失敗した承認、自動承認が無効なときの承認は、現行どおり通知する。失敗した承認の通知は、ラン失敗の記録（§6.2）と重複してもよいが、音は1回だけとする
- REQ-A7.4：DOM フォールバック経路で検出した承認は自動承認の対象にしない（decide は RPC 経路でのみ行う。RPC が使えない状態でクリック代行へ切り替えることはしない）

## 8. popup・UI

- REQ-A8.1：popup に「自動承認」セクションを新設する。要素は次の4つに限る
  1. 有効／無効トグル
  2. scope の選択（「ネットワークのみ」／「決済を除くすべて」）
  3. 直近の結果（§6.2 の lastEvent を文面化したもの）と累計承認件数
  4. 接続確認（probe）。自動承認が無効でも実行でき、pending 件数と eligible 件数を出す（コピー元の probe 相当）
- REQ-A8.2：有効化のたびにリスク確認を挟む。トグルを ON にする操作では確認文を表示し、利用者が明示的に同意した場合だけ `enabled: true` を保存する（コピー元の不変条件1）。確認文の要点：承認の確認を経ずに muse.ai の処理が進むこと、対象範囲、`allow_always` が選ばれる場合は恒久許可が付くこと、決済系は常に対象外であること
- REQ-A8.3：文言は日英両ロケールに用意し、現行 `src/shared/i18n.js` のキー追加で実装する。キーの目安：`ui.autoApprove.title` / `.risk` / `.scopeNetwork` / `.scopeAll` / `.lastApproved` / `.lastFailed` / `.probeResult` 他、失敗コード（§9）ごとの表示文
- REQ-A8.4：自動承認が有効な間は、バッジや popup 上で有効であることが一目で分かる表示にする（具体形は §12 の U-A3）

## 9. 失敗コード

ページ側・SW 側を通して次のコードを使い、popup と診断ではコードごとに文面を引く。生の例外文や RPC 応答本文をそのまま表示・記録しない。

`invalid_scope` / `wrong_origin` / `rpc_unavailable_or_ambiguous` / `unsupported_decision` / `gateway_changed` / `authorization_expired` / `approval_not_confirmed` / `rpc_failed` / `no_result` / `interrupted` / `no_muse_tab` / `disabled` / `busy` / `run_deadline`

## 10. テスト

- REQ-A10.1：既存のテスト実行（`npm test`、`node --test`）に乗せる。追加の対象は次のとおり
  - ページ側：decision 組み立ての全分岐（scope 制限、許可リスト外 scope の `allow_always` を選ばない、期限切れ、決済系の常時除外、未知 type の除外）、送信直前の targetKey と sendRequest の再確認、認可期限切れ、成功判定（消滅だけでは成功にしない）
  - SW 側：設定の送信直前再読込による打ち切り、クールダウン60秒、ラン直列化と追随1回、最大20件、1ランの60秒上限と繰り越し、無効時は一覧取得すらしないこと
  - 設定：スキーマ version 3 への移行、壊れた値の normalize（scope の不正値は `network` へ倒す）
  - manifest：権限集合が現行と完全一致すること（追加が無いことの担保）
- REQ-A10.2：コピー元のテストが固定している不変条件（§0・§4・§5 の各条件）は、対応するテストが本 repo 側にも存在することを確認してから完了とする

## 11. 実機確認（自動テストの対象外）

実装後、実 muse.ai で次を確認し、結果を `docs/manual-tests.md` へ追記する。

1. network 承認が自動で通り、処理が再開すること。通知音が出ないこと（REQ-A7.2）
2. scope `network` で connector 承認が自動承認されず、通常通知が出ること
3. 決済系カード（出る環境があれば）が scope `all` でも自動承認されないこと。出なければ未確認として記録する
4. ラン実行中に popup で無効化すると、残りの承認が送信されないこと
5. タブを切り替えた直後の承認で `gateway_changed` により誤送信が起きないこと
6. 拡張をリロードした後、開いているタブで自動承認が再び働くこと（再注入の既存経路で足りるか）

## 12. 未決事項

- U-A1：`allow_always` の扱い。本書ではコピー元どおり「サーバ提示＋許可リスト内 scope なら自動で選ぶ」とし、現時点はこの案を維持する（利用者判断）。初回は `allow_once` のみに倒す案もあり、実機確認 §11-1 の結果で再判断する
- U-A2：D-1 の決済系除外を、将来 scope の3値目（決済込み）を設けて解禁するか。本版では持たない
- U-A3：有効中の常時表示の具体形（バッジ色・popup バナー等）
- U-A4：ストア再提出の要否と時期。機能追加のため説明文・プライバシー表記の変更を伴い、提出する場合は v1.0.2 の審査結果を待つかどうかを含めて判断する
- U-A5：自動承認した承認について、音なしの控えめな完了通知（バルーンのみ等）を出すかどうか。本書では出さない形（REQ-A7.2）とした

## 禁止事項（実装時）

- 対象 repo 以外の変更、対象外ファイルの無関係なリファクタ
- コピー元の後続 commit への追随、対応表に無いファイルの取り込み
- force push、マージ、タグ付け、ストア提出（これらは利用者の担当）
- §3.1 に無い逸脱の独断実装。必要になったら逸脱として本書へ追記し、報告して止まる

## 完了条件

- §10 のテストが全件 pass し、既存テストに回帰がない
- §2 の文書改訂（PRIVACY / SECURITY / README / manifest テスト）が同一変更に含まれている
- §11 の実機確認が記録されている（実施できない項目は未確認と明記されている）
