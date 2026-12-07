# 要件トレーサビリティ（REQ → 実装 → 検証）

仕様書 `doc/muse-ai-notify-v1-spec.md` の全 REQ を、実装箇所と検証証跡に対応付ける。
「状態」列の意味:

- **実装済** — 仕様どおり実装し、自動テストまたは実装上の担保がある
- **仮値** — 実装済みだが、数値・方式が Phase 0（§9）または未決事項（§11）の叩き台
- **保留** — 仕様が「Phase 0 の結果で確定」「決定まで実装対象に含めない」としており、
  未確定のため実装していない（確定後に実装する）
- **対象外** — v1 の範囲外（§0.3）

自動テストの実行: `npm test`（Node 標準テストランナー、依存ゼロ）。
カバレッジ: `npm run test:coverage`。

## §0 目的・範囲（不変条件）

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 0.1 | `constants.KIND`（reply / approval / background）。`state-machine`・`core.dispatchNotify` が 3 種別＋疑似種別を扱う | `notifier.test.js`, `core.test.js` | 実装済 |
| 0.2 | サイドバー状態表示: `content.paintRows` / `dom.threadRows` / `core.refreshUi` | `content.test.js`（属性描画）, `dom-utils.test.js`（行特定） | 実装済 |
| 0.3 | ゼロタブでは検出しない: `core.scan` は muse.ai タブが 0 件なら RPC も走らない。popup に「タブが開かれていません」を表示 | `core.test.js`（leader 不在） | 実装済 |
| 0.4 | manifest v3・`background.service_worker`・`permissions` 5 種・host は muse.ai のみ | `manifest.test.js`（権限完全一致） | 実装済 |
| 0.5 | 参照系 RPC のみ（`egress.approvals` / tasks 候補）。決定系 RPC 名はソースに存在しない | `manifest.test.js`（forbidden token 走査） | 実装済 |
| 0.6 | 認証情報を預からない・独自 WS を張らない（`provider-rpc` はページ内 Provider を再利用） | `manifest.test.js`（fetch/XHR/WebSocket 不使用） | 実装済 |
| 0.7 | ページ外へ渡すのは許可リスト項目のみ。本文は `hashString` で同一性だけ送る | `content.test.js`（本文が JSON に含まれない）, `core.test.js`（診断に実値なし）, `main-world.test.js`（応答値が漏れない） | 実装済 |
| 0.8 | `tabs.reload` を一切呼ばない（出現しない）。クリックは前面化のみ | `manifest.test.js`, `core.test.js`（クリック）, `test/core.test.js`（reload API 不在） | 実装済 |
| 0.9 | `attachShadow` 等の API 改変なし・合成クリックなし（`onUserStopClick` は観測のみ） | `manifest.test.js`（API 改変 token 不在）, `content.test.js` | 実装済 |
| 0.10 | セレクタは testid / 属性 / 構造のみ。`class*= ` 不使用 | `dom-utils.test.js`, `manifest.test.js` | 実装済 |
| 0.11 | メディア/本文の外部送信・TTS なし（`fetch` 不在） | `manifest.test.js` | 実装済 |
| 0.12 | 外部コードの流用なし（全ファイルを本プロジェクトで記述。アイコンのみ `tools/make_icons.py` で自前生成） | `manifest.test.js`（外部 URL 不在） | 実装済 |
| 0.13 | テキスト変化即通知なし（AND 条件）、content 内 Audio なし、単一セレクタ依存なし、1.2 秒級常時ポーリングなし | `state-machine.test.js`, `manifest.test.js`（content に Audio/AudioContext 不在）, `content.test.js`（ポーリングは活動時のみ） | 実装済 |
| 0.14 | 前面化・wake は通知クリック時のみ。`drawAttention` 不使用 | `core.test.js`（クリック）, `manifest.test.js` | 実装済 |

