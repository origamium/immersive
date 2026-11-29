# Display Lab: 実装プラン

実装担当向けの作業指示。この文書とリポジトリだけで着手できるように書いてある。背景と根拠は[設計書](design.md)・[実現可能性調査](feasibility.md)・[測定理論](measurement-theory.md)にあり、ここでは繰り返さない。食い違いがあればこの文書を優先し、食い違い自体を報告すること。

作成: 2026-11-27。改訂: 2026-11-29（Supabaseを撤去し、iPhoneとApple TVのLAN直結に変更。M4以降を書き直した）。ブランチ: `origamium/feat/display`。

## 0. 進め方

- マイルストーン（§5）を順に進める。**各マイルストーンの完了条件を満たしたら止まって報告する。** 次へ進むのは指示を受けてから。
- 実機（Apple TV・iPhone・TV・AVR）でしか確かめられないことがある。実装担当は実機を持たない。実機確認は**チェックポイント**として利用者に依頼する（§7）。シミュレーターやビルドの成功を、測定が成立した証拠として報告しない。
- コミットは指示があるまでしない。
- 分からないことを推測で埋めない。SDKの挙動はヘッダーと型チェックで確かめる。実機の挙動が必要なら、確かめる手順を書いて利用者に渡す。

## 1. 確定事項

| 項目 | 決定 |
| --- | --- |
| バックエンド | なし。iPhoneとApple TVはLANで直結する（`AcousticTransport`の`Link`、[architecture.md](../architecture.md)） |
| 入口 | iOSとtvOSのネイティブアプリだけで完結。Webには手を入れない |
| iOSの立場 | TVの画面のQRでペアリングした操作側。音響測定と同じ`LinkHub`を使う |
| tvOSの出力 | アプリ描画（`CAMetalLayer`＋`preferredDynamicRange`）を主にし、ビデオ出力（`AVSampleBufferDisplayLayer`）を切替先として両方実装する。どちらを既定にするかはチェックポイントAで決まる |
| 最低OS | iOS 27.0 / tvOS 27.0（アプリターゲット）。Swiftパッケージの`platforms`は下げたままでよい |
| 結果の保存 | iPhone内のJSONファイルだけ。書き出しは共有シート |
| 依存関係 | 追加しない。OS標準フレームワークだけ |

## 2. 守ること

### 2.1 触らないもの

- `src/`
- `native/Sources/AcousticMac/`、`native/Sources/DenonControl/`、`native/Sources/AcousticCore/`、`native/Vendor/`
- `native/iOS/AcousticIOSApp.swift`の`SitePickerView`・`MeasurementWebView`・`Coordinator`の中身。特に`requestMediaCapturePermissionFor`がマイク以外を拒否している挙動は変えない
- tvOSの既存の音響経路（`AVPlayer`による素材再生）の挙動
- `Link`の通信方式（PSK-TLS、フレーム形式、リース5秒）。変える必要が出たら先に相談する

既存コードの整理・改名・整形はしない。必要な分岐と追加だけ入れる。

### 2.2 書き方

- 新規ファイルは`native/iOS/AcousticIOSApp.swift`と同じ、普通に改行したSwiftで書く。詰めた書き方の既存ファイル（`ReceiverView.swift`など）を編集する時は、周囲に合わせる。
- UIは標準部品（`NavigationStack`・`Form`・`List`・`TabView`）で組む。独自の配色、装飾、注意書きの追加はしない。文言は日本語、既存画面の語調に合わせる。
- コメントは、コードから読み取れない理由だけを1行で。
- 測光や判定のロジックは必ず`DisplayCore`に置き、テストを付ける。アプリ側のファイルには、カメラ・描画・画面・通信だけを置く。

### 2.3 最初に基準を取る

何か変える前に次を実行し、結果（成功・失敗・スキップの件数と、失敗の内容）を記録する。以後、各マイルストーンの完了時に同じものを実行し、**基準から変わっていないこと**を確認する。

```sh
pnpm test
pnpm native:test
pnpm native:ios
pnpm build
```

既知の事情: `docs/acoustics.md`によれば、Denonのジャーナル再読込テスト1件がファイル保護オプション由来のEPERMで失敗することがある。全体lintにも既存の指摘が残っている。これらは直さない。基準として記録するだけ。

