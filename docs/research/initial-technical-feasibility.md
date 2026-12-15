# Aegis 初期技術成立性調査

## 結果と停止点

- `overall_result`: 部分成立。Runtime Bootstrapと限定保護Acceptanceは成立。既定OpenAI Responses APIとMock Providerのroute不一致、およびPlugin path形式の誤りを修正した。WebSocket、Retry/Fallbackの識別、未対象経路を含む全面Acceptanceは未実施。
- `checkpoint`: `HUMAN_OWNER_MVP_IMPLEMENTATION_DECISION`
- `stop_here`: はい。本番導入・MVP全体実装・公開・統合・Push・PR・Merge・Releaseは開始しない。
- `repository`: `yohi/aegis`
- `branch`: `master`
- `HEAD at start`: `933e215f68a7d91d63aeb5af08b00847265098c8`
- `working tree at start`: clean
- `upstream`: OpenCode `v2.5.1`, commit [`d98c6c183c72d0f9aa66108721b2a27c04936df2`](https://github.com/anomalyco/opencode/commit/d98c6c183c72d0f9aa66108721b2a27c04936df2), detached checkout in `/tmp/opencode-v2.5.1`

## 調査方法とRuntime Evidence

Issue #1 と固定 upstream commit のソースを確認した。OpenCode の現行オンライン文書は v2.5.1 固定ではないため、契約の根拠は当該 commit 内の実装・型定義に置く。

実Runtime隔離では `docker run --network none --read-only --cap-drop ALL --security-opt no-new-privileges ...` を使用した。ネットワーク名前空間の直接作成 (`unshare -n`) はホスト権限で拒否された。既存の固定upstream checkoutをread-onlyでmountし、HostのHOME/XDG、Docker Socket、実Credentialを渡さず、隔離内loopback Mock Providerで検証した。

このPoCは検出関数、Fixture、Native Plugin Hook実装、loopback専用Mock Provider、隔離Runtime Harnessを用意する。`bun test poc/*.test.ts` はPlugin callbackを直接起動するが、OpenCode Hook dispatcherを通さない。以下のRuntime AcceptanceのみがOpenCode dispatcherを通した証拠である。

### v2.5.1 Runtime試行結果

2026-12-15のProvider errorは `provider.invalid-request` / HTTP 404だった。隔離内のpath-only観測で要求先が `/v1/responses` と判明。OpenCode v2.5.1のbundled OpenAI providerはResponses APIを優先し、既存Mockは `/v1/chat/completions` しか扱わなかった。従ってProvider未登録ではなくMock protocol mismatchが原因。前Harnessのrequest countはChat Completionsだけを数えており、0という報告も誤計測だった。

Native Pluginは設定scannerがabsolute file pathを除外し、directoryを要求する実装だった。`poc/plugin.ts` を直接指定していたため未ロード。`poc/native-plugin/server.ts` のdirectory entrypointを追加して解消した。

| ID | 検証結果 |
|---|---|
| B-01 | PASS — 固定ソースとpath-only runtime evidenceでResponses route mismatchを特定。Plugin pathのdirectory要件もソースで確認。 |
| B-02 | PASS — Plugin無効時、Mockは5 requestを `/v1/responses` で受信し、Tool resultを観測。CLI exit 0。 |
| B-03 | PASS — Native Plugin loaded、Hook invocation 5。 |
| B-04 | PASS — 同一synthetic Fixtureで無効時Provider Canaryあり、有効時Canaryなし。正常markerは両方維持。 |
| B-05 | PASS — 上限超過入力でloaded PluginのHTTP Hookがblockedを記録し、Provider側にCanaryなし。安全な別requestが2件あったため、request総数ゼロをBlock条件とはしていない。 |

Plugin無効の同一FixtureではSession DBとCLI出力にCanaryを確認。有効ケースではSession DB、CLI出力、Provider requestにCanaryなし。上限超過ケースではSession DBにCanaryが残存し、HTTP egress遮断がSession persistenceを保護しないことを再確認した。これらは隔離case内だけで走らせ、値は出力していない。Retry/Fallbackを個別の再送と区別する証拠は未収集。

検証コマンド:

```sh
bun test poc/*.test.ts
bun poc/verify-fixtures.ts
bun build poc/plugin.ts poc/mock-provider.ts poc/runtime-harness.ts --target=bun --outdir /tmp/aegis-runtime-build
git diff --check
```

Runtime限定Acceptanceは個別の隔離コマンドで確認した。全面Acceptanceは未実施。MVP対象はTool result redactionとHTTP egress blockに限り、Session persistence、TUI、Retry/Fallbackおよび他transportは追加設計・検証が必要。Runtime停止点は `HUMAN_OWNER_MVP_IMPLEMENTATION_DECISION` とする。

## 固定ソースで確認した順序・契約

| 境界 | 固定ソースの確認事項 | Runtime結果 |
|---|---|---|
| Tool成功結果 | `packages/core/src/tool.ts:280-303` は `execute.after` の後でcontent正規化を行い、その戻り値を返す。Hookは `output` / `content` / `metadata` を置換できる。 | 未検証 |
| Tool Error | 同 `:261-276` はエラーも `execute.after` に渡し、Hook後の error を正規化する。 | 未検証 |
| Hook実行順 | `packages/core/src/plugin/hooks.ts:94-107` は登録順にcallbackを await し、失敗を握りつぶさない。 | 未検証 |
| HTTP egress | `packages/core/src/session/model-request.ts:550-580` は送信前に `http.request` を実行する。Hookが `response` を設定すれば、`handler(sent)` を呼ばず応答処理へ進む。Requestを置換した場合は置換bodyを送る。 | 未検証 |
| WebSocket egress | 同 `:583-605` はhandshake/send/receiveにHookを配線し、Hook後の `frame` をtransportへ渡す。型契約は `packages/plugin/src/promise/session.ts:125-147`。 | 未検証 |
| auxiliary生成 | 同 `:639-648` はprimary / compaction / generate / titleでHookを呼び分ける。 | 未検証 |
| Session DB / TUI | Tool後Hookより前に出力がどこへ永続化・表示されるかをRuntimeで確認していない。 | 未検証 |
| Background Shell | 出力ファイルはTool結果とは独立した保存境界になりうる。事前調査の通り、実際のファイル書込後にHookで結果だけをマスクしても原ファイルは変更されない。 | 未検証・対象外 |
| Plugin未ロード / Hook異常 | Hookの存在・失敗伝播のみ確認。Plugin未ロード時は登録自体がなく、Hookを必須ゲートにする構成でなければfail-closedを保証できない。 | 未検証 |

`execute.after` の例外は保護成立の証拠ではない。登録・ロードの欠落、Hookより前の永続化/表示、Hookが見ない添付・metadata・ファイル、別transportなどを別々に閉じる必要がある。

## PoCと再現

- `poc/guard.ts`: JSON / JSONL / 表形式 / plain textに対する構造キー・credential文字列・合成canary検査。上限超過と不正JSONはblocked。
- `poc/plugin.ts`: OpenCode Promise Native Plugin の `tool.execute.after`, `session.http.request`, `experimental.ws.send` を登録する最小実装。ログに検出値を出さない。
- `poc/mock-provider.ts`: `127.0.0.1` のみbindし、payload本体を記録せずpath・受信数・canary match・正常markerの有無を返す。OpenAI ResponsesとChat Completionsのstreamingを扱う。
- `poc/native-plugin/server.ts`: v2.5.1が要求するdirectory plugin entrypoint。既存 `poc/plugin.ts` をre-exportする。
- `poc/runtime-harness.ts`: 固定upstream CLIの比較Harness。Block判定にはPlugin loadとHTTP Hookのblock evidenceを要求し、safe requestの存在だけで失敗扱いしない。
- `poc/fixtures/`: JSON, JSONL, SQL結果表, CSV, Shell出力, MCP風JSON。すべて架空値。
- `poc/guard.test.ts`, `poc/plugin.test.ts`, `poc/mock-provider.test.ts`, `poc/runtime-config.test.ts`: 検査器、Hook callback、Mock Provider応答、Runtime config形状の単体テスト。OpenCode Hook dispatcherのRuntime確認ではない。
- `poc/verify-fixtures.ts`: 値を出力せず、状態・検出件数・canary不在のみ表示する自動検査。
- `poc/benchmark.ts`: 同期検査器のローカル throughput 測定。

検査器 / Plugin単体実行:

```sh
bun test poc/*.test.ts
bun poc/verify-fixtures.ts
bun poc/benchmark.ts
```

Plugin callbackのテストは実OpenCode Hook dispatcherを通らない。限定Runtime Acceptanceは成立した。TUIとRetry/Fallbackを個別識別するRuntime確認は未実施。

## Boundary Evidence Matrix

| 経路 | 状態 | Evidence / 制約 |
|---|---|---|
| 合成JSON / JSONL / CSV / SQL表 / Shell text / MCP JSON検出 | `実証済み（検査器・Plugin callback）` | 自動テストで値不在を確認。OpenCode経由ではない。 |
| Tool成功 / Tool Errorの変換 | `ソース確認済み・Runtime未検証` | `tool.execute.after` の型・dispatch順を確認。 |
| HTTP Provider payload | `限定Runtime実証` | Responses APIでTool result受信とRedactionを確認。上限超過bodyはHookで遮断。WebSocketは未観測。 |
| WebSocket frame | `ソース確認済み・Runtime未検証` | Hook契約とtransport配線を確認。実frameは未観測。 |
| Session DB / TUI / streaming途中表示 | `一部実証 / 残余リスク` | 対照時にSession DB Canaryあり、有効時はなし。上限超過caseではDB残存あり。TUI表示とstreaming途中表示の包括計測は未実施。 |
| Shellの副作用・Background Shell出力ファイル | `未検証 / このHookだけでは非対応` | Tool結果の書換えではファイル内容を戻せない。 |
| MCP / Subagentの全戻り経路 | `未検証` | 個別のTool Resultを通る場合のソース範囲はあるが、全経路を列挙していない。 |
| Title / Compaction / 補助generate | `ソース確認済み・Runtime未検証` | `kind` を区別する経路は存在。実際の送信有無・payloadは未観測。 |
| 検査失敗・解析不能・上限超過 | `限定Runtime実証` | 上限超過時HTTP HookのblockとProvider側Canary不在を確認。 |
| タイムアウト | `未検証` | PoCの検査器にasync timeoutがなく、実行時deadlineを実証していない。 |
| Plugin未ロード・プロセス異常終了 | `Plugin load実証 / 異常系未検証` | directory entrypointでloadとHook invocationを確認。未ロード時のfail-closed外側ゲートはない。 |
| Audit / plugin logへの値残存 | `未検証` | 検証器自身は値を出さないが、OpenCode全ログを走らせていない。 |

## 検出器・Gitleaks候補

PoCの検査器は小さく同期的で、fixtureベースの測定は `bun poc/benchmark.ts` で再現できる。ただし1つの小入力を反復する合成ベンチであり、実ワークロード性能、巨大payload、遅延上限を示さない。

[Gitleaks](https://github.com/gitleaks/gitleaks) はMIT LicenseのGo製secret scanner。公開READMEは `stdin` からの検査と `--redact` を提供している。一方、主用途はGit履歴・ファイル・ディレクトリ走査で、Node/TypeScriptプロセスへ直接組み込める安定した低コストAPIは本調査で確認していない。各HookからCLIをspawnするとプロセス起動・stdin/JSON変換・設定管理が毎回の遅延要因になる。Gitleaks CLIとの同一fixture性能比較は未実施。採用するなら隔離した常駐worker化かGoライブラリ境界の評価を別途行う。構造フィールドのallowlist / denylistはGitleaksだけでは代替できない。

## MVP 推奨と残余リスク

**推奨MVP:** Provider egress直前のHTTP bodyとWebSocket frameを最終ゲートにし、Tool成功/失敗結果のHookを二次防御として加える。Hook登録・検査設定・payload上限・期限が有効でなければProvider呼出しを開始しないfail-closed制御をPlugin外側にも設ける。まずTool結果とHTTP Mock Providerで永続化・表示・送信順を計測し、確認できた境界だけを対応範囲として公開する。

**検出方針:** DB/ログ等、構造が分かる入力は秘密フィールドと個人情報フィールドのdenylistに加えて明示的allowlistを優先する。credential pattern scannerは補助に限定。未知形式・サイズ超過・parse失敗・deadline超過は遮断または明示的な安全代替値にする。正常データ維持と誤検知率は別テストが必要。

**残余リスク:** Provider到達前のSession DB/TUI/streaming、画像・添付・非テキストpart、Tool入力・Shell stdoutファイル・Background Shell・外部プロセス、Plugin無効化/クラッシュ、未対応transport、難読化/分割/未知credential形式、allowlistの設定誤り。DB側の最小権限、出力元での秘匿、監査ログからの秘密除外も必要。Hook単体は強制参照モニタではなく、Host実装に依存する。

## Human Owner Decisions

1. PoCのRuntime境界（Tool result → Session persistence → TUI/streaming → HTTP Mock Provider）を追加検証するか。
2. MVPでdenylist中心、allowlist中心、またはソース別併用のどの初期ポリシーを選ぶか。
3. Gitleaksを採用候補としてCLI worker / Go境界の性能評価へ進めるか、同期の軽量なnative検査器に限定するか。
4. Background Shellファイル等、Tool/Provider Hook外の境界をMVP対象とするか、OS-level sandbox・出力先制御を別施策とするか。
