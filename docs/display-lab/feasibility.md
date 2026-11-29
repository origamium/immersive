# Display Lab: 実現可能性調査

調査日: 2026-11-27（同日改訂: アプリ描画によるHDR出力を追加調査、Web経由の項目を削除）。関連: [設計書](design.md) · [測定理論](measurement-theory.md) · [ロードマップ](roadmap.md)

## 1. 調査方法と確度の区別

根拠を4段階に分けて書く。

| 記号 | 意味 |
| --- | --- |
| **SDK** | インストール済みXcode 27.0（27A266a）のtvOS 27.0 / iOS 27.0 SDKで確認。ヘッダーの宣言を読み、検証用Swiftを`swiftc -typecheck`に通した |
| **Sim** | 検証用アプリをtvOS 26.5シミュレーター（Apple TV 4K）で実行して確認。APIが実行時に受理されるかは分かるが、HDMIもHDRディスプレイもないので**出力される光については何も分からない** |
| **公式** | Appleの公開ドキュメント・技術仕様・WWDCセッション・開発者フォーラムでのApple担当者の回答 |
| **未検証** | 上のどれにも答えがなく、実機で測るしかないもの。§6のスパイクで潰す |

対象機材: Apple TV 4K（2026年モデル、A19、tvOS 27）、iPhone 17 Pro Max（iOS 27）、AVC-A110、BRAVIA。

## 2. tvOS: SDR / HDRの出力

### 2.1 結論

**アプリ描画のままSDRとHDRを書き分けられる見込みがある。** tvOS 26で入った`CALayer.preferredDynamicRange`と`contentsHeadroom`が、`CAMetalLayer`にも効く。これを第一候補にし、実機で成立しなければビデオ出力へ切り替える。

| 経路 | 根拠 | アプリが決められること | 判定 |
| --- | --- | --- | --- |
| **F.** `CAMetalLayer`（10bit、PQ色空間）＋`preferredDynamicRange = .high`＋`contentsHeadroom`＋`toneMapMode = .never` | SDK・Sim・公式（Apple担当者の回答）・開発者の実機報告。§2.2 | 画素のコード値、フレームごとの提示、実提示時刻の取得。HDR静的メタデータは指定できない | **第一候補**。出てくる信号がコード値通りかは未検証（S1） |
| **A.** `AVSampleBufferDisplayLayer`に非圧縮10bit Y′CbCrバッファ（BT.2020 / PQタグ付き）を投入 | SDK・Sim・公式（`AVDisplayCriteria`の説明がこの使い方に言及） | Y′のコード値（狭域外も含む）、タグ、メタデータの添付、提示時刻 | **ビデオ出力の第一候補**。Fが不成立の時の切替先 |
| **B.** 事前エンコードしたHEVC Main 10（HDR10）素材を`AVPlayer`で再生 | 既存の素材再生経路。公式の技術仕様がHDR10 / HEVC 2160p60を明記 | ビットストリームの中身すべて（メタデータ含む） | **最後の手段・照合用**。内容が固定で、素材生成ツールが要る |
| **C.** `CAMetalLayer.wantsExtendedDynamicRangeContent` / `edrMetadata` | SDK: `API_UNAVAILABLE(tvos)`。公式: 担当者も「unavailable in tvOS」と回答 | — | **不可** |
| **D.** `UIImageView.preferredImageDynamicRange`、SwiftUI `allowedDynamicRange` | SDK | 画像単位のヘッドルームだけ | 測定用途には不適 |

### 2.2 経路Fの根拠