## §1 全体アーキテクチャ

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 1.1 | content は `matches: https://muse.ai/*`、`exclude_matches: /s` と `/s/*`。`chrome.runtime.id` が無ければ起動しない | `manifest.test.js`, `content.test.js`, `core.test.js` | 実装済 |
| 1.2 | `content.setupObservers` はメッセージログ・composer・行コンテナ・head だけを observe | `content.test.js`（観測スコープ）, コードレビュー | 実装済 |
| 1.3 | 3 段駆動: push wake（100ms デバウンス）/ content ポーリング（仮 3 秒・活動時のみ）/ alarms（仮 30 秒） | `content.test.js`, `core.test.js`（1 スキャン 1 RPC） | 仮値（P-13） |
| 1.4 | `manifest.permissions` を固定しテストで完全一致を担保 | `manifest.test.js` | 実装済 |
| 1.5 | `config.driving`・`content.ensurePolling`（活動時のみ）・`core.scan` | `content.test.js`（ポーリング停止）, `core.test.js` | 仮値（P-13） |
| 1.6 | タブ間協調: RPC は代表 1 タブのみ（`chooseLeaderTab`）。スキャン 1 回で 3 回の注入のみ | `core.test.js`（governor） | 実装済 |
| 1.7 | `storage.local` のジャーナル（sessions / seen）。再起動跨ぎ dedupe をテスト | `core.test.js`（再起動 dedupe） | 実装済 |
| 1.8 | 設定は `storage.local` の 1 キー（`settings`）。`settings.normalize` | `settings.test.js` | 仮値（U-11） |
| 1.9 | 揮発状態は `storage.session`、ジャーナルは `storage.local`。タブ再読み込みで揮発状態を捨てる | `core.test.js`（notificationMap・再読み込み掃除） | 仮値（U-11） |
| 1.10 | アイドル時は alarms スキャンのみ。1 スキャン 1 タブ RPC | `core.test.js`（governor）, `content.test.js`（ポーリング停止） | 実装済 |
| 1.11 | Blob Worker 等の追加機構なし。hidden 時の制限は docs に明記（P-0 待ち） | `docs/phase0-probes.md`（P-0） | 保留（P-0） |
| 1.12 | `config.driving.preventDiscard`（既定 false）が真のときだけ `autoDiscardable:false`。reload しない | `core.test.js`（P-12 条件付き） | 保留（P-12、実装済の分岐） |
| 1.13 | ミュートは設定 global に保持、alarm で自動解除、解除時に未通知承認を通知 | `core.test.js`（期限切れ復元・解除通知） | 実装済 |

## §2 状態機械

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 2.1 | `reduce('baseline')` と `run-start`（arming）。未 arm の完了は `not-armed` で捨てる | `state-machine.test.js` | 実装済 |
| 2.2 | AND 条件: stop 消滅＋テキスト安定（またはメディア ready 安定） | `state-machine.test.js`, `core.test.js` | 実装済 |
| 2.3 | Stop の主体を `userStopSeq` で記録（`content.onUserStopClick` → `user-stop`） | `state-machine.test.js`, `content.test.js`, `core.test.js` | 実装済 |
| 2.4 | `hasComposer === false` のとき完了判定を見送る（run 保持） | `core.test.js` | 実装済 |
| 2.5 | 静穏時間は経路ごと（`config.reply` / `config.failure`） | `core.test.js` | 仮値（P-15） |
| 2.6 | `thresholdMet` を効果に載せ、`notifier.plan` が音・バルーンのみ抑制。未読/バッジ/視覚は通す。既定は 0（通知オン、ユーザー決定） | `state-machine.test.js`, `notifier.test.js`, `core.test.js`（短い返信でも通知） | 実装済 |
| 2.7 | approval 種別は `minDurationMs` を持たない（設定構造で表現） | `settings.test.js`, `notifier.test.js` | 実装済（U-1 は既定 0 で確定） |
| 2.8 | busy 上限超過で `stalled` 失敗系。未読・バッジに加算しない | `state-machine.test.js`, `core.test.js` | 仮値（U-9） |
| 2.9 | 失敗理由コードを 1 か所（`classifyFailure` → `failure` イベント）で決定 | `dom-utils.test.js`, `core.test.js` | 実装済 |
| 2.10 | `FAILURE_CODE` 6 種。検出不能は別体系（`HEALTH_CODE`） | `state-machine.test.js`, `dom-utils.test.js` | 実装済 |
| 2.11 | 照合面はエラーノーティス・status 葉・pill のみ。チャットバブルは対象外 | `dom-utils.test.js`（バブル内の語で発火しない） | 実装済 |
| 2.12 | `config.failure` の持続時間で確定（quota 1200 / delivery 1500 / type 1800 / refusal 1200 ms） | `core.test.js`（持続確定） | 仮値（P-14） |
| 2.13 | 失敗候補が消えたら `failure-cleared`（自己回復） | `core.test.js` | 実装済 |
| 2.14 | session_id が既知の会話と一致すればそのチャットへ帰属。欠落・未知は `__approvals__` に隔離して誤帰属させない（`approvalConversation` で解消先を追跡） | `core.test.js`（session_id 帰属 / pseudo セッション）, `main-world.test.js`（session_id 正規化） | 実装済 |
| 2.15 | catch-up / replay を完了として扱わない（DOM は arming 必須、RPC は pending 差分のみ） | `state-machine.test.js`, `core.test.js` | 実装済（設計担保） |
| 2.16 | 種別ごとの dedupe キー（approval=id / reply=会話+メッセージ / background=task / failure=会話+コード+対象） | `state-machine.test.js`, `main-world.test.js`（id で畳む） | 実装済 |
| 2.17 | 同一イベント 1 回。ジャーナル永続化 | `core.test.js`（再起動跨ぎ） | 実装済 |
| 2.18 | 帰属タブ＋種別単位の集約（仮 3 秒）。文面に件数 | `core.test.js`（集約） | 仮値（U-5） |
| 2.19 | approval は集約対象外（`aggregateKinds`） | `core.test.js`（承認即時） | 実装済 |
| 2.20 | `displayState`: 承認待ち > 完了（未読、run 無し） > 稼働中 > 停止中 | `state-machine.test.js` | 実装済（最終形は U-22） |
| 2.21 | `view` で未読解消。フォアグラウンドの完了は未読にしない | `state-machine.test.js`, `core.test.js` | 実装済 |
| 2.22 | 未読保持・再未読化・失敗/Stop 時に保持を壊さない | `state-machine.test.js` | 実装済（最終形は U-22） |
| 2.23 | failure は疑似種別として設定を持つ（音・音量・前面可否・priority のみ） | `settings.test.js`, `notifier.test.js` | 実装済 |
| 2.24 | dedupe 記録を抑制判定より先に実施。ミュート中の未通知承認は解除時に通知 | `core.test.js`（ミュート解除通知）, 実装順序 | 実装済 |

