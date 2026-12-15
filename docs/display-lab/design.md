# Display Lab: 設計書

状態: **レビュー待ち（実装未着手）**。2026-11-27時点のリポジトリ（`0a70d86`）とXcode 27.0 SDKの調査に基づく。

改訂（2026-11-29）: Supabaseを撤去した。iPhoneとApple TVはLANで直結し（[architecture.md](../architecture.md)）、結果はiPhoneの中だけに置く。D1・D2はこれで確定。

改訂（2026-11-27）: Webの入口を外し、**iOSとtvOSのネイティブアプリだけで完結**する構成にした。HDR出力はアプリ描画（Metal）を第一候補にし、成立しなければビデオ出力へ切り替える。対象は最新環境（tvOS 27のApple TV 4K〈A19〉、iOS 27のiPhone 17 Pro Max）。

関連文書: [実現可能性調査](feasibility.md) · [測定理論](measurement-theory.md) · [実装ロードマップとテスト計画](roadmap.md) · [実装プラン](implementation-plan.md)

## 1. 目的と範囲

Apple TV → HDMI → AVR → ディスプレイの映像経路全体をブラックボックスとして、tvOSが出したテストパターンをiPhoneのカメラで光学的に測る。機器の申告スペックではなく実際に出た光を見る、という点は既存の音響測定と同じ。

対象:

- tvOSによるSDR / HDR10テストパターン出力
- QRコードを使った高輝度・暗部のクリッピング検出
- 複数QRの順次更新による実効フレームレート測定
- ディスプレイと周辺環境の相対輝度
- HDRキャリブレーション推奨値（信号領域の公称値）
- 設定変更前後の比較

対象外（この版では作らない）:

- Webの入口（測定の操作も結果の閲覧もiOSアプリ内で行う。Web側は後日）
- 絶対輝度（cd/m²）、色度・色域、HDR規格適合の判定
- Dolby Vision / HDR10+ のパターン生成（動的メタデータの生成手段を持たない）
- TVやAVRの設定の自動書き換え（音響側の「自動でAVR設定を書き換えない」と同じ方針）
- カメラ画像・結果の外部保存（外部のサーバーは使わない）

## 2. レビューで決めたい点

D1（LAN直結）・D2（iPhone内に保存）・D5（最新OSを対象にする）は確定。残りは推奨案を前提に[実装プラン](implementation-plan.md)を書いてある。

| # | 論点 | 推奨 | 代替と理由 |
| --- | --- | --- | --- |
| D1 | iOSとtvOSの間の制御経路（**確定・実装済み**） | LAN直結。Bonjourで見つけ、TVの画面のQRで受け取った鍵の事前共有TLSで話す。音響の素材再生と同じ経路・同じリース | （旧案）Supabaseのセッション・コマンド。2026-11-29に撤去 |
| D2 | 結果の保存先（**確定**） | iPhone内のJSONファイルだけ。書き出しは共有シートで | （旧案）`analysis_results`へ同期。撤去 |
| D3 | tvOSの出力方式 | アプリ描画: `CAMetalLayer`＋`preferredDynamicRange`（経路F）。SDRもHDRも同じ描画器 | 実機スパイクS1で不成立なら、ビデオ出力: `AVSampleBufferDisplayLayer`（経路A）→ 事前エンコードHEVC（経路B）の順。[feasibility §2](feasibility.md) |
| D4 | カメラ原画像の保持 | 画面領域の切り出しだけ端末内に保持、全体画像は既定で保存しない | 音響の「原音は残す」に合わせて全RAWを保持。部屋が写るので既定にはしない。§7 |
| D5 | 最低OS | iOS 27.0 / tvOS 27.0へ引き上げる | 17.0のまま、Display Labだけ`@available`で囲む。必要なAPIはtvOS 26.0以降で、検証できる実機は27だけ。古いOSを対象に残しても確かめようがない |
| D6 | NDフィルター | 必須にしない。HDR高輝度は短秒露光＋複数枚平均で測り、帯状ノイズが出たら結果を無効にする | ND前提にすると露光を表示周期の整数倍にできて安定するが、機材が増える。スパイクS3で判断 |

## 3. 既存アーキテクチャとの対応

音響測定の構成要素は、ほぼそのまま映像に読み替えられる。

