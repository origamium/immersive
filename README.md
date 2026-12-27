# Immersive Acoustic Lab

部屋の音響を測り、AVアンプを合わせ、変えた前と後を比べるiPhoneアプリと、測定音を鳴らすApple TVアプリです。同じLANの中だけで動きます。外部のサーバーもWebの配信先も使わず、録音と結果はiPhoneの中に保存します。

## iPhoneアプリ

| タブ | できること |
| --- | --- |
| 音響 | スピーカーごとのスイープ測定（高さはDolby Atmos）、解析、距離とレベルの調整、ライブのスペクトルと音圧、前後の比較 |
| アンプ | Denon AVC-A110の操作と、いま届いている信号の形式（コーデック、チャンネル、サンプルレート） |
| ディスプレイ | 映像出力の測定（[Display Lab](docs/display-lab/design.md)） |
| 機器 | Apple TVのペアリング（TVの画面のQRを読み取る）、AVアンプへの接続 |

「音響」の中身:

| 画面 | できること |
| --- | --- |
| 測定 | 図からスピーカーを選び、続けて測る。1本ずつピンクノイズを鳴らして配線を確かめる。ほかの機器で鳴らす信号の書き出し、REWなどの周波数応答とインパルス応答の読み込み |
| 解析 | 周波数応答（平滑化、時間の窓、重ね描き、平均、低域の山を打ち消すPEQの値、高調波歪み）、時間（反射と反射した面、インパルス、ステップ、スペクトログラム、群遅延、位相、C50・C80・STI）、減衰（EDT・T20・T30、低域の3D表示）、測定条件と書き出し |
| 調整 | 測ったスピーカーの到達時間・レベル・極性の差と、アンプに入れる距離とレベル。確認してからアンプへ書き込む。サブウーファーは、前のスピーカーといちばんよく重なる距離を自動で探す |
| ライブ | 分数オクターブのスペクトル、A・C・Z特性の音圧、騒音計に合わせた値とNC・NR、30秒の環境音の記録 |
| 履歴 | 前後の差と低域の減衰の比較、変更の記録、バックアップ |
| 設定 | 部屋の寸法、席とスピーカーの位置、マイクと校正ファイル、目標カーブ、5.1chから9.1.6chまでの配置の3D表示 |

測る前に「設定」で部屋の寸法と位置を実測値にし、「機器」でApple TVとアンプにつなぎます。測定方法と限界は[docs/acoustics.md](docs/acoustics.md)、サブウーファーを席の後ろに置く手順も同じ文書にあります。

### SM58＋Steinberg UR12

1. SM58をUR12のMIC入力1につなぐ。+48Vは不要、ダイレクトモニターとループバックは切る。
2. 「測定」のマイクでUR12を選び、入力端子を1にする。
3. マイクを耳の位置に固定し、向きとUR12のゲインを変えないで測る。

SM58は単一指向性のボーカル用で、公称帯域は50 Hz〜15 kHzです。同じ向きとゲインでの前後の比較には使えますが、校正した無指向性の測定マイクの代わりにはなりません。範囲外はグラフに網かけで出します。[SM58の仕様](https://pubs.shure.com/view/guide/SM58/en-US.pdf)、[UR12の説明書](https://download.steinberg.net/downloads_hardware/UR12/UR12_documentation/Manual/ur12_en_om_a0.pdf)。

### ビルド

```sh
pnpm install
pnpm native:ios
```

`pnpm build`の出力（`dist`）をアプリに同梱するので、Xcodeからビルドする時も先に`pnpm build`を実行します。プロジェクトは`native/iOS/AcousticIOS.xcodeproj`です。

`pnpm dev`で開くブラウザーの画面は、読み込んだデータの解析と比較だけができます。マイク、Apple TV、アンプはiPhoneアプリが受け持ちます。

## Apple TVアプリ

`native/AppleTV/AcousticTV.xcodeproj`。署名・インストール・実機の確認手順は[Apple TV実機への署名・インストール・テスト](docs/tvos-signing-and-testing.md)にあります。プロジェクトの再生成は`pnpm native:tv`です。

測定音はiPhoneが作り、Apple TVへ送ります。平面のスピーカーとサブウーファーは7.1chのPCM、高さは7.1.4chのAPACです。7.1.6構成の中央の高さ（TML・TMR）は、Apple TVの形式に入れ物がないので単独では鳴らせません。

## Mac

AVアンプのループバックAPI、HomeKit、CLIです。測定には要りません。

```sh
pnpm native:mac
```

生成物は`native/build/Acoustic Lab.app`、CLIは`native/.build/release/acoustic-lab`です。[avcon統合の運用・検証状況](docs/avcon/integration.md)。

## 検証

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm test:e2e
pnpm native:test
```

`pnpm test:e2e`は、寸法の分かっている仮想の部屋・Apple TV・アンプを相手に、画面から測定・解析・調整を通します。実機の音は確かめていません。まだ実機で確かめていないこと:

- Apple TVから7.1chのPCMと7.1.4chのAPACがチャンネルどおりに出ること
- 高さの信号がアンプにDolby Atmosとして届くこと
- アンプの操作と、距離・レベルの書き込み（設定の読み取りは確かめた）
- UR12とiPhoneのマイクでの録音の質

保存、権限、通信の作りは[docs/architecture.md](docs/architecture.md)にあります。