## §3 検出経路

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 3.1 | `provider-rpc.js`（MAIN world 自己完結）：アンカー一意性、fiber から Provider、接続条件、targetKey 再確認、push 購読、`egress.approvals` 再照会 | `main-world.test.js`（init/購読/targetKey/承認正規化） | 実装済（応答形は P-4） |
| 3.2 | bridge 経路（React Query キャッシュ）を実装。実測（P-5）で Provider 不可・bridge 可だったため、**Provider 不可時は bridge を承認の主経路**に昇格（`route: bridge`） | `main-world.test.js`, `core.test.js`（bridge フォールバック） | 実装済（P-5 実測） |
| 3.3 | DOM フォールバックは `rpcState` が使えない間だけ。復帰時に DOM pending を捨てて baseline を張り替える | `core.test.js`（DOM fallback）, `core.clearDomPendingApprovals` | 実装済 |
| 3.4 | 拒否系ボタン併存 or 承認手がかり語を必須（ボタン文言を手がかりから除外） | `dom-utils.test.js` | 実装済 |
| 3.5 | `payload.type` は文面のみに反映（音は approval 共通） | `notifier.test.js`（compose type） | 仮値（U-25 / P-4） |
| 3.6 | 有効な stop 件数（disabled / aria-hidden / inert / hidden を除外）。aria-busy は補助 | `dom-utils.test.js`, `core.test.js`（REQ-2.4 テスト） | 実装済（P-6） |
| 3.7 | stop 消滅＋テキスト安定（開始済み 1200ms / 未開始 2500ms は config）。textContent 使用 | `core.test.js`, `content.test.js` | 仮値（P-15） |
| 3.8 | `[role="log"][aria-label="Chat messages"]` を第一候補にスコープ。実ページで 0 件のため `[role="log"]`→`[data-message-item]` の共通祖先へフォールバック（P-9 実測） | `dom-utils.test.js`, `content.test.js`, `main-world.test.js` | 実装済（createdAt は P-7） |
| 3.9 | `delta.message_done` 等は未購読（正式解は DOM 方式） | `config.rpc.messageDoneEvents` に候補のみ | 保留（P-2） |
| 3.10 | 開始観測は「そのチャットで生成が始まったこと」。自分の送信に限定しない（prevUser 条件なし） | `content.test.js`, `core.test.js` | 実装済（P-16） |
| 3.11 | 背景作業: RPC tasks（候補名を順試行）＋ pill の DOM 観測。承認枯渇 20 秒は補助定数として保持 | `main-world.test.js`（tasks）, `core.test.js`（pill） | 保留（P-1 / P-3、pill 経路は実装済） |
| 3.12 | 全セッション分が取れない場合: `__approvals__` / `__tasks__` に隔離し、popup に「対象外」として明示（サイドバー行には紐付けない） | `core.test.js`（popup unattributed） | 実装済（P-3 で拡張） |
| 3.13 | メディア完了は通常返信の完了判定の一部 | `content.test.js`, `core.test.js` | 実装済（U-7） |
| 3.14 | arming 時の src 集合 baseline＋新規メディア ready 条件＋安定時間（仮 1500ms） | `content.test.js`, `dom-utils.test.js` | 仮値（P-11） |
| 3.15 | 件数の一致を完了条件にしない（複数候補は要確認へ） | `content.test.js` | 実装済 |
| 3.16 | anchor（最後の user）以降・次の user 以前の assistant メディアのみ。user 不在時は anchor 適用外 | `dom-utils.test.js`, `content.test.js` | 実装済 |
| 3.17 | 曖昧条件（複数 anchor / 複数候補 / 次の user メッセージ / anchor の同一性崩れ）で要確認。popup に提示 | `dom-utils.test.js`, `content.test.js`（next-user-message）, `core.test.js` | 実装済（U-8 は内部状態） |
| 3.18 | メディア種別ごとの猶予・バイト列ハッシュ台帳は未実装 | — | 保留（U-7） |
| 3.19 | health をタブ単位＋集約。バッジ「!」・popup に表示 | `core.test.js`（tab-gone / dead-shell） | 実装済（U-23 の値は仮） |
| 3.20 | 4 コード（selector-missing / dead-shell / tab-gone / provider-unavailable）を区別 | `core.test.js`, `dom-utils.test.js` | 実装済 |
| 3.21 | 検出不能を可視化（バッジ・popup・ツールチップ） | `core.test.js` | 実装済 |
| 3.22 | セレクタは `src/shared/selectors.js` に集約。ロジックは名前参照のみ | `dom-utils.test.js`, `manifest.test.js`（読み込み順） | 実装済 |
| 3.23 | 出発点は調査 §4.4 の実測セレクタ＋実測に基づく候補配列。Phase 0 で確定する手順を docs 化 | `docs/phase0-probes.md`, `test/fixtures/muse-dom.js`, `selectors.js` | 一部確定（P-9: アンカーのフォールバック） |