| 音響（既存） | 映像（Display Lab） | 再利用の形 |
| --- | --- | --- |
| tvOSが検証済み素材を`AVPlayer`で再生 | tvOSがパターンプログラムを描画 | 同じ`TVEndpoint`のコマンドループに分岐を足す |
| iOSアプリがPCMを収録 | iOSアプリがカメラで撮影 | 同じアプリにネイティブ画面を足す |
| 前後の音響マーカー（チャープ） | 各パターンに載せるアンカーQR | 端末間の時計同期に頼らない、という同じ考え方 |
| 暗騒音測定 | ダークフレーム・全黒パターン | 測定系の床を先に測る |
| `prepare → armed → start → lease更新 → stop` | 同じ | RPCをそのまま使う |
| 再生リース5秒（切れたら停止） | 同じ。切れたらパターンを消す | 明るい静止パターンの放置（焼き付き）防止にそのまま効く |
| AVR観測の前後記録 | AVRのHDMI入出力信号（`get_video_info`）の前後記録 | 既存の`avr_observations`を読むだけ |
| 未校正マイク → `relative` | 未校正カメラ → `relative` | 同じ3段階の品質区分 |
| PEQ候補（条件が揃った時だけ） | HDR推奨値（条件が揃った時だけ） | 同じゲート方式 |
| 前後比較＋仮説＋メモ | 同じ | 同じ項目構成 |

### 3.1 再利用するもの（変更なし）

- **LAN直結**（`AcousticTransport`の`Link`）: ペアリング、`prepare` / `start` / `renew` / `stop`、5秒のリース。音響の素材再生と共用。
- **tvOS**: `TVEndpoint`のリース監視・0.1秒ウォッチドッグ・状態変化での停止。
- **Mac**: 変更なし。AVR観測は既に`get_video_info`を取得している（`native/Sources/DenonControl/State.swift:70`）。
- **Web**: 変更なし。

### 3.2 小さく変更するもの

| 場所 | 変更 |
| --- | --- |
| `native/AppleTV/AcousticTVApp.swift` | `prepare`/`start`/`stop`で`kind == "display"`を分岐。全画面パターン表示。`hello`の能力に`display`を追加（実装済み） |
| `native/generate-project.mjs` | 追加ソースと`DisplayCore`をプロジェクトに含める。最低OS（§8.3の注意あり） |
| `native/iOS/AcousticIOSApp.swift` | ルートをタブにする（音響＝既存のWebView、ディスプレイ、機器）。既存の`SitePickerView`以下は触らない |
| `native/iOS/Info.plist` | `NSCameraUsageDescription` |
| `native/iOS/AcousticIOS.xcodeproj` | ソース追加、ローカルパッケージ（`AcousticTransport`・`DisplayCore`）の参照、最低OS |
| `native/Package.swift` | `DisplayCore`ターゲットとテスト、`platforms`にiOSを追加 |

### 3.3 新しく作るもの

```
native/Sources/DisplayCore/        純粋ロジック（macOS / tvOS / iOS共通、swift test対象）
  Signal.swift        PQ・BT.709のコード値計算
  Program.swift       パターンプログラム（Codable）とテストごとの定義
  Marker.swift        QRペイロードの符号化・復号
  Reduce.swift        Bayerパッチ統計、g・d′、クリップ点、フレーム列の初出時刻と周期
  Result.swift        DisplayContext / DisplayResult、品質判定、推奨値
native/Tests/DisplayCoreTests/
native/AppleTV/DisplayPatterns.swift   パターン描画
native/iOS/DisplayLab.swift            画面（接続・準備・測定・結果・比較）と測定の進行
native/iOS/DisplayCapture.swift        カメラ制御・撮影・画素から観測値への還元
```

追加する依存関係はない。QR生成はCore Image（`CIQRCodeGenerator`）、復号はVision、撮影はAVFoundation、描画はMetal、グラフはSwift Charts。すべてOS標準。

## 4. 動作の流れ

### 4.1 役割

| 担当 | やること | やらないこと |
| --- | --- | --- |
| iOSアプリ | TVのペアリング、TVへの指示、リース更新、撮影、解析、保存、比較、AVRの状態取得 | 画像を外へ出さない |
| tvOSアプリ | パターン描画、表示モード要求、自分が出したフレームの記録 | 測定結果を持たない |
| Web | 何もしない（この版では） | — |

TVを動かすので、iPhoneとTVのペアリング（TVの画面のQRを読み取る）は前提になる。ペアリングと接続は「機器」タブで行い、音響測定と共用する。

### 4.2 シーケンス

```
iOSアプリ                                   tvOSアプリ
 │ prepare{kind:display, program, route} ──▶ 表示モード要求・全画面・準備
 │ ◀── {ready, display{…}} ─────────────────┘
 │ アンカー検出・焦点/WB/露出固定
 │ start ──────────────────────────────────▶ プログラム実行（各ステップにアンカーQR）
 │ renew（1秒ごと） ─────────────────────────▶ 5秒来なければ消灯。接続が切れても消灯
 │ 撮影 → 観測値
 │ stop ───────────────────────────────────▶ 停止・{ledger}
 │ 解析 → DisplayResult → 端末内に保存
```