- **SDK**: `CALayer.preferredDynamicRange`（`.standard` / `.constrainedHigh` / `.high`）と`contentsHeadroom`はtvOS 26.0以降。`contentsHeadroom`のヘッダーコメントに「CAMetalLayers can use this value to define how much headroom is needed by their MTLDrawables.」とある。`toneMapMode`（`.never` = 「Never tone map contents.」）はtvOS 18.0以降。tvOS 27ターゲットで、これらを`CAMetalLayer`に設定するコードが型チェックを通る。
- **Sim**（tvOS 26.5）: `pixelFormat = .bgr10a2Unorm`、`colorspace = itur_2100_PQ`、`preferredDynamicRange = .high`、`contentsHeadroom = 8`、`toneMapMode = .never`を設定し、3840×2160のドローアブルを取得・提示できた。`.rgba16Float`でも同じ。`.bgr10_xr`は「unsupported extended range format」の例外になった。
- **公式**（[開発者フォーラム 856834](https://developer.apple.com/forums/thread/856834)、DTS Engineerの回答）: `CAMetalLayer.wantsExtendedDynamicRangeContent`は「unavailable in tvOS」。`preferredDynamicRange`と`contentsHeadroom`は「Both properties are available in tvOS 26 and later.」。`preferredDynamicRange`は「requires that the layer contain a CGColor or `contents` with headroom tagging greater than 1.0 in order to activate EDR.」
- **開発者の実機報告**（同スレッドの質問者。Appleの確認ではない）: 「setting preferredDynamicRange on the CALayer worked to allow my CAMetalLayer to show HDR content on both iOS 27 and tvOS 27.」

経緯として、2024年時点では同じことを試みて失敗した報告がある（[762522](https://developer.apple.com/forums/thread/762522): PQ色空間と`rgba16Float`を設定し`AVDisplayCriteria`も要求したが「render colors correctly on iOS but not on tvOS」）。当時は`preferredDynamicRange`がまだなかった。tvOS 26で道ができた、と読める。

`UIScreen.currentEDRHeadroom` / `potentialEDRHeadroom`はtvOSで読める（SDK）。シミュレーターでは常に1.0だった。実機のHDR出力時にいくつを返すかは未検証で、参考値として記録するだけにする。

### 2.3 経路Fで未検証のこと

EDRは「SDR白の何倍か」という相対的な仕組みで、HDR10のような絶対コード値の伝送とは考え方が違う。そこが測定用途での不確かさになる。

1. **コード値がそのまま出るか。** PQ色空間＋`toneMapMode = .never`で描いた値が、HDMIのHDR10信号に同じPQ値として出るのか、tvOSが「SDR白」の基準を挟んで掛け直すのか。
2. **HDR静的メタデータ。** `CAEDRMetadata`がtvOSにないので、MaxCLLやマスタリング輝度をアプリから指定できない。tvOSが何を送るかは分からない。ディスプレイがメタデータでトーンマッピングを変える機種だと、ここが結果に効く。
3. **出力モードとの関係。** レイヤーを`.high`にするだけでApple TVの出力がHDRへ切り替わるのか、`AVDisplayCriteria`での要求が要るのか、フォーマット設定がSDR固定だとどうなるのか。
4. **`contentsHeadroom`の意味。** 値の大小で出力が変わるのか（クリップやスケールが入るのか）。
5. **HDMI上の実際の伝送形式**（4:2:0 / 4:2:2、10 / 12bit、ディザ）。アプリからは見えない。

判定方法（S1）: 同じ階段パターンを経路F・A・Bで出し、カメラで測った応答（ニー、クリップ点、ステップ間の比）が一致するかを見る。Bはビットストリームで全部を指定できるので基準になる。Fが A・Bと一致すれば「コード値は実質的に保たれている」と言える。一致しなければFは測定には使わず、Aへ切り替える。

経路Fが成立した場合でも、メタデータを指定した測定と、狭域外（黒より下・白より上）のコード値を使う測定は経路Aでしかできない。必要になった時点でAを併用する。

### 2.4 表示モードの切り替え

- **SDK**: `UIWindow.avDisplayManager`、`preferredDisplayCriteria`、`isDisplayCriteriaMatchingEnabled`、`isDisplayModeSwitchInProgress`、切替開始・終了の通知。`AVDisplayCriteria(refreshRate:formatDescription:)`はビデオを再生していなくても、合成したフォーマット記述から作れる。
- **公式**: 「If your app doesn't use AVAsset, such as a streaming app that renders sample buffers using AVSampleBufferDisplayLayer, you can manually create an instance using the init(refreshRate:formatDescription:) initializer.」（[AVDisplayCriteria](https://developer.apple.com/documentation/avfoundation/avdisplaycriteria)）
- **公式**: 「The display manager uses the preferred display criteria only when user settings allow.」（[preferredDisplayCriteria](https://developer.apple.com/documentation/avkit/avdisplaymanager/preferreddisplaycriteria)）。利用者がマッチ設定を切っていれば要求は無視される。
- **公式**: 切替中は「You might experience a blank screen or flickering」（[Apple TVのビデオ設定](https://support.apple.com/en-us/102277)）。`isDisplayModeSwitchInProgress`の精度は「depends on the TV hardware」。
- **Sim**: PQ / BT.2020のタグを付けた画素バッファから作ったフォーマット記述に伝達特性と原色が入り、`AVDisplayCriteria`を設定できた。シミュレーターでは`isDisplayCriteriaMatchingEnabled`は`false`、`eligibleForHDRPlayback`も`false`で、切替は起きない。

設計への反映: TVは`prepare`で表示モードを要求し、切替終了を待ってからackする。切替が起きたか・マッチ設定が有効かをackに含める。切替後もディスプレイ側の安定に数秒かかり得るので、プログラムの先頭に待機ステップを置く。

### 2.5 tvOSのフォーマット設定が測定の意味を変える

- **公式**: [`UIAppSupportsHDR`](https://developer.apple.com/documentation/bundleresources/information-property-list/uiappsupportshdr)（既定YES）「Apple TV 4K remains in HDR mode when launching the app.」「On Apple TV 4K, HDR mode uses the GPU to compose the content that appears onscreen.」
- そこからの**推論**: tvOSのフォーマットが「4K HDR」や「4K Dolby Vision」に固定されていると、アプリのSDR描画もApple TVがHDR信号へ合成して出す。その変換（SDR白の輝度、カーブ）は公式に記載がない。この状態でSDRパターンを測ると、測っているのはディスプレイではなくApple TVの変換になる。Dolby Vision固定では、HDR10のパターンもApple TV側でDolby Visionへ変換される可能性がある。

推奨する測定条件は「フォーマット = 4K SDR、ダイナミックレンジに合わせる = オン、フレームレートに合わせる = オン」。これでSDRパターンはSDRのまま、HDRパターンは要求した時だけHDR10へ切り替わる（経路Fでもこの通りに動くかは§2.3の3で確かめる）。APIで読めるのは`isDisplayCriteriaMatchingEnabled`だけなので、フォーマット設定は利用者の申告として記録し、未申告なら測定を始めない（[design §5.2](design.md)）。逆に「HDR固定のままだとSDRがどう見えるか」を測りたい場合は、その条件を明記して測ればよい。それも経路全体の実測になる。

### 2.6 フレーム更新の制御

| 項目 | 根拠 |
| --- | --- |
| Apple TV 4Kの出力は4K 60 Hzまで。120 HzやVRRの記載はない | 公式: [現行モデルの仕様](https://www.apple.com/apple-tv-4k/specs/)「Support for up to 4K 60-fps HDR video output, Audio Return Channel (ARC or eARC), and Quick Media Switching (QMS) only.」 |
| フレームレートマッチは60 / 50 / 30 / 25 / 24 fps | 公式: [ビデオ設定](https://support.apple.com/en-us/102277) |
| `CAMetalDisplayLink`（`preferredFrameRateRange`、`preferredFrameLatency`）、`UIScreen.maximumFramesPerSecond` | SDK。Simでは最大60 |
| `MTLDrawable.presentedTime` / `addPresentedHandler`（フレームごとの実提示時刻）、`present(afterMinimumDuration:)` | SDK: tvOSターゲットで型が通る。実機で値が入るかは未検証（S2） |
| `AVSampleBufferVideoRenderer`のフレーム統計（投入数、落ちフレーム数、累積遅延） | SDK。Simで取得できた（1枚投入・落ち0）。フレームごとの時刻は取れない |
| tvOS 27で`AVSampleBufferVideoRenderer.enqueue`が非推奨になり、`AVSampleBufferRenderSynchronizer.sampleBufferReceiver(adding:)`経由に変わった | SDK。新APIの`RenderingEvent`は失敗通知だけで、提示時刻は含まない |

経路Fの利点はここにもある。ディスプレイリンクで1リフレッシュに1枚を確実に描き、**フレームごとの実提示時刻**をソース側の記録として持てる。ビデオ経路では集計値（投入数と落ち数）しか取れない。

「24 fpsの素材を出したら経路は24 Hzに切り替わるか、60 Hzのまま3:2になるか」は、`AVDisplayCriteria`のリフレッシュレート指定とカメラ側の周期解析で測れる見込み（[measurement-theory §5](measurement-theory.md)）。

### 2.7 処理能力

現行のApple TV 4KはA19（公式: 仕様ページ）。パターンは無彩色の矩形とQRのモジュールだけなので、3840×2160・60 fpsのMetal描画は負荷のうちに入らない。ネイティブ解像度で描いて、拡大処理を経路から外す。

ビデオ経路（A）へ切り替えた場合、4K・10bit・4:2:0の非圧縮バッファは1枚約25 MB、60 fpsで毎秒約1.5 GB。Simでは4K・10bitバッファの生成と投入が通った。CPUで毎フレーム全面を書くのは重いので、静止パターンはバッファを使い回し、フレーム列は変わるタイルの領域だけ書き換える（またはMetalでバッファへ描く）。それでも足りなければ1080pに落とす。

### 2.8 QRの生成とその他

- `CIFilter.qrCodeGenerator()`はtvOSで使える（SDK）。出力は1モジュール1画素の画像なので、モジュール行列がそのまま読める。QR規格には手を入れない。
- `AVPlayer.eligibleForHDRPlayback`（SDK）。「HDRディスプレイがつながっていて再生能力がある」ことしか言わない。
- 対応HDR形式: 公式の仕様は「Dolby Vision (Profile 8.1 and 5), HDR10, HDR10+, HLG」。Display Labが出すのはHDR10（とSDR）だけ。
- 静止パターン中のスクリーンセーバー抑止は`isIdleTimerDisabled`。

## 3. iOS: カメラ測定

### 3.1 SDKで確認できた制御

すべて型が通った。

| 目的 | API |
| --- | --- |
| 露光時間・ISOの固定 | `setExposureModeCustom(duration:iso:)`、`activeFormat.minExposureDuration` / `maxExposureDuration` / `minISO` / `maxISO` |
| 焦点の固定 | `setFocusModeLocked(lensPosition:)` |
| ホワイトバランスの固定 | `setWhiteBalanceModeLocked(with:)` |
| 映像処理の抑止 | `automaticallyAdjustsVideoHDREnabled = false`、`isVideoHDREnabled = false`、`isGlobalToneMappingEnabled`、手ぶれ補正オフ |
| 高速度撮影 | `activeFormat`を直接選び、`activeVideoMinFrameDuration` / `MaxFrameDuration`を固定 |
| 線形データ | `AVCapturePhotoOutput.availableRawPhotoPixelFormatTypes`、`isBayerRAWPixelFormat`、`AVCapturePhotoBracketSettings(rawPixelFormatType:…)`＋`AVCaptureManualExposureBracketedStillImageSettings` |
| フレームの時刻・露出の実値 | `CMSampleBufferGetPresentationTimeStamp`、サンプルバッファのEXIF添付 |
| QR復号 | Vision `VNDetectBarcodesRequest`（四隅座標・ペイロード・`CIQRCodeDescriptor`） |
| 熱 | `systemPressureState` |

### 3.2 公式文書から分かる制約

- **高フレームレートはプリセットでは選べない。** 「To enable capture settings not supported by any session presets (such as high frame rate), change the value of the activeFormat property」（[inputPriority](https://developer.apple.com/documentation/avfoundation/avcapturesession/preset/inputpriority)）。
- **手動露出がフレーム周期を変えることがある。** 「Changes made to the exposure duration may result in changes to activeVideoMinFrameDuration or activeVideoMaxFrameDuration.」（[setExposureModeCustom](https://developer.apple.com/documentation/avfoundation/avcapturedevice/setexposuremodecustom(duration:iso:completionhandler:))）。高速度撮影では露光時間をフレーム周期より短く保ち、設定後に実値を読み直す。
- **Bayer RAWは単眼カメラだけ。** 「Bayer RAW is only supported on single-camera AVCaptureDevices, like wide and tele.」（[WWDC21 10160](https://developer.apple.com/videos/play/wwdc2021/10160/)）。仮想マルチカメラ（`builtInTripleCamera`など）は手動露出ブラケットにも非対応と[明記](https://developer.apple.com/documentation/avfoundation/avcapturedevice/devicetype-swift.struct/builtintriplecamera)されている。`builtInWideAngleCamera`または`builtInTelephotoCamera`を明示的に選ぶ。これはレンズの自動切替を防ぐ意味でも必要。
- **RAWとProRAWは別物。** 「RAW formats contain minimally processed image data from the camera sensor」。ProRAWは複数枚合成を経る（[RAW撮影の記事](https://developer.apple.com/documentation/avfoundation/capturing-photos-in-raw-and-apple-proraw-formats)）。測定にはBayer RAWを使い、ProRAWは使わない。
- **グローバルトーンマッピングは「固定カーブ」ではない。** 「the tone map adjusts dynamically depending on the current scene and applies to all pixels」。画素ごとに違うカーブは避けられるが、シーンに応じてカーブ自体は動く。したがって**処理済みの動画フレームを測光に使わない**。動画フレームはQRの復号と時刻にだけ使う。
- **Apple Log**は「an Apple-defined Log curve」とあるだけで、公開ページから伝達関数を確認できなかった（プロファイル文書はサインインが必要）。測光の根拠にはしない。
- **スローモーション**: iPhone 17 Proは「Slo-mo video support for 1080p up to 240 fps and 4K Dolby Vision up to 120 fps (Fusion Main)」（[技術仕様](https://support.apple.com/en-us/125090)）。240 fpsは**メインカメラ限定**の記載で、望遠では当てにできない。Pro Max個別のページは未確認。実際に選べるフォーマットは`device.formats`を実機で列挙して決める。
- **QR検出の速度**: VisionにもAVCaptureMetadataOutputにも、フレームレートや遅延の上限は公式記載がない。240 fpsでの実時間復号は当てにせず、**撮ってから復号する**。

### 3.3 撮影方式

| 用途 | 方式 | 理由 |
| --- | --- | --- |
| クリッピング、相対輝度（静止パターン） | Bayer RAWの手動露出ブラケット。`AVCapturePhoto.pixelBuffer`のセンサー値を直接集計 | 線形。トーンマッピングも合成も入らない。DNGを書いて読み直す必要がない |
| フレーム列（動的パターン） | 240 fps動画を数秒〜十数秒記録し、記録後にフレームを取り出してVisionで復号 | 実時間処理の負荷を避ける。フレームの提示時刻は記録に残る |
| 位置合わせ | 通常の動画フレームでアンカーQRを検出 | 低負荷で十分 |

動画の記録は`AVCaptureMovieFileOutput`（HEVC）で始める。圧縮を経たフレームでもQRが安定して読めるかはS4で確認し、読めなければ`AVCaptureVideoDataOutput`で輝度面の切り出しを直接貯める方式に替える。

### 3.4 未検証のこと

1. 選んだレンズでのBayer RAWの可否、`maxBracketedCapturePhotoCount`、ブラケット1回の所要時間。
2. 黒レベル・白レベルの取得方法（`AVCapturePhoto.metadata`に入るか）。取れなければダークフレームと飽和フレームで実測する。実測のほうがむしろ確実。
3. 露光時間・ISOに対するセンサー値の線形性（測定理論の前提。S3で確かめる）。
4. 240 fpsフォーマットでの手動露出の可否と、連続撮影時の発熱。
5. 低コントラストのプローブQRを、線形化・コントラスト伸長した画像からVisionが復号できる下限。
6. ディスプレイの画素格子とカメラのサンプリングで生じるモアレの程度。

## 4. ハードウェアの制約

- **幾何**: 65型（幅約1.44 m）を2.5 mから広角（水平画角約73°）で撮ると、12 MP相当で1画素が約0.9 mm。画面幅の約20%を占めるQR（33モジュール幅）は1モジュール約10画素で、復号に十分。240 fps（1080p）では約5画素/モジュールに落ちる。240 fpsはメインカメラ限定なので望遠には逃げられず、フレーム列測定ではタイルを大きく描くか、カメラを近づける。
- **露出**: iPhoneの絞りは固定、最低ISOも決まっている。概算では、広角（f/1.78）・ISO 50で1000 nitsの白は約1/160秒より長い露光で飽和する（[measurement-theory §3.4](measurement-theory.md)）。HDRの高輝度は表示の1フレーム（1/60秒）より短い露光で撮ることになり、PWMや走査との干渉（帯）が出得る。対処は複数枚の平均と帯の検出。NDフィルターがあれば露光を表示周期の整数倍にできる。
- **レンズのフレア**: 明るい画面があると暗部が持ち上がる。1枚の中で測れるコントラストはレンズで頭打ちになるので、暗部の測定は全黒背景で行い、同時コントラスト比は報告しない。
- **周辺減光**: Bayer RAWはレンズシェーディング補正前。隣り合うモジュール同士の比は影響を受けないが、画面と周辺の比は受ける。
- **分光感度**: カメラはCIEの視感度と一致しない。同じディスプレイ内の無彩色どうしの比はおおむね保たれるが、ディスプレイと照明のように光源が違うものの比は系統的にずれる。
- **Apple TVの出力**: 60 Hzまで。120 Hz表示の検証はApple TVをソースにする限りできない。
- **AVR**: AVC-A110の映像処理（スケーラーなど）が有効だと経路の一部として結果に入る。AVRが報告する`hdmisigin` / `hdmisigout`を前後で記録する。
- **Dolby Vision**: パターンを作れない。Dolby Vision固定の出力設定は、推奨条件から外す。

## 5. 権限と配布

- `NSCameraUsageDescription`は必須（公式: 「This key is required if your app uses APIs that access the device's camera.」）。
- 既存WebViewのメディア許可デリゲートはマイク以外を拒否している。カメラはネイティブ側だけが使うので、そのままにする。
- プライバシーマニフェスト: App Store Connectへのアップロードで、Required Reason APIの理由記載が求められる（[公式](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)。iOSとtvOSの両方が対象）。該当しそうなのはUserDefaults（`CA92.1`。既存の`@AppStorage`と`UserDefaults`で既に該当）と、ファイルタイムスタンプ（`C617.1`。切り出しの期限削除で日時を読む場合）。TestFlightのビルドも同じアップロード経路を通るので対象になると考えられるが、TestFlightを名指しした記述は見つけていない。Xcodeからの直接インストールには関係しない。

## 6. 実機スパイク

実装に入る前に、使い捨てのコードで次を確かめる。結果で設計の分岐（D3・D6）が決まる。

| # | 確かめること | 合格の目安 | 不合格なら |
| --- | --- | --- | --- |
| S1 | 同じ階段パターンを経路F・A・Bで出す。(1) TVとAVRがHDR10入力と認識する (2) Fの応答がA・Bと一致する (3) `contentsHeadroom`を変えても応答が変わらない (4) フォーマット設定がSDRの時にHDRへ切り替わる条件 | (1)(2)が成立 | 出力をビデオ（経路A）にする。AもBと一致しなければB |
| S2 | 経路Fで60枚/秒の連番QRを10秒出し、`presentedTime`が毎フレーム入る。240 fps撮影で欠落・重複が検出されず、意図的に1枚抜いた時は検出される | すべて成立 | フレーム列だけ経路Aに替える、またはソース側の記録を集計値にする |
| S3 | Bayer RAWで露光時間を2倍・4倍にした時、黒レベルを引いたセンサー値が比例する（残差数%以内）。ブラケットの所要時間。1000 nits級の白が飽和しない最長露光 | 線形性が成立 | 線形性が出ない条件を無効扱いにする。HDR高輝度はND前提にする |
| S4 | 240 fps・手動露出で10秒撮れ、記録後のVision復号率が十分高い | 復号率95%以上 | 輝度面の直接保存に替える。タイルを大きく・多くして滞留を伸ばす |

S1は目視でも一次判定できる（TVの信号情報表示がHDRになるか。SDR白と、その数倍のヘッドルームの白が違う明るさに見えるか）。そのうえでカメラで比を取る。

## 7. まとめ

| 機能 | 見込み | 最大の不確かさ |
| --- | --- | --- |
| SDRパターン出力 | 可 | tvOSのフォーマット設定への依存 |
| HDR10パターン出力 | アプリ描画（経路F）で可の見込み。だめならビデオ（A → B） | コード値が保たれるか、メタデータを指定できないこと（S1） |
| SDR / HDRの書き分け | 同じMetalレイヤーの設定切替で可の見込み | 出力モード切替との関係（S1） |
| QRクリッピング検出 | 可の見込み | 低コントラストQRの統計の下限、短秒露光の帯（S3） |
| 実効フレームレート | 可の見込み | 240 fpsでの復号率（S4） |
| 相対輝度（画面内） | 可 | センサーの線形性（S3） |
| 相対輝度（画面と周辺） | 参考値として可 | 分光感度、周辺減光、フレア |
| HDR推奨値 | 信号領域の公称値として可 | トーンマッピングが滑らかな場合は「クリップ点なし」になる |
| 前後比較 | 可 | 撮影条件の再現 |
| ネイティブ完結（Webなし・サーバーなし） | 可 | iPhoneとTVのLAN直結（実装済み） |
| Dolby Vision / HDR10+ / 絶対輝度 / 色 | 不可（対象外） | — |