## §4 サイドバー状態表示

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 4.1 | 行 = `[data-testid="hatch-thread-row"][data-slot="context-menu-trigger"]`、名前は子の `[title]` | `dom-utils.test.js` | 実装済 |
| 4.2 | パス↔行名の対応を学習（1 秒継続＋ペイン識別子の不一致なし）。ローカル保存 | `content.test.js`, `dom-utils.test.js` | 実装済（P-8） |
| 4.3 | `::after` で描画し、`textContent` を変更しない | `content.test.js`（textContent 不変） | 実装済 |
| 4.4 | 形（● ◆ ✓）と色の併用。停止中は無表示 | `content.test.js`（style 内容） | 実装済 |
| 4.5 | 同名の非アクティブ行は抑止（`data-muse-ext-ambiguous`） | `content.test.js` | 実装済（P-8） |
| 4.6 | 遷移イベント駆動＋低頻度 reconcile。行再マウント時に再適用 | `core.test.js`（状態配信）, `content.test.js` | 実装済（U-21） |
| 4.7 | 状態不明の行は無表示 | `content.test.js`（idle 無表示） | 実装済 |
| 4.8 | 停止中は無表示（検出不能はバッジ/popup で担保） | `content.test.js` | 仮値（U-24） |

## §5 通知

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 5.1 | 種別ごとの定型文（i18n キー）。本文を含めない | `notifier.test.js` | 実装済 |
| 5.2 | セッション名を含める（行名学習から解決）。アシスタント名は使わない | `notifier.test.js`, `core.test.js` | 仮値（U-16） |
| 5.3 | 失敗系は別文面（理由コードから引く） | `notifier.test.js` | 実装済 |
| 5.4 | ID に tabId＋種別＋イベント ID。集約は代表 ID。failure は疑似種別。DOM は複合キー | `notifier.test.js`, `core.test.js` | 実装済 |
| 5.5 | クリックで `windows.update({focused})`→`tabs.update({active})`→通知消去。reload しない | `core.test.js` | 実装済 |
| 5.6 | SPA 遷移はしない（前面化のみ） | `core.test.js` | 仮値（U-13） |
| 5.7 | タブ消滅時は最近の muse.ai タブへ。解決できなければ消すだけ。遷移先は origin 検証 | `core.test.js`（クリック）, 実装 | 実装済（U-14 の深さは仮） |
| 5.8 | 音と通知を `Promise.allSettled` で並行発火 | `core.test.js`, 実装 | 実装済 |
| 5.9 | 承認通知のみ残し、完了系は自動消去（alarm） | `core.test.js`（clear alarm） | 実装済（U-4） |
| 5.10 | 承認の解消（pending 差分・カード消失）で対応通知を clear | `core.test.js`（解消時クリア） | 実装済 |
| 5.11 | `requireInteraction` は使わない。期限切れは pending 消失として扱う。escalation なし | `core.test.js`, `notifier.test.js` | 仮値（U-15） |
| 5.12 | 完了系は 5 秒で自動消去（SW 生存中は setTimeout、停止に備え alarm 併用）。dismissOnReturn は未実装 | `core.test.js` | 仮値（U-4） |
| 5.13 | priority / icon を種別キー化 | `notifier.test.js`, `core.test.js` | 仮値（U-12） |
| 5.14 | 音・バルーンを独立設定、初期値は両方出す | `notifier.test.js`, `settings.test.js` | 実装済 |
| 5.15 | SW で tab.active＋window.focused＋minimized＋content の visible/hasFocus を二重化。判定不能は「見ている」 | `core.test.js`（前面抑制） | 実装済 |
| 5.16 | 種別ごとの前面可否設定で免除を表現（独立項目なし） | `notifier.test.js` | 実装済 |
| 5.17 | ミュートは音とバルーンのみ。サイドバー・バッジ・視覚は止めない | `notifier.test.js`, `core.test.js` | 実装済 |

