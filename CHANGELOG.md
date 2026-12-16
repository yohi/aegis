# Changelog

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
