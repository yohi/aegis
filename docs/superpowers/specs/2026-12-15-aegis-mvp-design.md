# Aegis MVP 設計書

## 目的・なぜ作るか

Aegis は OpenCode V2.5.1 Native Plugin として動作し、AI Agent が Tool Result や HTTP egress から機密情報を LLM Provider へ流出させるリスクを決定論的に低減する。MVP では保護対象を Tool Result と HTTP Provider 送信経路に絞り、ソース別 Hybrid Policy で誤検知と漏れのバランスを取る。

## 承認済み要件から変更しない範囲

- OpenCode V2 Native Plugin（V1 互換 Layer なし）
- Tool Result Protection: `tool.execute.after` で output / content / metadata / error を検査
- Structured Data Protection: JSON / JSONL / CSV / SQL result table / plain text / shell output / MCP structured result
- Secret Detection: field name / field path / column name / credential pattern / custom rules
- SOURCE_SPECIFIC_HYBRID Policy: Database allowlist 優先、JSON/JSONL field・path policy、CSV/SQL column policy、Shell pattern detection、MCP structured policy
- HTTP Egress Protection: `session.http.request` で body 検査・redaction・block
- Fail-Closed: 解析失敗・サイズ超過・深度超過・内部エラー時は BLOCK
- 判定用 LLM 不使用、外部常駐サービス不使用、Gitleaks/Presidio 不使用
- 追加 PoC / 独立レビュー不要

## 採用アプローチ

### 推奨: 「PoC を製品コードに再構成した軽量同期プラグイン」

既存 PoC の検査ロジック・Mock Provider・Runtime Harness を流用しつつ、型付き設定・明確なポリシーエンジン・ソース別ルール・Audit・Fail-Closed を持つ製品コードに再構成する。

- 他に検討した案
  1. **ゼロから新規実装**: 時間がかかり、PoC で実証済みの安全なパターンを捨てる。
  2. **外部 Scanner（Gitleaks）を常駐 worker 化**: 承認済みで延期されている。
  3. **すべての保存経路を Hook で完全保護**: 現在の OpenCode Hook 契約では不可能。

推奨案を選ぶ理由: 承認済み要件の範囲で最小コストかつ、PoC の実証結果を製品の回帰検証に再利用できる。

## 構成

```
.
├── server.ts                # Native Plugin エントリポイント（OpenCode 用）
├── src/
│   ├── server.ts            # Plugin セットアップ・Hook 登録
│   ├── hooks/
│   │   ├── tool.ts          # tool.execute.after ガード
│   │   └── http.ts          # session.http.request ガード
│   ├── scanners/
│   │   ├── index.ts         # 検査器統合（field / path / column / credential / custom）
│   │   ├── patterns.ts      # 各種 secret 正規表現定義
│   │   └── limits.ts        # サイズ・深度・時間制限
│   ├── parsers/
│   │   ├── json.ts          # JSON / JSONL ウォーカー
│   │   ├── table.ts         # CSV / SQL result table カラム検査
│   │   ├── text.ts          # plain text / shell output パターン検査
│   │   └── format.ts        # 入力形式の推定
│   ├── policies/
│   │   ├── engine.ts        # ALLOW / REDACT / BLOCK 判定
│   │   └── source.ts        # ソース別 Hybrid Policy
│   ├── config/
│   │   ├── schema.ts        # 型付き設定・デフォルト値
│   │   └── validate.ts      # 設定検証
│   ├── audit/
│   │   └── audit.ts         # 機密値を含まない Audit ログ
│   └── types.ts             # 内部型
├── tests/
│   ├── unit/                # scanners / parsers / policy / config
│   └── integration.test.ts  # Plugin setup 統合テスト
├── poc/                     # 既存 PoC（変更せず Runtime 回帰検証にも使用）
├── README.md
└── package.json
```

## 重要な設計判断

- **依存ライブラリ**: 新規 npm 依存を追加しない。OpenCode ホストが提供する `@opencode/plugin` 型のみ参照し、実行時は `ctx.tool.hook` / `ctx.session.hook` を使用する。
- **同期検査**: すべての検査は同期で行い、悪意のある入力による無限リソース消費を防ぐ。サイズ上限（デフォルト 256 KiB）、再帰深度上限（デフォルト 64）、非 JSON 行数上限を設ける。
- **Redaction Marker**: 固定文字列 `[AEGIS_REDACTED]`。機密値を含まず、復元不可。
- **Tool Result 置換**: BLOCK 時は Tool 契約を壊さない安全な代替値に置換する（例: `{ content: [{ type: "text", text: "[AEGIS BLOCKED]" }] }`）。
- **HTTP Block**: 固定された OpenAI 互換エラーレスポンスを返し、Provider への送信を短絡する。Authorization Header は無条件にマスキングしない。
- **Audit**: `AEGIS_AUDIT_PATH` 環境変数があれば JSONL へ記録。記録項目は timestamp / boundary / rule id / category / count / decision / failure / source id のみ。
- **設定**: `AEGIS_CONFIG_PATH` または OpenCode Plugin options で渡される JSON から読み込む。不正な設定が検出された場合は Fail-Closed（ブロック）。
- **Source 判定**: Tool 名、所有者設定、または明示的な `source` ヒントを使用。Tool 名や説明文だけからソースを断定しない。ソース不明時は最も制限の厳しいポリシー（pattern detection + 構造ルール、解析不能なら BLOCK）を適用。

## 未保証境界（README に明記）

- WebSocket frame 送受信
- Background Shell 出力ファイル
- Tool 実行前の Session DB / TUI 永続化
- Retry / Fallback 個別識別
- Provider への画像・添付ファイル
- Plugin 未ロード時・OpenCode 本体改造時
- 未知の難読化/分割/新種 credential

## 次の工程

1. `superpowers:writing-plans` で実装計画を作成
2. `superpowers:test-driven-development` でテスト先行実装
3. 製品コード実装・単体テスト
4. 既存 PoC Runtime Harness を製品 Plugin 向けに改修して回帰検証
5. README / 既知の制約整備
6. `superpowers:verification-before-completion` で検証完了報告