## §6 音

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 6.1 | offscreen に統一。`getContexts`＋生成 Promise 共有。再生開始確認を返す | `audio.test.js`, `offscreen.test.js` | 実装済 |
| 6.2 | SW 側で Promise チェーン直列化 | `audio.test.js`（同時再生で max 1） | 実装済 |
| 6.3 | 音量は種別ごと | `settings.test.js`, `core.test.js` | 実装済 |
| 6.4 | WebAudio 実行時合成（同梱ファイルゼロ・他者音源なし） | `offscreen.test.js`, `manifest.test.js`（sounds 不在） | 仮値（U-10） |
| 6.5 | 4 種別で聞き分けられる初期音 | `settings.test.js`, `offscreen.test.js` | 実装済 |
| 6.6 | 種別ごとに 1 ファイル割当（新規で置換）。mp3/wav/ogg | `popup.js`, `offscreen.test.js`, `audio.test.js` | 仮値（U-10） |
| 6.7 | 1 ファイル 5MB 上限 | `popup.js`（検証）, `config.audio` | 実装済 |
| 6.8 | IndexedDB に Blob、storage にはメタデータ。base64 方式なし。`unlimitedStorage` なし | `audio-store.js`, `manifest.test.js` | 実装済 |
| 6.9 | `createObjectURL(blob)`→`Audio`（プリセットは WebAudio） | `offscreen.test.js` | 実装済 |
| 6.10 | popup から種別ごとのテスト再生 | `popup.js`, `core.test.js`（runTest） | 実装済 |
| 6.11 | 全体ミュート＋タイマー付き一時ミュート | `core.test.js`, `settings.test.js` | 実装済（U-18 の時間は仮） |
| 6.12 | `chrome.commands` で 15 分ミュートをトグル | `core.test.js`, `manifest.test.js` | 仮値（U-18） |