`pnpm test:e2e`はPlaywrightのブラウザーが要る。2026-11-29時点で、デスクトップの「records durable PCM」と、iPhone向けのサイドバー操作を含むテストは変更前から落ちる（[§9](#9-実装状況)）。

## 3. 既存コードの要点

### 3.1 iPhoneとTVの通信（`native/Sources/AcousticTransport/Link.swift`）

- `LinkServer`（TV）、`LinkClient`・`LinkBrowser`（iPhone）、`LinkPairing`（QRの中身）、`LinkPeers`（iPhoneがペアリングした相手）、`LinkLease`。
- 要求は`{id, op, body}`、応答は`{id, ok, result}`または`{id, ok: false, error}`。
- iPhone側の窓口は`native/iOS/Devices.swift`の`LinkHub.shared.request(endpoint, op, body)`。接続は必要な時に張り、切れたら次の要求で張り直す。

### 3.2 tvOSの受信（`native/AppleTV/AcousticTVApp.swift`）

`TVEndpoint.handle(op, body)`がすべての要求を受ける。

- `hello`: 能力。`capabilities.display`に`DisplayCapabilities`。
- `prepare`: `body.kind == "display"`なら`PreparePayload`をデコードして`PatternRun`を作り、全画面に出して準備が終わるまで待ち、`{ready: true, display: DisplayStatus}`を返す。それ以外は音響の素材再生。
- `start` / `renew` / `stop`: 表示中なら`PatternRun`を開始・延長・停止する。`stop`の応答に`ledger`。
- 0.1秒ごとの監視で、リース切れ（5秒）で止める。iPhoneとの接続が0になった時も止める。
- 音の再生中は表示の`prepare`を、表示中は音の`prepare`を拒否する。

### 3.4 プロジェクトファイル

- iOS: `native/iOS/AcousticIOS.xcodeproj/project.pbxproj`は手書き（ID `A1000…`）。ソースは1ファイル、パッケージ参照なし。
- tvOS: `native/generate-project.mjs`がプロジェクトを**上書き生成**する（ID `A0000…`）。ソースは1ファイル、`AcousticTransport`を参照。再生成するとXcodeで設定したSigning Teamが消える。
- `native/Package.swift`: `platforms: [.macOS(.v14), .tvOS(.v17)]`。iOSが無い。

## 4. 契約

両アプリの間で決めておくこと。型はすべて`DisplayCore`に`Codable`で定義し、両アプリが同じ定義を使う。

### 4.1 信号

- レベルは**10bitフルレンジのコード値 C（0〜1023）**で表す。非線形信号 E′ の量子化値。無彩色のみ（R = G = B = C）。
- `signal`は`sdr709`または`hdr10pq`。
- PQの式と既知点は[measurement-theory §2.1](measurement-theory.md)。`DisplayCore/Signal.swift`に`pqCode(nits:)`・`pqNits(code:)`・`narrowCode(_:)`（C → 狭域Y′のD）を置く。
- プローブの2値はCで3以上離す。

### 4.2 QR

- 生成は`CIFilter.qrCodeGenerator()`。出力画像は1モジュール1画素。`DisplayCore`に`qrMatrix(payload:correction:) -> [[Bool]]`を1つ置き、tvOSの描画とiOSの照合の両方がこれを使う（Core ImageはmacOSにもあるのでテストできる）。QR規格には手を入れない。
- クワイエットゾーンは4モジュール、明側のレベルで塗る。
- 描画はモジュール境界を画素境界に合わせ、補間しない。

| 種類 | ペイロード | 訂正 | 描く2値 |
| --- | --- | --- | --- |
| アンカー（四隅） | `IDL1:A:<session>:<step>:<corner>`（cornerは`TL` `TR` `BL` `BR`） | M | 中間調で十分なコントラスト。SDR: C 96 / 640。HDR: C 300 / 520（公称約9 / 100 cd/m²） |
| プローブ | `IDL1:P:<k>`（kはプログラム内の通し番号。セッションによらず固定） | H | ステップが指定する`dark` / `light` |
| フレームタイル | `IDL1:F:<session>:<n>`（nはフレーム番号） | M | アンカーと同じ2値 |

`<session>`はセッションIDの先頭8桁（16進）。ペイロードの組み立てと解析は`DisplayCore/Marker.swift`。

### 4.3 パターンプログラム

```swift
public struct PatternProgram: Codable, Equatable {
    public var version: Int            // 1
    public var id: String              // 例 "sdr-frames-60", "hdr10-clip-high-w10"
    public var signal: Signal          // sdr709 / hdr10pq
    public var refreshHz: Double       // 表示モード要求に使う。60 / 50 / 24 など
    public var session: String         // 8桁
    public var steps: [Step]
}
public enum Step: Codable, Equatable {
    case anchor(id: Int, dwellMs: Int)                                  // アンカーのみ。位置合わせ・待機
    case black(id: Int, dwellMs: Int)                                   // 全黒（アンカーも出さない）。床の測定
    case ladder(id: Int, dwellMs: Int, background: Int, window: Double, // window: 画面面積に対する割合 0〜1
                probe: Probe)                                           // Probe: k, dark, light
    case frames(id: Int, count: Int, tiles: Int, holdFrames: Int)       // 1リフレッシュに1タイル更新。holdFrames=1が通常。
                                                                        // 24fps素材の再現は refreshHz=24 か、holdFramesで表す
    case skipFrame(id: Int, at: Int)                                    // 検証用: framesの途中で1枚わざと抜く
}
```

制約（`validate()`で検査し、tvOSも受信時に検査する）:

- `dwellMs`は500〜15000。プログラム全体は300秒以下。
- コード値は0〜1023。`window`は0.01〜1。
- `frames.count`は1〜3600、`tiles`は2〜6。

テストごとの定義は`DisplayCore/Program.swift`に関数として置く（例: `Programs.sdrFrames(session:)`）。段数やレベルの初期値は[measurement-theory §4.5〜4.6, §5](measurement-theory.md)に従う。高輝度の階段は公称100〜10000 cd/m²を1/3段刻み程度、比 r = 1.10。

### 4.4 画面の配置（`DisplayCore/Layout.swift`）

正規化座標（左上原点、幅1・高さ1）で定義し、tvOSは描画に、iOSは射影後のサンプリングに使う。**同じ関数を両方が呼ぶ。**

- アンカー: 四隅、一辺は画面高さの0.22、余白は0.03。
- 階段のプローブ: 中央。`window`の面積を持つ正方形の中にQRを収める。ウィンドウの外は`background`。
- フレームタイル: 縦中央に横一列。一辺は画面高さの0.40、等間隔。フレームタイルのステップではアンカーを出さない（タイル自身がセッションと番号を運ぶ）。

これらの寸法は初期値。チェックポイントAの結果で変える可能性があるので、定数を1か所に集める。

### 4.5 `prepare`の本文と応答

payload:

```json
{ "kind": "display", "program": { ... }, "route": "metal" }
```

`route`は`metal`または`video`。省略時はTV側の既定。

ack（成功時）:

```json
{
  "ready": true,
  "display": {
    "route": "metal",
    "signal": "hdr10pq",
    "modeSwitch": "switched",
    "criteriaMatchingEnabled": true,
    "eligibleForHDRPlayback": true,
    "edrHeadroom": { "current": 1.0, "potential": 1.0 },
    "drawableSize": [3840, 2160],
    "maximumFramesPerSecond": 60,
    "systemVersion": "27.0",
    "matrices": { "IDL1:P:0": "<行ごとの0/1文字列を'/'で連結>" }
  }
}
```

`modeSwitch`は`switched` / `notNeeded` / `disabledByUser` / `timedOut`。失敗時は既存と同じ`{"ready": false, "error": "..."}`。

`start`のackは既存と同じ`{"playing": true}`。

`stop`のack:

```json
{ "stopped": true, "ledger": { "route": "metal", "framesPresented": 600,
  "presentedIntervalsMs": [16.7, 16.7, 33.3], "skipped": [], "videoDropped": null } }
```

`presentedIntervalsMs`は連続するフレームの実提示時刻の差（アプリ描画の場合）。長くなるので、公称周期から10%以上ずれたものだけ`{index, ms}`で持つ形にしてよい。ビデオ出力では`videoDropped`に`AVVideoPerformanceMetrics.numberOfDroppedFrames`を入れる。

### 4.6 `capabilities.display`（`hello`の応答）

既存の`caps`辞書に`"display"`キーを足す: `{ "version": 1, "routes": ["metal","video"], "eligibleForHDRPlayback": Bool, "criteriaMatchingEnabled": Bool, "maximumFramesPerSecond": Int, "systemVersion": String }`。iOSはこのキーがあるTVだけを選択肢に出す。

### 4.7 観測値と結果

観測値（iOSの撮影部が作り、`DisplayCore`が受け取る）:

```swift
public struct PatchObservation: Codable {     // 1ステップ・1露出ぶん
    public var step: Int
    public var exposureSeconds: Double, iso: Double
    public var meanLight: Double, meanDark: Double       // 黒レベル減算後、(W−B)で正規化した線形値
    public var sdLight: Double, sdDark: Double
    public var countLight: Int, countDark: Int
    public var saturatedFraction: Double
    public var decoded: Bool                              // Visionでプローブが復号できたか
    public var banding: Double                            // 行方向の周期成分の強さ（0で無し）
}
public struct RegionObservation: Codable {    // 相対輝度用
    public var step: Int, region: String                  // "white" "black" "surround"
    public var exposureSeconds: Double, iso: Double
    public var mean: Double, sd: Double, count: Int, saturatedFraction: Double
}
public struct FrameObservation: Codable {     // 1カメラフレームぶん
    public var time: Double                               // 秒。カメラ自身の時計
    public var maxCounter: Int?                           // 読めたタイルの最大番号。読めなければnil
    public var decodedTiles: Int
}
```

還元（`DisplayCore/Reduce.swift`）。定義としきい値は[measurement-theory §3〜§7](measurement-theory.md)の通り:

- ステップごとに「飽和していない中で最も信号が大きい露出」を選ぶ。飽和は`saturatedFraction > 0.01`。
- ρ、d′、g を計算。d′ < 3 は「判定不能」。
- ニー: g < 0.8 になる最小のレベル。クリップ点: g < 0.1 で以降戻らない最小のレベル。無ければ「クリップ点なし」。
- 最暗識別レベル: d′ ≥ 3 の最小レベル。
- フレーム列: 初出時刻 T_n、回帰による実効レート、ΔTをカメラフレーム数で数えた分布、落ち・重複の数、復号不能率。
- 品質: 測光の結果は最大でも`relative`。線形性不合格・飽和・アンカー不安定・帯が強い場合は`invalid`と理由。
- 推奨値: 条件がすべて揃った時だけ。

しきい値は名前付き定数にまとめる（チェックポイントの結果で調整する）。

結果の型は[design §5.1](design.md)。JSONのキーは音響の`AnalysisResult`と同じ流儀（`schemaVersion`・`id`・`sessionId`・`createdAt`・`version`・`context`・`quality`）。日付はISO 8601。

### 4.8 測定の進行（iOS）

```
位置合わせ:
  LinkHub.request(tv, "prepare", {kind:"display", program: アンカーのみ・長め, route})
  LinkHub.request(tv, "start")
  renewを1秒ごと
  カメラ: アンカー4つを検出 → 焦点・ホワイトバランスを固定 → 利用者が「この構図で測定」
  LinkHub.request(tv, "stop")
測定:
  prepare{program} → 応答のdisplayをcontext.tvに保存
  カメラ: アンカーを再確認（数秒以内）
  start
  renewを1秒ごと。失敗したら中断
  撮影（各撮影の前後でステップ番号を確認）
  stop → 応答のledgerを保存
  還元 → DisplayResultを保存
```

音響の`src/acoustics/measurement.ts`と同じ順序・同じリース。失敗・中断時は必ず`stop`を出す。位置合わせプログラムは300秒上限に収め、足りなければ同じ手順をやり直す。

### 4.9 ファイル（iPhone）

```
Application Support/DisplayLab/
  results/<uuid>.json          DisplayResult
  comparisons/<uuid>.json      前後比較
  captures/<sessionId>/…       画面領域の切り出し（既定で保持）。全体画像は保存しない
  setup.json                   機材・条件の申告
```

`completeFileProtection`で書き、ディレクトリに`isExcludedFromBackup`を立てる。ペアリングの鍵はKeychain（`LinkPeers`）。

## 5. マイルストーン

### M0 — 基盤

1. §2.3の基準を取る。
2. `native/Package.swift`: `platforms`に`.iOS(.v17)`を追加。`DisplayCore`ターゲット（依存なし）、`DisplayCoreTests`、`.library(name: "DisplayCore", …)`を追加。
3. `native/Sources/DisplayCore/`に空でない最小のファイル（`Signal.swift`の`pqCode`）と、そのテスト1件を置く。
4. `native/generate-project.mjs`: ソース`DisplayPatterns.swift`と製品`DisplayCore`を追加。`TVOS_DEPLOYMENT_TARGET = 27.0`。環境変数`DEVELOPMENT_TEAM`があれば`DEVELOPMENT_TEAM`設定を出力する（再生成のたびにTeamが消える問題への手当て。無ければ今まで通り）。空の`DisplayPatterns.swift`を置いて`pnpm native:tv`で再生成する。
5. iOSの`project.pbxproj`: ローカルパッケージ参照（`relativePath = ..`）、製品`AcousticTransport`と`DisplayCore`、ソース`DisplayLab.swift`と`DisplayCapture.swift`（最小の中身で置く）、`IPHONEOS_DEPLOYMENT_TARGET = 27.0`。tvOS側の生成スクリプトが出すパッケージ参照の書き方を手本にする。
6. `native/iOS/Info.plist`に`NSCameraUsageDescription`。

完了条件: `swift build --package-path native`、`pnpm native:test`、`pnpm native:ios`、tvOSのシミュレーター向けビルド（`xcodebuild -project native/AppleTV/AcousticTV.xcodeproj -scheme AcousticTV -sdk appletvsimulator CODE_SIGNING_ALLOWED=NO build`。スキームが無ければ`-target`）がすべて通る。§2.3の基準が変わっていない。画面の見た目はまだ変わらない。

報告に含めること: tvOSプロジェクトを再生成したので、**実機に入れる前にSigning Teamの再設定が要る**（または`DEVELOPMENT_TEAM`を指定して再生成）こと。

### M1 — `DisplayCore`

`Signal` / `Marker` / `Program`（型・検査・テストごとの定義）/ `Layout` / `QR`（`qrMatrix`）/ `Homography`（4点対応の射影変換。8元連立を解く）/ `Reduce` / `Result`を実装し、[roadmap §3.1](roadmap.md)のテストを書く。

完了条件: `pnpm native:test`で新しいテストがすべて通り、既存分は基準通り。合成データで、完全追従・ハードクリップ・なだらかな圧縮・判定不能・飽和・60.00 / 59.94・落ち1枚・重複1枚・3:2 が期待通りに判定される。

### M2 — tvOSの描画と出力確認画面

`native/AppleTV/DisplayPatterns.swift`:

- `PatternRenderer`（プロトコルは作らず、`route`で分岐する1つの型でよい）。
  - **metal**: `CAMetalLayer`を持つ`UIView`を`UIViewRepresentable`で包む。`pixelFormat = .bgr10a2Unorm`、`drawableSize`は画面のネイティブ解像度。SDR: `colorspace`はBT.709、`preferredDynamicRange = .standard`。HDR: `colorspace`は`itur_2100_PQ`、`preferredDynamicRange = .high`、`contentsHeadroom`を設定、`toneMapMode = .never`。フラグメントシェーダーは受け取ったコード値/1023をそのまま出力する。矩形（頂点色）で十分で、テクスチャは不要。`CAMetalDisplayLink`で駆動し、`addPresentedHandler`で`presentedTime`を記録する。
  - **video**: `AVSampleBufferDisplayLayer`。`kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange`のバッファにY′（`narrowCode`）とCb = Cr = 512を書く。色のタグ（原色・伝達特性・行列）を付ける。静止ステップはバッファを1枚作って使い回す。フレーム列は書き換わるタイルの領域だけ更新する。まず1920×1080で実装する。
- 表示モード: `AVDisplayCriteria(refreshRate:formatDescription:)`を、PQまたは709のタグを付けたフォーマット記述から作って`avDisplayManager.preferredDisplayCriteria`に設定し、切替終了通知（または`isDisplayModeSwitchInProgress`がfalse）を最大10秒待つ。終了時は`nil`に戻す。
- プログラムの進行: ステップを滞留時間どおりに進める。`frames`は1リフレッシュに1タイル。レジャーを作る。
- **出力確認画面**: `TVView`に「出力確認」ボタンを足し、リモコンだけで`route`・`signal`・プログラムを選んで走らせられる画面を出す。iPhone不要。セッションは固定値`00000000`。選べるプログラム: アンカーのみ、SDR白と黒、PQの階段（ウィンドウ10%）、`contentsHeadroom`違い（2 / 8 / 49）の同一階段、フレーム列60、フレーム列（1枚抜き）。実行中は通常UIを隠して全画面。メニューボタンで止まる。画面の隅に何も重ねない（現在の経路や設定は、開始前の画面と終了後の画面に出す）。
- 起動引数`-displayCheck <programId>:<route>`で、出力確認のプログラムを直接開始できるようにする（シミュレーターでリモコン操作なしに確認するため。数行で済ませる）。

完了条件: tvOSシミュレーターで全プログラムを両経路で走らせ、例外が出ない（`xcrun simctl launch`に上の起動引数を渡し、`xcrun simctl io <device> screenshot`でアンカーとQRが描かれていることを確認する）。SDRのスクリーンショット上のQRをMac上で復号でき、モジュール行列が`qrMatrix`と一致する。

注意: シミュレーターはHDR表示ではない（EDRヘッドルームは常に1.0、`eligibleForHDRPlayback`はfalse）。HDRの描画は「例外なく通る」ことしか確かめられない。

### M3 — iOSのカメラと確認画面

`native/iOS/DisplayCapture.swift`:

- カメラ選択: `builtInWideAngleCamera`（背面）を明示的に使う。仮想マルチカメラは使わない。
- 共通の固定: 焦点（アンカー検出後に`setFocusModeLocked`）、ホワイトバランス（`setWhiteBalanceModeLocked`）、`automaticallyAdjustsVideoHDREnabled = false`、`isVideoHDREnabled = false`、手ぶれ補正オフ、ズーム1。
- **静止モード**: `AVCapturePhotoOutput`。`availableRawPhotoPixelFormatTypes`から`isBayerRAWPixelFormat`のものを選ぶ。`AVCapturePhotoBracketSettings(rawPixelFormatType:processedFormat:nil,bracketedSettings:)`に`AVCaptureManualExposureBracketedStillImageSettings`を渡す。枚数は`maxBracketedCapturePhotoCount`まで。`photo.pixelBuffer`からBayer値を読み、画素形式からCFA配列を判定して緑画素を取り出す。露出の実値は`photo.metadata`のEXIFから読む。
- RAWフレームごとの処理: 2×2にまとめた輝度画像（8bitへ伸長）を作ってVisionでQRを検出 → アンカー4つから射影変換 → `Layout`の座標でプローブのモジュール中央部と各領域をサンプリング → `PatchObservation` / `RegionObservation`。同じブラケット内でアンカーが読めない露出は、同じブラケットの最も読めた露出の射影を使う。
- 黒レベルと飽和レベル: まず`photo.metadata`のDNG関連の値を探す。無ければダークフレーム（レンズを覆って撮る手順）と、意図的に飽和させたフレームから実測する。
- **高速度モード**: 240 fpsを含む`activeFormat`を選び、フレーム周期を固定、露光は1/480秒以下。`AVCaptureMovieFileOutput`で一時ファイルへ記録し、`AVAssetReader`でフレームを取り出してVisionで復号 → `FrameObservation`。記録ファイルは解析後に消す。
- 中断: セッションの割り込み、バックグラウンド移行、`systemPressureState`が`.serious`以上。
- 保存: 射影補正した画面領域の切り出しだけを`captures/`に書く（§4.9）。

**カメラ確認画面**（「ディスプレイ」タブ内。TVとの通信不要。Apple TVの出力確認画面と組で使う）:

- 能力の一覧: RAWの可否、ブラケット最大枚数、240 fpsフォーマットの有無と解像度、露光・ISOの範囲。
- 線形性検査: 同じ画面を t・2t・4t で撮り、白パッチの線形値の比と残差を表示。
- 階段の読み取り: Apple TVの「PQの階段」「`contentsHeadroom`違い」を撮り、ステップごとの ρ・d′・g と復号成否を表にする。経路（metal / video）は利用者が画面で選んで記録する。
- フレーム列の読み取り: 10秒撮って、実効レート、周期の分布、落ち・重複、復号率を表示。
- 結果はJSONで書き出せる（共有シート）。チェックポイントAの記録に使う。

`native/iOS/AcousticIOSApp.swift`: ルートを`TabView`にし、「音響」（既存の`SitePickerView`）と「ディスプレイ」を並べる。既存の`SitePickerView`以下は変更しない。

完了条件: `pnpm native:ios`が通る。iOSシミュレーターでアプリが起動し、「音響」タブが従来どおり表示される。「ディスプレイ」タブはカメラ無しでも落ちない（カメラが無い旨を標準の表示で出す）。還元部分は合成Bayerバッファと合成フレーム列のテストで通っている（M1のテスト）。シミュレーターの画面を操作する手段が無くて確かめられなかった項目は、未確認と明記して報告する。

### チェックポイントA（利用者・実機・通信不要）

§7の手順書を渡して、S1〜S4を実施してもらう。結果を`docs/display-lab/spike-results.md`に記録する（記録するのは実装担当、測るのは利用者）。ここで決まること:

- tvOSの既定の経路（metal / video）。metalがvideoと一致しなければvideoを既定にし、metalは出力確認画面にだけ残す。
- レイアウトの寸法、タイル数、しきい値、NDの要否。

結果を受けて定数とプログラム定義を直す。

### M4 — TV連携とSDRフレーム列

通信・ペアリング・TV側の`prepare`（表示）は2026-11-29に実装済み。残りはiPhone側の測定画面。

- iOS「準備」画面: 機材・条件の申告（[design §5.2](design.md)）。画質モードとtvOSのフォーマット設定が「未確認」なら測定を始めない。TVは`LinkHub.shared.endpoints`のペアリング済みのものから選ぶ。`hello`の`capabilities.display`が無いTVは選択肢に出さない。
- iOS「測定」: §4.8の進行。まずフレーム列（SDR）だけ。
- iOS「結果」: 一覧と詳細（実効レート、周期の分布のグラフ、品質と理由、条件）。JSON書き出し。

完了条件:

- `pnpm native:test`が通る。§2.3の基準が変わっていない。
- tvOSシミュレーターとiOSシミュレーター（同じMac上なのでBonjourで見える）でペアリングし、iPhoneからの`prepare → start → renew → stop`でパターンが出て消え、応答とレジャーが返る。`renew`を止めると5秒程度でパターンが消える。音響の`prepare`（素材付き）の挙動が変わらない。シミュレーターの画面を操作できなければ、その部分は未確認と明記する。カメラが無いので撮影以降はどのみち通らない。

### チェックポイントB（利用者・実機）

実機でペアリングからフレーム列の結果表示までを通してもらう（§7）。

### M5 — SDRの測光

- プログラム: SDRの白側・黒側の階段、全黒、相対輝度（基準白・全黒・周辺）。
- iOS「測定」に各テストを追加。測定の先頭で線形性検査と床の測定を行う。
- iOS「結果」: 階段応答のグラフ（公称レベル対 g）、ニー・クリップ点・最暗識別レベル、相対輝度、品質と理由。

完了条件: 合成データのテストが通る。実機の確認項目（[roadmap §3.5](roadmap.md)の5と6）を手順書として渡す。

### M6 — HDR10

- プログラム: HDRの高輝度階段（ウィンドウ10%と全面）、暗部階段。
- tvOS: チェックポイントAで決まった経路でHDRを出す。`prepare`のackに表示モード切替の結果を入れる。切替できなかった場合（利用者設定で無効・タイムアウト）は`ready:true`のまま`modeSwitch`で知らせ、iOS側が測定を始める前に利用者へ示して結果にも記録する。
- iOS: 短秒露光の複数枚平均、帯の検出。推奨値の表示（ゲート付き）。

完了条件: 合成データのテストが通る。実機の確認項目を手順書として渡す。

### M7 — 比較・文書

- 前後比較の保存と表示。条件差の一覧。繰り返しの平均と標準偏差。CSV書き出し。
- README・`docs/architecture.md`・`docs/app-responsibilities.md`への追記。`docs/display-lab/acceptance.md`（実機の受け入れ手順）。

完了条件: §2.3の基準が（追加分を除いて）変わっていない。

## 6. SDKの落とし穴

調査で実際に踏んだもの、確かめたもの。Xcode 27.0、tvOS 27.0 / iOS 27.0 SDK。

- `CAMetalLayer.wantsExtendedDynamicRangeContent`、`edrMetadata`、`CAEDRMetadata`は**tvOSで使えない**（コンパイルエラー）。HDRは`preferredDynamicRange`・`contentsHeadroom`・`toneMapMode`で指定する。
- `pixelFormat = .bgr10_xr`はtvOSシミュレーターで「unsupported extended range format」の例外になる。`.bgr10a2Unorm`を使う。
- `UIWindow.avDisplayManager`はAVKitのカテゴリ。AVKitが実際にリンクされていないと実行時に「unrecognized selector」で落ちる。既存のtvOSアプリは`VideoPlayer`を使っているのでリンクされているが、その参照を消すと落ちるようになる。
- `AVSampleBufferVideoRenderer.enqueue(_:)`と`status` / `error`はtvOS 27で非推奨。新しい形は`AVSampleBufferRenderSynchronizer.sampleBufferReceiver(adding:)`で得たレシーバーの`enqueue` / `enqueueImmediately`。宣言は`…/AppleTVOS27.0.sdk/usr/lib/swift/AVFoundation.swiftmodule/arm64e-apple-tvos.swiftinterface`にある。新しい形で書く。うまく行かなければ非推奨のほうで動かし、その旨を報告する。
- `AVSampleBufferVideoRenderer`のフレーム統計は集計値だけ。フレームごとの提示時刻は取れない。
- `MTLDrawable.presentedTime` / `addPresentedHandler`はtvOSで型は通るが、実機で値が入るかは未確認。0が返る場合に備え、`CAMetalDisplayLink`の`targetPresentationTimestamp`も併せて記録する。
- 高フレームレートはセッションプリセットでは選べない。`activeFormat`を直接設定する。
- 手動露出の設定がフレーム周期を変えることがある。設定後に`activeVideoMinFrameDuration`と`exposureDuration`を読み直す。
- Bayer RAWは単眼カメラの`AVCaptureDevice`だけ。仮想マルチカメラは手動露出ブラケットにも非対応。
- `isGlobalToneMappingEnabled`は画素ごとの差を無くすだけで、カーブ自体はシーンで動く。**処理済みの動画フレームを測光に使わない。**
- 240 fpsはiPhone 17 Proの仕様上メインカメラだけ。
- シミュレーター: カメラ無し、EDRヘッドルーム1.0、`eligibleForHDRPlayback`と`isDisplayCriteriaMatchingEnabled`はfalse、最大60 fps。
- tvOSシミュレーターでのアプリ起動と標準出力の取得は`xcrun simctl launch --console-pty <device> <bundle id>`でできる。

## 7. 利用者に依頼すること

実装担当は、各チェックポイントの前に、下の内容を手順書（番号付き・1ステップ1操作）として書いて渡す。

### チェックポイントA

前提: tvOSとiOSのアプリをXcodeから実機に入れる（Signing Teamの設定が要る）。iPhoneとTVの通信も不要。iPhoneは三脚などで固定する。

1. tvOSの設定を記録: フォーマット、ダイナミックレンジに合わせる、フレームレートに合わせる。推奨は「4K SDR・両方オン」。
2. **S1**: 出力確認画面でPQの階段を metal → video の順に出す。それぞれ (a) TVとAVRの信号情報表示がHDRになるか (b) カメラ確認画面で階段を読み取り、g の並びが一致するか (c) `contentsHeadroom`違いで結果が変わるか。フォーマットを「4K HDR」にした場合も一度見る。
3. **S2**: フレーム列60と、1枚抜きを metal で出して読み取る。抜きが検出されるか。終了後の画面に出るレジャーで`presentedTime`が入っているか。
4. **S3**: カメラ確認画面の能力一覧と線形性検査。SDR白と、PQ 1000 cd/m²相当の白が飽和しない最長露光。
5. **S4**: 240 fpsでの復号率。足りなければカメラを近づけた時の値も。
6. 書き出したJSONを渡す。

### チェックポイントB

1. Apple TVで「受信を開始」し、iPhoneアプリの「機器」でTVの画面のQRを読み取ってペアリングする。
2. フレーム列の測定を通す。リース切れでパターンが消えることも確認する（測定中にiPhoneを機内モードにする）。

## 8. 範囲外

- Webの入口、Dolby Vision、HDR10+、絶対輝度、色。
- 事前エンコード素材（HEVC）による出力。metalとvideoが食い違った時に初めて検討する。その判断は利用者に戻す。
- 新しい端末種別。
- プライバシーマニフェスト（配布する段階で別途）。

## 9. 実装状況

### 2026-11-29 Supabaseの撤去

- iPhoneとApple TVの通信をLAN直結（`Link`）に置き換えた。TVの`prepare`は表示（Display Lab）と音響の素材再生の両方を受ける。
- iPhoneアプリに「機器」タブ（TVのペアリング、AVR接続）を追加。音響のWeb画面はブリッジ経由でTV・素材・AVRを使う。
- 事前共有鍵TLSでの往復と、別の鍵での拒否を`AcousticTransportTests`で確認。
- tvOSシミュレーター（起動引数`-receive`で受信開始）に対し、Mac上の検証ツールがiPhone役で接続し、TVの画面のQRから鍵を読み取って、Bonjourでの発見、`hello`、別の鍵の拒否、素材送信（誤ったハッシュの拒否）、表示の`prepare → start → renew → stop`とレジャー、延長が止まった時の停止、切断時の停止を確認した。最初の実行では、正しい鍵の接続が開いている間に別の鍵の接続が通ってしまった（TLSのセッション再開）。再開を両側で無効にして解消した。この現象はlocalhost直結の単体テストでは再現しない。
- シミュレーター用には署名付きビルドが要る（署名なしだとKeychainを使えず、鍵を保存できない）。
- E2E: 変更前から落ちているテストがある（デスクトップ1件＝存在しないボタンを待つ、iPhone向け＝サイドバーのボタンが操作可能にならない）。AVRのE2Eは模擬ブリッジで動くようになり、デスクトップで通過。

### 2026-11-27

M0〜M3まで実装。チェックポイントAの手順は[checkpoint-a.md](checkpoint-a.md)。M4以降は未着手。

### 確認できたこと

- `pnpm test` 52件・`pnpm build`: 変更前と同じく成功。
- `pnpm native:test`: `DisplayCoreTests` 29件が成功。既存分は変更前と同じ（Denonのジャーナル再読込テスト1件がEPERMで失敗するのも同じ）。
- `pnpm native:ios`、tvOSのシミュレーター向け・実機向けビルド（署名なし）: 成功。
- tvOSシミュレーター（26.5。27のランタイムが無いため最低OSを上書きしたビルド）で、出力確認の「SDRの白と黒」「PQの階段」「フレーム列」「フレーム列（1枚抜き）」をアプリ描画・ビデオ出力の両方で実行。スクリーンショットからアンカー4つ・プローブ・フレームタイルをMacのVisionで復号でき、モジュールの並びは`QR.matrix`と全件一致。1枚抜きは両経路とも最後まで走り、記録に抜いた番号（300）が残った。
- iOSシミュレーター（26.5、同上）で起動し、「音響」タブが従来どおり表示されることを確認。

### 確認できていないこと

- 実機での出力（HDR10として出るか、コード値が保たれるか、60 Hzで回るか）。シミュレーターはSDR表示で、HDRの描画は例外なく通ることしか分からない。
- tvOSの提示時刻（`addPresentedHandler`）。シミュレーター用SDKにはAPI自体が無いので、実機ビルドだけで使っている。
- iOSの「ディスプレイ」タブ以降の画面。Macの画面がロックされていてシミュレーターを操作できなかった。カメラ部分はシミュレーターでは動かない。

### プランからの変更

- `Step.skipFrame`は作らず、`Step.frames`に`skip: [Int]`を持たせた。抜く処理はフレーム列の中の出来事なので、別ステップにすると時間の扱いが二重になる。
- 高輝度の判定で「判定不能」にする条件を、測ったd′ではなく「表示が信号に追従していたら出るはずの差がカメラの雑音から見分けられるか」（`meanDark × (r − 1) / σ ≥ 3`）にした。クリップしていればd′は0近くになるので、測ったd′で判定すると、クリップを判定不能と取り違える。
- SDRのアプリ描画は`colorspace = nil`（色合わせなし）にした。BT.709を指定するとディスプレイ側の色空間への変換でコード値が変わり得るため。
- ビデオ出力は、tvOS 27で非推奨になった`sampleBufferRenderer.enqueue`で実装した。新しい受け手のAPIは`CMReadySampleBuffer`などの新しい型が前提で、実機確認の前に入れるには不確かな部分が多い。動作に問題が出たら置き換える。
- ラスタ処理と頂点生成は`DisplayCore/Raster.swift`に置いた。`DisplayCore`はDebugでも`-O`で最適化する（RAWの集計がDebugビルドだと遅すぎるため。`unsafeFlags`はローカルパッケージなので使える）。
- iOSの`Info.plist`に`CFBundleExecutable`が無く、アプリがインストールできない状態だったので追加した（Display Lab以前からの不具合）。
- `pnpm native:ios`を`-target`から`-scheme`指定に変えた。パッケージの製品に依存すると`-target`指定ではモジュールを解決できない。
- iOSプロジェクトの`Package.resolved`は、tvOSのものと同じ固定にそろえた。
- 出力確認の終了時、記録（レジャー）のJSONをXcodeのコンソールにも出す。
