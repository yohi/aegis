# Changelog

## [0.4.1](https://github.com/yohi/aegis/compare/v0.4.0...v0.4.1) (2026-12-19)


### Bug Fixes

* Tool BLOCK診断にパーサー情報を追加 ([48ff6ef](https://github.com/yohi/aegis/commit/48ff6ef4434fb3e092d156bea6fc70c109afeea3))
* **tool:** 監査用Parser診断を維持 ([bad1973](https://github.com/yohi/aegis/commit/bad19731d6fa5793bede0adb4dbf85a7f1de1298))
* **tool:** 診断理由とParser情報を一致 ([cf508f4](https://github.com/yohi/aegis/commit/cf508f46a1fc6f49c005170ffc62ec8a6709aa4a))
* パーサーブロック診断を表示 ([5634135](https://github.com/yohi/aegis/commit/5634135260091f2308d653ba7804e8441026f441))

## [0.4.0](https://github.com/yohi/aegis/compare/v0.3.0...v0.4.0) (2026-12-19)


### Features

* record safe diagnostics for nested JSON failures ([b50b7ff](https://github.com/yohi/aegis/commit/b50b7ff6d7f775cd7fa3d268d79d7ba52821b4ae))
* ネストJSON検査の安全な診断情報を記録 ([b946f35](https://github.com/yohi/aegis/commit/b946f35c7d63904bc155fe4b97fd9d8f31dd8804))


### Bug Fixes

* **parsers:** フェンス境界の診断欠落を修正 ([55adce0](https://github.com/yohi/aegis/commit/55adce08933d287aa9b9eb0eb306e14c7f80d343))
* 複数サーフェスのパーサ診断を監査 ([dc996c5](https://github.com/yohi/aegis/commit/dc996c5df04b45549b0d87dfb5da6657e0eb9f48))

## [0.3.0](https://github.com/yohi/aegis/compare/v0.2.0...v0.3.0) (2026-12-18)


### Features

* add guard diagnostics and bounded history ([f4b65dc](https://github.com/yohi/aegis/commit/f4b65dca683b93966647b5a939b038b3b2071221))
* ガード診断と履歴集計を追加 ([2e9c647](https://github.com/yohi/aegis/commit/2e9c647bfe22911912cfdbcedb174532d4fceef1))


### Bug Fixes

* Guard診断の最終状態と記録を整合 ([f149562](https://github.com/yohi/aegis/commit/f149562e0b89674ff021bf39833295fe9ce4490a))
* ガードイベントの検証と遮断監査を強化 ([879e221](https://github.com/yohi/aegis/commit/879e2216bdff623ed4c36b8320064300a5e86728))
* 診断プロパティの読み取りを保護し残余フィールドの復旧を失敗扱いに ([cda2234](https://github.com/yohi/aegis/commit/cda2234d74c9c4722fedb32f5d032e496cce0c23))

## [0.2.0](https://github.com/yohi/aegis/compare/v0.1.2...v0.2.0) (2026-12-16)


### Features

* Guard観測イベントとTUI通知を追加 ([34fb025](https://github.com/yohi/aegis/commit/34fb025041d45773d2aaa934ec4e7f16a01c088d))
* Guard観測イベントとTUI通知を追加 ([9aded53](https://github.com/yohi/aegis/commit/9aded53f2a19345df6ce5a6cb98bfbe5b640bcd5))


### Bug Fixes

* Guard診断を実際の適用結果に整合 ([94e99f5](https://github.com/yohi/aegis/commit/94e99f571b30bb45b3dee9ceeabe951f855fc17e))
* Guard適用結果とSDK型の整合を修正 ([112170a](https://github.com/yohi/aegis/commit/112170a19a51a5c9003afd5fd758d16459587c10))

## [0.1.2](https://github.com/yohi/aegis/compare/v0.1.1...v0.1.2) (2026-12-16)


### Bug Fixes

* distinguish bracketed prose from structured inspection ([d616235](https://github.com/yohi/aegis/commit/d616235613859f4b2369fdc09a2c2554725533bc))
* inspect mixed prose and structured fragments without blanket JSON rejection ([f1aff23](https://github.com/yohi/aegis/commit/f1aff237a96f3d82cf73656bd409fd07995ec923))
* preserve mixed fragment boundaries on reinspection ([8643477](https://github.com/yohi/aegis/commit/8643477e5a7a70b896cd684be12a20eef26127d5))
* 混在テキストの機密代入と重複JSONキーを保護 ([d882c60](https://github.com/yohi/aegis/commit/d882c60e6c632a96e9474c449cd44d4e7c45489e))

## [0.1.1](https://github.com/yohi/aegis/compare/v0.1.0...v0.1.1) (2026-12-16)


### Bug Fixes

* handle bounded large-context HTTP inspection ([b14bd8b](https://github.com/yohi/aegis/commit/b14bd8bd307eb7bbf91b5ffbccbeeb0b90cf0796))
* **parser:** Redaction出力をWork budgetで制限 ([51ef3ab](https://github.com/yohi/aegis/commit/51ef3ab77f4ea82d4be6c1164e8078a41e5094ef))
* preserve redacted text and document bounded inspection limits ([0235edb](https://github.com/yohi/aegis/commit/0235edb143ac46f060e7f758eb1e9f6d0cae50ff))
* support large-context compaction with bounded inspection ([fd32819](https://github.com/yohi/aegis/commit/fd3281967b1e7ee64378a46d5206593a9a57a5d8))

## 0.1.0

Initial Aegis MVP for OpenCode V2.5.1: deterministic Tool Result redaction/blocking, source-specific policy, HTTP egress protection and privacy-preserving audit.

Production Ready: false. Native installation, provider hook reachability and coexistence must be verified before handling confidential data. Session persistence, WebSocket, background output and plugin-not-loaded paths are not guaranteed.