リース更新はネイティブのタスクで行う。撮影中もカメラを全画面で出せる。

### 4.3 位置合わせ

表示の`prepare`は、`start`までの時間を制限しない（接続が切れれば消える）。カメラをTVに向けて構図を決める時間はいくらでも取れる。それでも位置合わせと測定は分ける。

1. **位置合わせ**: アンカーだけのプログラムを`prepare → start`し、リースを更新し続ける。利用者が構図を決め、アプリがアンカー4つを検出して焦点・ホワイトバランスを固定したら`stop`。
2. **測定**: `prepare`の応答の後、アンカーを再確認（数秒）してから`start`。

### 4.4 光学同期

TVとiPhoneの時計は合わせない。各ステップの画面にアンカーQR（十分なコントラスト、ペイロードに`セッション短縮ID・ステップ番号`）を載せ、カメラは写っているアンカーから「今どのステップか」を読む。撮影の前後でステップ番号が変わっていたらその撮影を捨てる。TVはプログラムを固定の滞留時間で進めるだけでよく、通信の遅れは結果に影響しない。

### 4.5 パターンプログラム

`DisplayCore`が定義し、iOSが`prepare`のpayloadでTVへ渡す。両アプリが同じ`Codable`を使うので、JSONの解釈がずれない。輝度は**10bitフルレンジのコード値**（非線形信号 E′ を0〜1023に量子化した値）で指定する。公称nitsは表示用に導出するだけ。「何を送ったか」が曖昧にならない。

```json
{
  "kind": "display",
  "program": {
    "version": 1,
    "id": "hdr10-highlight-10pct",
    "signal": "hdr10-pq",
    "refreshHz": 60,
    "metadata": { "masteringPeak": 1000, "masteringMin": 0.005, "maxCLL": 1000, "maxFALL": 400 },
    "session": "a1b2c3d4",
    "steps": [
      { "id": 0, "type": "anchor", "dwellMs": 2000 },
      { "id": 1, "type": "ladder", "dwellMs": 3000, "background": 0, "window": 0.1,
        "probe": { "dark": 769, "light": 780, "payload": "IDL1:a1b2c3d4:1" } }
    ]
  }
}
```

`prepare`のackでTVが返すもの: 使った描画経路、表示モード切替の結果、`AVDisplayManager.isDisplayCriteriaMatchingEnabled`、`AVPlayer.eligibleForHDRPlayback`、`UIScreen`のEDRヘッドルーム、描画解像度、**各QRのモジュール行列**。モジュール行列をTVから受け取ることで、iOS側で同じQRを再生成する必要がなくなり、生成器の実装差（マスク選択など）を気にしなくて済む。

`stop`のackでTVが返すもの: 出したフレームの記録（レジャー）。経路Fならフレームごとの実提示時刻、経路Aなら投入数と落ちフレーム数。カメラ側の観測と突き合わせて、落ちた場所がApple TVの中か下流かを切り分ける。

### 4.6 tvOSの描画

描画は1つの`CAMetalLayer`で行い、SDRとHDRをレイヤーの設定で切り替える（経路F。成立の根拠と未検証点は[feasibility §2](feasibility.md)）。

| | SDR | HDR10 |
| --- | --- | --- |
| `pixelFormat` | `bgr10a2Unorm` | `bgr10a2Unorm` |
| `colorspace` | BT.709 | BT.2100 PQ |
| `preferredDynamicRange` | `.standard` | `.high` |
| `contentsHeadroom` | 0（未指定） | プログラムの最大公称輝度に応じて設定 |
| `toneMapMode` | `.never` | `.never` |
| 表示モード要求 | SDR・指定リフレッシュレート | HDR10・指定リフレッシュレート（`AVDisplayCriteria`） |

- シェーダーはコード値をそのまま書くだけ。パターンは無彩色の矩形とQRのモジュールなので、描画負荷はごく小さい。**3840×2160のネイティブ解像度で描く**（A19なら余裕がある）。スケーラーを経路から外せる。
- フレーム送出は`CAMetalDisplayLink`。フレームごとに`presentedTime`を記録する。
- 経路Fが不成立の場合、同じプログラムを`AVSampleBufferDisplayLayer`へ出す描画器に差し替える。プログラムの定義とコマンドの流れは変わらない。差し替えの単位を`DisplayPatterns.swift`の中に閉じる。

