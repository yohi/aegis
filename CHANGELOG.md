# Changelog

## [0.11.0](https://github.com/yohi/aegis/compare/v0.10.0...v0.11.0) (2026-12-29)


### Features

* surface safe Aegis guard notifications in native TUI ([aa18c2b](https://github.com/yohi/aegis/commit/aa18c2b346943e9183fd9db6102e85c094a2a106))
* ネイティブTUIに安全なガード通知を表示 ([989b526](https://github.com/yohi/aegis/commit/989b526826dac492381b7c6c5029733a3e933798)), closes [#18](https://github.com/yohi/aegis/issues/18)


### Bug Fixes

* ガード通知のTool名露出と原因の誤案内を是正 ([a5cfb7c](https://github.com/yohi/aegis/commit/a5cfb7ca6f90fea1d8ffa228c3e3a5a3a7489a16)), closes [#18](https://github.com/yohi/aegis/issues/18)
* 未表示のガード通知がEvent IDを消費する問題を修正 ([40499a0](https://github.com/yohi/aegis/commit/40499a04ed9b36265941e62139bfd6e230a2771e))

## [0.10.0](https://github.com/yohi/aegis/compare/v0.9.2...v0.10.0) (2026-12-27)


### Features

* /aegisに安全な解析証跡を表示 ([e86bc6b](https://github.com/yohi/aegis/commit/e86bc6b57bbdcbaadde66207851d27b0420f9664))
* /aegisに安全な解析証跡を表示 ([fae4742](https://github.com/yohi/aegis/commit/fae47424fbe52666fc97accf404272c92c89581f))

## [0.9.2](https://github.com/yohi/aegis/compare/v0.9.1...v0.9.2) (2026-12-25)


### Bug Fixes

* Unicode エスケープで書いた計算キーの値を送信しない ([9ce634e](https://github.com/yohi/aegis/commit/9ce634e214dbbb82607e3d4dc3c4606dc7b750f0))
* エスケープしたパイプで終わる行を外枠付きの行とみなさない ([ea3dbc7](https://github.com/yohi/aegis/commit/ea3dbc749c90cfbe3f1de8f611248f4328fd0ace))
* エスケープしたパイプを含む表の機密列を伏せる ([38dfb7a](https://github.com/yohi/aegis/commit/38dfb7a599d7dfd6ae6fff5886a2ef07717edc07))
* エスケープや連結で書いた機密キーの送信を防ぎ、誤ブロックを直す ([524deb1](https://github.com/yohi/aegis/commit/524deb1099e6b19cdaff8f42b6ee26a38900b628))
* ツール呼び出し引数の表に見える本文を誤ってブロックしない ([4c85dd0](https://github.com/yohi/aegis/commit/4c85dd0c5b346677ff61a2643c217ea3ffcb4d4f))
* ツール呼び出し引数の表に見える本文を誤ってブロックしない ([7bd1c55](https://github.com/yohi/aegis/commit/7bd1c553b65bbcdc50953fb742f5b48831c1ac8d))
* ツール呼び出し引数の解析できない箇所をブロックせず本文として検査する ([b2d2d84](https://github.com/yohi/aegis/commit/b2d2d84e4f4fe39f42341e6adda44a1990c76074))
* ツール呼び出し引数の解析できない箇所をブロックせず本文として検査する ([d062a53](https://github.com/yohi/aegis/commit/d062a53bd570d045770c2c711b757537a310a85d))
* ツール引数内の表を一度だけ検査する ([6b21ace](https://github.com/yohi/aegis/commit/6b21ace88433a039aa03a5b9ad5afbafde1eed6d))
* ヘッダーの改行と列数の合わない表の抜けを塞ぐ ([5f6c4ad](https://github.com/yohi/aegis/commit/5f6c4ad88b9d68799c850f989dcfc98a2ab9cafe))
* 入れ子のバックスラッシュで書いた機密キーの値を送信しない ([520e203](https://github.com/yohi/aegis/commit/520e2032d6d93243457d5855e3e03d85caac870b))
* 最初の行の列数が合わない表もブロックする ([3dd2379](https://github.com/yohi/aegis/commit/3dd237954780fd00d9959853d3aa856eb3be2cb7))
* 単独の CR で改行した表を検出する ([05ddb6e](https://github.com/yohi/aegis/commit/05ddb6e9b0803329a603d87dbfb8d0ae249b35e6))
* 壊れた表で機密列を見落としてテキスト扱いにしない ([817995a](https://github.com/yohi/aegis/commit/817995a069471f4985a7ba1128b1aa9d814da801))
* 式や分割で組み立てた機密キーの値を送信しない ([0234ccd](https://github.com/yohi/aegis/commit/0234ccd39ec7b69aa8b65babd31c717f7f464de5))
* 引用符内の改行や末尾パイプを含む表の機密列を伏せる ([3d0bfc0](https://github.com/yohi/aegis/commit/3d0bfc059dbbefa126cb2ebeaefdc499afce72b3))
* 後続ヘッダーの漏洩とCRLFの欠落を修正する ([0c2770a](https://github.com/yohi/aegis/commit/0c2770a17ebc0672bc123d874a39ed4134e10c48))
* 拒否済みのソースオブジェクトは厳格な検査を維持する ([35220ba](https://github.com/yohi/aegis/commit/35220ba59138fdb03493a4784a445ae486131638))
* 機密名の判定をルール数に依存させず期限超過を防ぐ ([d5370d6](https://github.com/yohi/aegis/commit/d5370d602986a22544e5738bcb819dc16d5bb4ae))
* 空行の後に続く表の機密列も伏せる ([fab0075](https://github.com/yohi/aegis/commit/fab007573a15490f6d2faea71d7a817df4655c55))
* 表の列にも fieldRules を適用する ([5d1cb84](https://github.com/yohi/aegis/commit/5d1cb84a97ff2aec5e357aebdd0edbd12d7741db))
* 表フォールバック走査の予算と期限を適用 ([d64eba2](https://github.com/yohi/aegis/commit/d64eba2a164b2b89f1b7a67450a9cae6969c3554))
* 計算キーで始まるオブジェクトの値を送信しない ([282509b](https://github.com/yohi/aegis/commit/282509b68441a7c00387e407d628636327e4a38e))
* 説明文の後に続く Markdown の表の機密列を伏せる ([c91bcfa](https://github.com/yohi/aegis/commit/c91bcfa313f103d26ad926f8bde99e51813ac887))
* 説明文の後に続く表の機密列を伏せる ([dd85388](https://github.com/yohi/aegis/commit/dd85388f95e4355163234fa29781e1609bedc54f))
* 長い詰め物で隠した機密キーの値を送信しない ([e582feb](https://github.com/yohi/aegis/commit/e582feb3e6bb162044d6996ad5feab978c9136b3))

## [0.9.1](https://github.com/yohi/aegis/compare/v0.9.0...v0.9.1) (2026-12-25)


### Bug Fixes

* 既定値付きのシェル展開を含む本文を誤ってブロックしない ([d7d2d99](https://github.com/yohi/aegis/commit/d7d2d99bfc39446d95a33cf9f4b996c39085a35c))
* 既定値付きのシェル展開を含む本文を誤ってブロックしない ([a3fdff3](https://github.com/yohi/aegis/commit/a3fdff3172260e70cf6c393ba12eccbc0c6664c3))

## [0.9.0](https://github.com/yohi/aegis/compare/v0.8.0...v0.9.0) (2026-12-25)


### Features

* 保護対象ファイルの直接読み取りを実行前に拒否する ([10ac5d8](https://github.com/yohi/aegis/commit/10ac5d86cd2799477e42d88cac2eec4a053f9147))
* 保護対象ファイルの直接読み取りを実行前に拒否する ([8284ceb](https://github.com/yohi/aegis/commit/8284ceb44b562a3dff3898715634e93890038129))


### Bug Fixes

* ディレクトリ grep の結果から保護対象ファイルを除外する ([8494cb5](https://github.com/yohi/aegis/commit/8494cb52930cb1aa4581591dd7ef75db3c1b7968))
* パス規則の絶対・相対の意味を区別する ([57b0127](https://github.com/yohi/aegis/commit/57b01278ea0a6291adfe8fa35986892e469e1a1f))
* 型スタブの ToolHooks に execute.before を追加する ([be3b6e4](https://github.com/yohi/aegis/commit/be3b6e410f5497d759063d5b55d828f0c3c12ade))
* 外部設定ファイルの JSON 文字列を設定として解釈しない ([e906dee](https://github.com/yohi/aegis/commit/e906dee4b5863fac396edcd2b1cef694763641ff))
* 既存ディレクトリへの grep は名前だけで拒否しない ([e721c74](https://github.com/yohi/aegis/commit/e721c7459849721c4b0fcb76a00ed023714a0fa3))
* 明示した拒否規則が取得前拒否で失われないようにする ([785b663](https://github.com/yohi/aegis/commit/785b663695d4b7d1ffa918e22f4adc3fff3ef575))
* 明示した設定を読めない場合は直接読み取りを拒否する ([5aeb4ea](https://github.com/yohi/aegis/commit/5aeb4ea0bbbbb0ae430825f1173ec64f9491f5cc))
* 未知のトップレベルキーがある場合は直接読み取りを拒否する ([29c412a](https://github.com/yohi/aegis/commit/29c412a569c04755208f7f5bd9dd46fdc0fe2a28))
* 未解決パスは存在する祖先のリンクをたどって保護規則と照合する ([900fdad](https://github.com/yohi/aegis/commit/900fdad7e240e888f7d92f46bac92b788bf81a75))

## [0.8.0](https://github.com/yohi/aegis/compare/v0.7.1...v0.8.0) (2026-12-24)


### Features

* HTTP Block に失敗位置と Event ID を記録 ([16ffadc](https://github.com/yohi/aegis/commit/16ffadcea4e56be2eed9af0113625ad618a99726))
* HTTP Block の原因位置の記録と /aegis セッション Block コンソール ([ff300ca](https://github.com/yohi/aegis/commit/ff300cad3465cb98e909e9c17376c63918c41213))
* **tui:** /aegis セッション Block コンソールを追加 ([a2b69c0](https://github.com/yohi/aegis/commit/a2b69c045e1d39f7ffea0a4e4d88f110bdad4b8c))
* **tui:** Block 診断候補の一覧抽出と上限付き読み取りを追加 ([cffa8f7](https://github.com/yohi/aegis/commit/cffa8f750f9b27304e0e1b0db2bfc401c8f7cde4))


### Bug Fixes

* Gemini関数名を位置診断に反映 ([4172c56](https://github.com/yohi/aegis/commit/4172c568f17cf12a3cfb8592f0c46a976c1429b1))
* HTTP Block の位置情報を固定語彙で検証し、保護対象の Tool 名を出力しない ([338227c](https://github.com/yohi/aegis/commit/338227c4935fee70b8ca02f9458e86239248654c))
* pathRules と sensitivePaths を文書どおりのパスでも照合する ([e67795a](https://github.com/yohi/aegis/commit/e67795a8b17d29e574a3e30702124c6757a1a7c9))
* pathRules と sensitivePaths を文書どおりのパスでも照合する ([3df8718](https://github.com/yohi/aegis/commit/3df8718266f4ce017c451a3f49270c3e1d98720c)), closes [#44](https://github.com/yohi/aegis/issues/44)
* **tui:** コンソールの説明文が最新候補コピーの検索に干渉しないようにする ([66ec755](https://github.com/yohi/aegis/commit/66ec7550811f55f412c1974aa82cfd46d9184941))
* **tui:** 起動中の TUI でツールエラーの診断を抽出できない不具合を修正 ([242bbad](https://github.com/yohi/aegis/commit/242bbad96e220bbf760b777b9587765b2174ad7d))
* パスREDACT前に子孫を検査 ([9001cd6](https://github.com/yohi/aegis/commit/9001cd6fcd4d294ef9dfb4459132ed8e4bc51188))
* 位置情報とツール名参照を制限 ([cc20feb](https://github.com/yohi/aegis/commit/cc20febea4fefccd6a2736d111bfd4a24bd5a429))
* 診断位置のツール名をエンベロープに限定 ([7ccdc96](https://github.com/yohi/aegis/commit/7ccdc9628b0859df6a50d42e107bbf308a193f06))
* 非同期処理と位置情報の境界条件を修正 ([60f3a5b](https://github.com/yohi/aegis/commit/60f3a5b05dae60cfc1eae688eaefe2b6e4a0cc33))

## [0.7.1](https://github.com/yohi/aegis/compare/v0.7.0...v0.7.1) (2026-12-24)


### Bug Fixes

* JSON断片がキーになる場合の保護回帰を修正 ([636bba4](https://github.com/yohi/aegis/commit/636bba48bf4e2b1ce1bec0a13f31019ef6398795)), closes [#27](https://github.com/yohi/aegis/issues/27)
* JSON断片のキー名に残るフィールドを検査 ([78272cb](https://github.com/yohi/aegis/commit/78272cb9f09e7cab2dafb7d6da12a350fbe5a101)), closes [#27](https://github.com/yohi/aegis/issues/27)
* JSON断片の文字列値に残るフィールドを検査 ([56f00fe](https://github.com/yohi/aegis/commit/56f00febf56e25fb42c79014d210ff23594d9dc5)), closes [#27](https://github.com/yohi/aegis/issues/27)
* preserve inspection for non-JSON code in mixed content ([c8933bc](https://github.com/yohi/aegis/commit/c8933bc40cf2ced4c5c363ab96774d14c4c184c2)), closes [#27](https://github.com/yohi/aegis/issues/27)
* preserve inspection for non-JSON mixed content ([d946b3f](https://github.com/yohi/aegis/commit/d946b3f831487d94fba9f6c9720b7a93a9284ed1))
* エスケープされた識別子キーを復号して機密判定する ([eafb573](https://github.com/yohi/aegis/commit/eafb573a3ed971481849f1c6758056949ed1cc8f)), closes [#27](https://github.com/yohi/aegis/issues/27)
* パーサーの機密フィールド検査を強化 ([33be3e4](https://github.com/yohi/aegis/commit/33be3e4939060859ff5f6e6fcb6fdc6e20ed1241))
* 分類済み候補の外側にある機密フィールドを原文走査で拒否する ([f7404ab](https://github.com/yohi/aegis/commit/f7404abdebda863d1a526b0c0fc20b700a9e1e98)), closes [#27](https://github.com/yohi/aegis/issues/27)
* 分類済み候補を囲む未検査ブロックの機密フィールドを拒否する ([ecd0de8](https://github.com/yohi/aegis/commit/ecd0de8467e0c578fed44db7eaded47b1a1bd368)), closes [#27](https://github.com/yohi/aegis/issues/27)
* 複数の解釈が成り立つ項目名を安全側で判定する ([77264ed](https://github.com/yohi/aegis/commit/77264edd72488076e63a9dbe1298d8e143468864)), closes [#27](https://github.com/yohi/aegis/issues/27)
* 読み取り上限で切れた名前をBLOCKする ([4e7bc2d](https://github.com/yohi/aegis/commit/4e7bc2d666038f427cbf2e0fc88de1dce4213626)), closes [#27](https://github.com/yohi/aegis/issues/27)
* 識別子でないフィールド名の保護回帰を修正 ([486721b](https://github.com/yohi/aegis/commit/486721ba7bdc54c4124b686abff1130b871cfd79)), closes [#27](https://github.com/yohi/aegis/issues/27)
* 部分置換された値を置換済みと誤認しない ([7dea2fd](https://github.com/yohi/aegis/commit/7dea2fdd59d295475758b7bbe9b6075d5bbaefa7)), closes [#27](https://github.com/yohi/aegis/issues/27)

## [0.7.0](https://github.com/yohi/aegis/compare/v0.6.0...v0.7.0) (2026-12-23)


### Features

* **tui:** 安全なAegis Block診断候補のコピー ([3e5c00c](https://github.com/yohi/aegis/commit/3e5c00c10a727d74281a41a4f50cdb948c8fdbb3))
* **tui:** 安全な診断候補のコピーを追加 ([8b95ca2](https://github.com/yohi/aegis/commit/8b95ca2a67c723034040569dc7fb3f0b800e114f))


### Bug Fixes

* **tui:** 空トランスクリプトと診断形状を厳格化 ([b10e13e](https://github.com/yohi/aegis/commit/b10e13eccac16c9b06cf4afcd34294e8264b3a0e))
* 診断テキストの事前長さ検査を追加 ([c09c99c](https://github.com/yohi/aegis/commit/c09c99c0d06303039a0f315b64e661bfddd2bb20))
* 診断理由の数字を受け入れる ([698e271](https://github.com/yohi/aegis/commit/698e271f4f33a02036a2e3dc98cbfe20976bfb32))

## [0.6.0](https://github.com/yohi/aegis/compare/v0.5.0...v0.6.0) (2026-12-22)


### Features

* 監査用の対象パス抽出を追加 ([505b138](https://github.com/yohi/aegis/commit/505b13801ccd44e1acc24707f620c9772e2e87c6))
* 遮断されたHTTPリクエストの監査記録にEvent IDを追加 ([0769302](https://github.com/yohi/aegis/commit/07693025369793a11cf3c06f1726db9db3663acc))
* 遮断されたツール結果の監査記録を追跡可能にする ([528b575](https://github.com/yohi/aegis/commit/528b5757732085a3e7708175a6ef3059ae380bf5))
* 遮断の再現スクリプトを追加 ([d9bd9cd](https://github.com/yohi/aegis/commit/d9bd9cd39bd981ed4eded12f5e02f2cb1d927a90))
* 遮断の監査記録を Event ID で追跡し、誤検知を再現できるようにする ([acc37b9](https://github.com/yohi/aegis/commit/acc37b9e0f7bbe4a74fd83593455038a88d19018))


### Bug Fixes

* **audit:** harden traceability and read reproduction ([6911cd6](https://github.com/yohi/aegis/commit/6911cd6db49393e83c291dfcd9e206ce9355e747))
* **audit:** 置換される対象パスは監査記録から省略する ([a720958](https://github.com/yohi/aegis/commit/a7209581101659d4be1fb9405fe9a1f1eaf1e400))
* 再現スクリプトでAEGIS_CONFIG_PATHを反映 ([a42216b](https://github.com/yohi/aegis/commit/a42216b5e37b8166032d146733bcaa447ddb4ee5))

## [0.5.0](https://github.com/yohi/aegis/compare/v0.4.2...v0.5.0) (2026-12-22)


### Features

* HTTP監査を必須化して解析診断を記録 ([0f1d10b](https://github.com/yohi/aegis/commit/0f1d10b83eb08a24d750a364ff07f02a75df17da))
* HTTP監査を必須化して解析診断を記録 ([92e300c](https://github.com/yohi/aegis/commit/92e300c20a146953f73f50db582206500e717568))


### Bug Fixes

* HTTP監査失敗時のGuardイベントを保持 ([6681d39](https://github.com/yohi/aegis/commit/6681d398871e4b181b50b2b706f013cf3a02d851))
* HTTP監査失敗時の診断を保持 ([52d87eb](https://github.com/yohi/aegis/commit/52d87eb5ba6c8a28e50ddb0db73423a2bf30bf82))
* 必須HTTP監査の失敗時に転送を停止 ([43eedf6](https://github.com/yohi/aegis/commit/43eedf69af42c2e8ff34648d631ad2575c5312ca))
* 監査追記後の権限エラーを防止 ([39f6ac8](https://github.com/yohi/aegis/commit/39f6ac8eb1f40fb97966a8cfd2b912221f33a580))

## [0.4.2](https://github.com/yohi/aegis/compare/v0.4.1...v0.4.2) (2026-12-21)


### Bug Fixes

* Markdown fence境界の誤認を防止 ([1008382](https://github.com/yohi/aegis/commit/100838272568f02a61a4434611ec5595be33bbbb))
* mixed fence検査とDB fail-closedを修正 ([c0499d2](https://github.com/yohi/aegis/commit/c0499d2bbe8b5e80b28b698dda9ab138e325886c))
* **mixed:** fence横断時も構造化検査を維持 ([89fec2e](https://github.com/yohi/aegis/commit/89fec2e0e8e31e9cd75574747e5f86d2ef467dd4))
* mixedソースキー検出の見逃しを修正 ([429f7f3](https://github.com/yohi/aegis/commit/429f7f38cb7c2333cc1aa93fc9eaee2227d23670))
* mixedソース候補の検出漏れを修正 ([b7c1cd5](https://github.com/yohi/aegis/commit/b7c1cd5b34b32f7051d33b5d47d4b7f72ecfd2ee))
* **mixed:** フェンス行の正規表現コストを抑制 ([60d2f3f](https://github.com/yohi/aegis/commit/60d2f3f1e59240705a9915ec4154162abdcdbe0a))
* **sonar:** 重複と解析複雑度を削減 ([56b5b2c](https://github.com/yohi/aegis/commit/56b5b2cb6bc254c5fa13330e67974366d6a4f9cb))
* コメント境界検査とSonar重複を改善 ([bdc55fc](https://github.com/yohi/aegis/commit/bdc55fc467c11560a10c78d0d87669c4f66793af))
* プライベートブランド判定で機密キーを見逃さない ([5aaa08b](https://github.com/yohi/aegis/commit/5aaa08b95a6c71ad39b24d54ea9525a0428e191b))
* 混在ソースの静的キー検査を強化 ([82649e9](https://github.com/yohi/aegis/commit/82649e97812ef5063632aa0c7bc7250527a97fe2))
* 混在ソース候補の境界とprivate識別子を修正 ([c117005](https://github.com/yohi/aegis/commit/c117005b9e47c1d613a98c401c67c8215987c1ae))
* 混在ソース候補の機密検査を堅牢化 ([4ca5783](https://github.com/yohi/aegis/commit/4ca57830dbe4c00d3737377579828d9a2aa76968))
* 混在ソース内の後続候補を構造化検査 ([b8054ff](https://github.com/yohi/aegis/commit/b8054fff98b690e9580bfc8ad03712ee3d6a46b0))
* 混在ソース内の機密フィールド検査を強化 ([ea5e9be](https://github.com/yohi/aegis/commit/ea5e9be57813a9a18832a323e0d6006f52a9e8a9))
* 混在ソース検査のSonar指摘を修正 ([62a6248](https://github.com/yohi/aegis/commit/62a6248da1bb99eeac180052562944eaa0e93218))
* 混在テキストの機密キー検出を修正 ([faa4547](https://github.com/yohi/aegis/commit/faa4547658beff9570bc088d8cc9fac6073df9bb))
* 混在テキスト中のコード断片をJSON誤認しない ([2817077](https://github.com/yohi/aegis/commit/2817077c6cc70907c580c6372384facc5c1e3b47))
* 混在テキスト中のコード断片をJSON誤認しない ([75f4e54](https://github.com/yohi/aegis/commit/75f4e54847ca1d74a980f57f935ea3bc3fffaa59))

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