## §7 視覚通知

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 7.1 | バッジ併用（完了は件数・異常は「!」＋色） | `notifier.test.js`, `core.test.js` | 実装済 |
| 7.2 | 異常「!」＞件数 | `notifier.test.js` | 実装済 |
| 7.3 | 件数は完了（未読）数。承認合算は設定で切替（既定 OFF）。タブ別 pending はタブ削除・再読み込みで掃除 | `notifier.test.js`, `core.test.js`（再読み込み掃除） | 仮値（U-19） |
| 7.4 | `action.setTitle` で件数・状態を文で出す | `core.test.js` | 実装済 |
| 7.5 | ミュート中マーカーは未実装 | `config.badge.muteMarker=false` | 保留（U-19） |
| 7.6 | favicon（SVG data URI）を帰属タブに適用。初期値 ON | `content.test.js`, `core.test.js` | 実装済（P-10） |
| 7.7 | 元 href を保存して復元。title は TextNode 操作（代入禁止） | `content.test.js` | 実装済 |
| 7.8 | 可視化・フォーカスでクリア | `content.test.js`（復元）, `core.test.js` | 実装済 |
| 7.9 | 3 状態ライフサイクルは未実装 | `config.visual.runningLifecycle=false` | 保留（U-19） |
| 7.10 | `action.setIcon` は実装しない | — | 対象外（v1） |
| 7.11 | 種別の視覚可否で合成。failure は対象外 | `notifier.test.js`（failure visual=false）, `core.test.js` | 実装済 |

## §8 設定・popup・自己診断

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 8.1 | `{global, types{reply,approval,background,failure}}`。failure は限定フィールド | `settings.test.js`（構造・冪等） | 実装済 |
| 8.2 | `normalize`（型チェック・既定値・旧キー移行） | `settings.test.js` | 実装済 |
| 8.3 | export/import は持たない | `config.settings.exportImport=false` | 仮値（U-20） |
| 8.4 | popup の種別タブ＋失敗系設定 | `popup.html/js` | 実装済 |
| 8.5 | 音＋通知テスト。dedupe・前面・ミュートをバイパス。ミュート中の旨と OS 許可案内 | `core.test.js`（runTest）, `popup.js` | 実装済 |
| 8.6 | ミュート操作（全体／一時／残り時間／解除） | `popup.js`, `core.test.js` | 実装済 |
| 8.7 | 初回オンボーディング（音選択→テスト→聞こえたか） | `popup.js`, `core.test.js`（onboarding-complete） | 実装済 |
| 8.8 | health・経路・再生試行・確定不能を popup に表示 | `core.test.js`（popup state）, `popup.js` | 実装済 |
| 8.9 | 診断のワンクリックコピー、送信先なし | `popup.js`, `manifest.test.js`（fetch 不在） | 実装済 |
| 8.10 | マスキング規則（文字列は長さ、UUID 伏せ、数値/真偽/日時/既知コードは残す） | `notifier.test.js`, `core.test.js`（診断に実値なし） | 実装済（U-20 の例外は仮） |
| 8.11 | 抑制理由を直近分 popup に表示 | `core.test.js`（suppressLog）, `popup.js` | 実装済 |
| 8.12 | 追加セレクタの escape hatch は未実装 | — | 保留（U-20） |
| 8.13 | 孤児化しても reload しない。content の再注入で自己回復（失敗時は popup で再読み込みを案内） | `core.js`（`reinjectContentScript`）, `core.test.js`, `docs/chrome-smoke.md`（実 Chrome で確認） | 実装済 |

## §10 テスト方針

| REQ | 実装 | 検証 | 状態 |
|---|---|---|---|
| 10.1 | fake-chrome／fake-dom（`test/harness.js`）。状態機械・dedupe・集約・前面判定を対象 | `test/*.test.js`（208 テスト）, `npm run test:coverage` | 実装済 |
| 10.2 | manifest 権限の完全一致 | `manifest.test.js` | 実装済 |
| 10.3 | DOM フィクスチャでセレクタを検証（ロジックと分離） | `test/fixtures/muse-dom.js`, `dom-utils.test.js` | 実装済 |
| 10.4 | MAIN world 関数の自己完結（クロージャ・import・require なし）を静的＋隔離実行で検証 | `main-world.test.js` | 実装済 |
| 10.5 | 実 muse.ai の手動検証項目表（Phase 0 対応付き） | `docs/manual-tests.md` | 実装済（文書） |
