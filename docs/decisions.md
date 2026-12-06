# 未決事項（U-1〜U-25）の採用値

仕様書 §11 の未決事項について、実装が採用している値（＝仕様の「仮」）を一覧する。
Phase 0（`docs/phase0-probes.md`）または仕様レビューで確定したら、この表と
`src/shared/config.js` を同時に更新する。値の変更がロジック変更を伴わないよう、
数値・方式は `config.js` に集約してある。

| U | 論点 | 採用値 | 実装箇所 | 状態 |
|---|---|---|---|---|
| U-1 | 生成時間しきい値の配分と既定値 | **既定 0（しきい値なし＝すべての完了で通知）** / 承認は適用なし。設定で返信・背景に 1 秒以上を指定可能（ユーザー決定。仕様の叩き台 5 秒から変更） | `settings.typeDefaults`, `config.thresholds`, popup の種別設定 | 確定（ユーザー決定。P-15 で必要なら再検討）。設定スキーマ v3 で、旧既定 5 秒の保存値は 0 へ移行する |
| U-2 | しきい値の計測区間に承認待ちを含めるか | 含めない（承認出現で park、決定で再開） | `state-machine.addApprovals` / `removeApprovals`, `config.thresholds.parkDuringApproval` | 未確定（P-4） |
| U-3 | MIN_DELTA 型の第 2 軸 | 併用しない | `config.thresholds.useMinDelta=false` | 未確定 |
| U-4 | 完了系の自動消去秒数・dismissOnReturn・失敗系の扱い | 5 秒。dismissOnReturn は未実装。失敗系も 5 秒で消す | `config.notification.completionClearMs` / `failureClearMs`, `core.emitNotification` | 未確定 |
| U-5 | 集約ウィンドウと種別 | 3 秒。reply / background を集約、承認と失敗は対象外 | `config.notification.aggregateWindowMs`, `core.enqueueAggregation` | 未確定 |
| U-6 | 失敗系のサイドバー表示 | 停止中に畳む（表示しない） | `state-machine.displayState` | 未確定 |
| U-7 | メディア完了の種別扱い・猶予・ハッシュ台帳 | 通常返信の下位ケース。猶予は未実装（ready 安定で確定）。ハッシュ台帳は未実装 | `config.media`, `content.mediaSnapshot` | 未確定（P-11） |
| U-8 | 「確定不能（要確認）」の置き方 | 状態機械の内部状態（表示状態に含めない）。popup で提示 | `state-machine` の `undetermined`, `core.getPopupState` | 未確定 |
| U-9 | 停滞時の扱い・busy 上限 | 30 分で stalled（失敗系）。stop 残留で完了へ倒さない | `config.reply.busyUpperBoundMs`, `config.failure.stalledMs` | 未確定 |
| U-10 | プリセット音の方式・カスタム形式・総数/総容量 | WebAudio 実行時合成。mp3/wav/ogg、1 ファイル 5MB、全体 10 件 / 15MB | `src/offscreen/offscreen.js`, `config.audio` | 一部未確定（形式・上限） |
| U-11 | 設定の保存先分担 | 設定は `storage.local` の 1 キー。揮発状態は session、ジャーナルは local | `core.loadSettings` / `loadJournal` / `loadSessionState` | 未確定（三分担は未採用） |
| U-12 | 通知 priority とアイコンの種別配分 | 承認 2 / 返信 1 / 背景 1 / 失敗 1（変更可）。アイコンは種別で差し替え | `settings.typeDefaults`, `notifier.iconFor` | 未確定 |
| U-13 | クリックで SPA 遷移するか | 前面化のみ（遷移しない） | `core.onNotificationClicked` | 未確定 |
| U-14 | タブ消滅時のフォールバックの深さ | 最近の muse.ai タブまで。新規タブは開かない | `core.onNotificationClicked` | 未確定 |
| U-15 | 承認通知に requireInteraction を使うか | 使わない（解消時クリアで残す） | `config.notification.requireInteractionForApproval=false` | 未確定 |
| U-16 | 通知文面へのセッション名・アシスタント名 | チャット名まで含める（取れなければ muse.ai）。アシスタント名は使わない | `i18n.compose`, `core.sessionNameFor` | 未確定 |
| U-17 | ホスト権限の方式 | 常時付与（`host_permissions`）。`optional_host_permissions` は使わない | `manifest.json` | 未確定 |
| U-18 | 一時ミュートの候補とショートカット | 15/30/60 分。`Ctrl+Shift+M` で 15 分トグル。解除時に未通知承認を通知 | `config.audio`, `manifest.commands`, `core.setMute` | 未確定 |
| U-19 | バッジ構成・ミュート中マーカー・favicon 3 状態 | 未読数のみ（承認合算なし）。ミュートマーカーなし。3 状態ライフサイクルなし | `config.badge`, `config.visual.runningLifecycle=false` | 未確定 |
| U-20 | export/import・dry-run・診断マスキング例外・escape hatch | export/import なし。dry-run なし。例外は日時・数値・真偽値・既知コード。escape hatch は未実装 | `config.settings`, `config.diagnostics`, `masking.js` | 未確定 |
| U-21 | サイドバー表示の駆動 | 遷移イベント駆動＋低頻度 reconcile（3 秒・活動時のみ） | `content.onMutation` / `ensurePolling`, `core.refreshUi` | 未確定（P-13） |
| U-22 | 表示状態の競合時の優先順位 | 承認待ち ＞ 完了（未読、run 無し）＞ 稼働中 ＞ 停止中 | `state-machine.displayState` | 未確定 |
| U-23 | 検出不能と判定するまでの時間 | 60 秒（タブ消滅は連続 3 回失敗） | `config.health`, `core.handleSnapshot` / `scan` | 未確定 |
| U-24 | 停止中の行の表示 | 表示なし（状態不明行と区別しない。検出不能はバッジ/popup） | `config.sidebar.showIdle=false`, `content.paintRows` | 未確定 |
| U-25 | 承認 `payload.type` の出し分け範囲 | 文面のみ（音は approval 共通） | `i18n.compose`, `settings.typeDefaults('approval')` | 未確定（P-4） |

## 確定の手順

1. `docs/phase0-probes.md` の該当 P を実行し、記録を残す。
2. `src/shared/config.js`（数値）または `src/shared/selectors.js` / `src/main-world/provider-rpc.js`
   （形・セレクタ）を更新する。
3. この表の「状態」を「確定（P-xx）」に変え、根拠を書く。
4. `npm test` を通し、必要なら `test/fixtures/muse-dom.js` を実測に合わせる。

## v1.1 自動承認の未決事項（U-A1〜U-A5）

仕様書 `doc/muse-notify-auto-approve-v1.1-spec.md` §12 の扱い。実装は U-A1 の現行案のみ
採用し、その他は独断で確定していない。

| U | 状態 |
|---|---|
| U-A1 | 確定（仕様の現行案どおり。サーバ提示＋許可リスト内 scope の `allow_always` を採用） |
| U-A2 | 確定（3 値目の scope は追加しない。2 値のまま） |
| U-A3 | 確定（推奨 A）。有効中はバッジを紫にし、件数 0 のときは `A` を表示。件数時は紫背景、検出異常「!」は赤を優先。ツールチップと popup の常設バナーにも有効状態を出す |
| U-A4 | 方針確定（推奨 2）。v1.1.0 は未提出。§11 実機確認と現行版の審査状況を確認後、**Unlisted で提出 → 問題なければ Public** |
| U-A5 | 確定（推奨 1）。自動承認成功時の完了通知は出さない（REQ-A7.2 を維持） |