表示中はTVの通常UI（ステータス文言など）を隠す。UIの明るさが平均輝度に効いて測定を汚すため。

## 5. データモデル

### 5.1 型（`DisplayCore/Result.swift`）

```swift
public struct DisplayContext: Codable {
    public var kind = "display"                 // 音響のcontextとの識別子
    public var schemaVersion = 1
    public var chain: Chain                     // 利用者の申告。既定は「未確認」
    public var avr: AVRSnapshot?                // 前後のHDMI入出力信号
    public var program: PatternProgram
    public var tv: [String: JSONValue]          // prepare ackのdisplay部
    public var camera: Camera                   // 機種・レンズ・ND・撮影位置
    public var roomLighting: String
}

public struct DisplayResult: Codable, Identifiable {
    public var schemaVersion = 1
    public var kind = "display"
    public var id: UUID
    public var sessionId: UUID
    public var createdAt: Date
    public var version: String                  // "display-lab/1"
    public var test: Test                       // clipHigh / clipLow / frameSequence / relativeLuminance
    public var title: String
    public var context: DisplayContext
    public var quality: Quality                 // verified / relative / invalid と理由
    public var observations: Observations       // 還元前の観測値（再要約できるよう保持）
    public var summary: Summary                 // テストごとの要約（measurement-theory.md）
    public var recommendations: [Recommendation]?
}
```

JSONの形は、音響の`AnalysisResult`と同じ流儀（`schemaVersion`・`id`・`sessionId`・`createdAt`・`version`・`context`・`quality`）に揃える。後でWebから読む時にそのまま扱える。

### 5.2 機材・条件

映像チェーンの申告は、音響の再生プロファイルと同じ「項目名と文字列、既定値は未確認」の形にする: ソース機器、AVR、ディスプレイ、画質モード、トーンマッピング設定、tvOSのフォーマットとマッチ設定、AVRの映像処理。端末内に保存し、セッション作成時に`DisplayContext`へ埋め込む。

音響で入力ゲインとアンプ音量が「未確認」だと測定を始めないのと同じく、画質モードとtvOSのフォーマット設定が「未確認」のままなら測定を始めない。この2つは結果の意味を根本から変える（[feasibility §2.5](feasibility.md)）。

### 5.3 保存

| 置き場所 | 内容 | 変更 |
| --- | --- | --- |
| iPhone `Application Support/DisplayLab/results/` | `DisplayResult`（1件1ファイルのJSON） | 新規 |
| iPhone `Application Support/DisplayLab/comparisons/` | 前後比較（前後のID、仮説、変更内容、メモ） | 新規 |
| iPhone `Application Support/DisplayLab/captures/` | 撮影の切り出し | 新規。§7 |

データベースは使わない。結果は多くても数百件で、1件ずつ読めば足りる。共有シートでJSON / CSVを書き出せるようにする。

カメラ画像も結果も、端末の外へは送らない。

## 6. iOSアプリ

### 6.1 構成

既存アプリのルートを2タブにする。

- **音響**: 既存の`SitePickerView`（WebView）。中身は変えない。
- **ディスプレイ**: 新規のネイティブ画面。

独立したアプリは作らない。Bundle IDも署名もそのまま。

### 6.2 画面

標準の部品（`NavigationStack`・`Form`・`List`）で組み、独自の配色や装飾は足さない。

| 画面 | 内容 |
| --- | --- |
| 機器（共通のタブ） | Apple TVのペアリング（QR）、AVRへの接続 |
| 準備 | 機材・条件の申告（§5.2）、カメラとレンズの選択 |
| 測定 | テストの選択 → 全画面カメラ（位置合わせ枠と進行状況だけを重ねる）→ 完了 |
| 結果 | 一覧、詳細（Swift Chartsで階段応答・周期分布）、品質と理由、推奨値、書き出し |
| 比較 | 2件を選んで並べる。条件の差の一覧、仮説・変更内容・メモの保存 |

### 6.3 カメラ

Web（WKWebView）の`getUserMedia`は使わない。露光・ISOの手動固定、焦点とホワイトバランスの固定、Bayer RAW、240 fpsはいずれも`AVCaptureDevice` / `AVCapturePhotoOutput`にあり、SDKで確認済み（[feasibility §3](feasibility.md)）。

WebViewへのカメラ許可は**これまで通り拒否のまま**（`AcousticIOSApp.swift`の`requestMediaCapturePermissionFor`は`.microphone`以外を拒否している。変更しない）。

### 6.4 中断

`AVCaptureSession`の割り込み通知、バックグラウンド移行、`systemPressureState`の悪化、アンカーの見失い、リース更新の失敗で撮影を止め、`stop`を発行して理由を結果に残す。音響の「非表示・入力変更・割り込みで中断」と同じ扱い。

## 7. 権限・ローカル保存・プライバシー

### 7.1 権限

- `Info.plist`に`NSCameraUsageDescription`を追加（「ディスプレイのテストパターンを撮影して映像出力を測定します。」）。
- カメラ権限は、利用者がDisplay Labの測定を始めた時にだけ求める。マイクと同じ「使う時だけ」。
- 写真ライブラリ、位置情報、マイク（映像測定では）を使わない。撮影セッションに音声入力を足さないので、既存のマイク経路や`AVAudioSession`に触れない。
- tvOS側に新しい権限はない。

### 7.2 データの扱い

カメラは部屋を写す。人や私物、窓の外が入り得る。

| データ | 行き先 | 既定 |
| --- | --- | --- |
| 全体画像（RAW / 動画） | メモリ上で処理。ディスクに書く場合はアプリのサンドボックス内 | 解析後に削除 |
| 画面領域の切り出し（射影補正後） | `Application Support/DisplayLab/captures/<sessionId>/` | 保持（再解析用）。利用者が削除できる |
| 周辺領域 | 領域ごとの統計値と低解像度（64×36程度）の輝度マップ | 数値のみ保持 |
| 観測値・結果（数値） | 端末内 | — |
| ペアリングの鍵 | Keychain（この端末のみ） | — |

- ファイルは`completeFileProtection`で書き、`isExcludedFromBackup`を立てる（iCloudバックアップに部屋の画像を載せない）。
- 全体画像を残す「診断用に保存」は明示的に有効にした時だけ。
- **画像はどこへも送らない。** 端末の外に出るのは、利用者が共有シートで書き出した数値の結果だけ。
- カメラが動いている間はシステムの緑のインジケーターが出る。撮影が終わったらすぐセッションを止める。

### 7.3 配布

TestFlight / App Storeへ出す場合、プライバシーマニフェスト（`PrivacyInfo.xcprivacy`）が要る。既存アプリが`@AppStorage`（UserDefaults）を使っているので、これはDisplay Lab以前からの宿題。Display Labで追加になるのはファイルのタイムスタンプ参照（切り出しの期限削除に使う場合）くらい。詳細は[feasibility §5](feasibility.md)。

## 8. 既存の音響測定への影響

| 領域 | 影響 | 対処 |
| --- | --- | --- |
| Web | なし | — |
| iOSの音響画面 | ルートがタブになる。WebView以下は不変 | マイク権限の流れ、同一オリジン制限はそのまま。WebViewのカメラは拒否のまま |
| iOSの同時動作 | 音響の収録と映像の撮影は別タブ | 撮影開始時に音声入力を足さない。タブを離れたら撮影を止める |
| tvOS | 同じアプリが音もパターンも扱う | 再生中・表示中は互いの`prepare`を拒否。表示パターンでは`AVAudioSession`に触れない |
| 通信・リース | 音響と同じLAN直結・同じリース | 測定プログラムが長い（数分）ぶんリース更新が続くだけ |

### 8.1 最低OSの引き上げ（D5）

最低OSを27.0へ上げると、17〜26の端末には新しいビルドを入れられなくなる。音響側のコードは変えないが、配布対象は狭まる。手元の実機が27だけで、古いOSでの動作を確かめる手段もないので、対象を実態に合わせる。

### 8.2 `Package.swift`

`platforms`にiOSを足す。`AcousticMac`（swift-nio・HAPに依存）はmacOS専用のままで、iOSアプリが参照するのは`AcousticTransport`・`DisplayCore`・`DenonControl`。

### 8.3 tvOSプロジェクトの再生成

`pnpm native:tv`はXcodeプロジェクトを上書きし、Signing Teamの設定が消える（`docs/tvos-signing-and-testing.md` §3）。tvOSにソースを足すには生成スクリプトの更新と再生成が要るので、**再生成後にTeamとBundle IDを設定し直す**手順が一度発生する。

各フェーズの完了条件に、既存の`pnpm test` / `pnpm test:e2e` / `pnpm native:test`が変更前と同じ結果であることを入れる（[roadmap](roadmap.md)）。

## 9. パターン表示時の配慮

- 明るい静止パターンは1ステップあたりの滞留時間に上限を設け、プログラム全体にも上限を設ける。リース切れ・アプリ状態変化で即座に消す（既存の仕組み）。
- 全面が明滅するパターンは使わない。フレーム列測定はQRタイルの中身が変わるだけで、平均輝度はほぼ一定。
