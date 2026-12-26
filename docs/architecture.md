# 実装・保存・運用

外部のサーバーは使わない。iPhoneとApple TV（とAVR）が同じLANにあることを前提にする。測定結果・原音・素材・機器の情報は、すべてiPhoneアプリ（またはブラウザー）の中に置き、Apple TVには測定中の一時データだけを置く。2026-11-29にSupabaseを撤去した。

## 構成

- React Web: 測定条件、結果・履歴・比較・調整、AVR画面。`/visualizer`は3Dスピーカー配置の別画面。iPhoneアプリの中では、ネイティブのブリッジ（`window.webkit.messageHandlers.acousticLab`）経由でApple TV・素材・AVRを使う。
- ブラウザー単体: 共有AudioContextで離散L/R再生と選択入力の録音、Web WorkerでESS逆畳み込み・減衰解析。入力プレビューは保存せず、暗騒音は応答とは別の`AmbientObservation`に保存する。
- iOS SwiftUI: 3つのタブ。
  - 音響: アプリに同梱したWeb画面（`pnpm build`の`dist`）を`lab://app/`としてWKWebViewで開き、マイク権限を管理する。インターネットは使わない。同梱以外のページへの移動、マイク要求、カメラ要求は拒否する。
  - ディスプレイ: Display Lab（[docs/display-lab](display-lab/design.md)）。カメラはネイティブだけが使う。
  - 機器: Apple TVのペアリング（TVの画面のQRを読み取る）、AVRへの接続。
- tvOS SwiftUI: ペアリングしたiPhoneから操作される再生端末。検証済みの音響素材をAVPlayerで再生し、Display Labのパターンを描画する。保存するのはペアリングの鍵だけで、素材は一時領域に置き、接続が切れたら消す。
- Mac: AVRのループバックAPI（同じMac上のブラウザー用）、HomeKit、CLI（機器の診断、ESSの生成、IRの解析、ネイティブ録音）。測定の再生と解析はしない。

## iPhoneとApple TVの通信

- Bonjour（`_immersivelab._tcp`）で見つけ、TCP上のTLSで話す。鍵はTVが生成した32バイトの乱数で、TVの画面のQRコードにだけ出る。iPhoneはそれを読み取ってKeychainに保存し、TLSの事前共有鍵（`TLS_PSK_WITH_AES_128_GCM_SHA256`）に使う。鍵を知らない相手はハンドシェイクを通れない。TLSのセッション再開は無効にしてあり、接続のたびに鍵を確認する（再開を許すと、鍵を作り直した後も古い接続相手が入れるため）。
- TVの「ペアリングをやり直す」で鍵を作り直すと、それまでのiPhoneはすべて接続できなくなる。
- メッセージは長さ付きのJSON（`{id, op, body}` → `{id, ok, result | error}`）。操作は`hello`、`asset.has / begin / chunk / end`、`prepare`、`start`、`renew`、`stop`。
- 再生・表示はリース制。`start`から5秒以内に`renew`が来なければ止める。iPhoneとの接続が切れた時も止める。TVは0.1秒ごとに監視し、音声経路の変化やアプリ状態の変化でも止める。
- 素材はiPhoneに保管し、測定の前にTVへ送る（1 MiBずつ）。TVはSHA-256を照合してから一時領域に置く。iPhoneとの接続がすべて切れた時、受信を止めた時、アプリの起動時に消すので、次の接続では送り直す。

## 測定の流れ（Apple TV）

1. iPhoneアプリで素材を選ぶ。前左右は同梱の標準スイープ（`public/stimuli`、条件は`src/acoustics/default-stimuli.json`、生成は`scripts/generate-default-stimuli.py`）を使え、ほかはファイルを登録する。どちらもSHA-256で識別する。検証モードで再生し、対象スピーカーの分離と前後の時刻基準を確認して、検証記録を保存する。
2. 測定では、AVRの測定ロックを取り（AVRに接続している場合）、録音を始めてから`prepare`（素材と測定条件をTVが照合）→`start`。リースを1秒ごとに更新する。
3. 収録後にTVを止め、iPhoneの中で解析する。結果と原音はIndexedDB（このアプリのWebView内）に保存する。

## 保存

Web PCMは32,768サンプルのFloat32チャンクとしてIndexedDBへ順序付き保存。欠落、クリップ、非表示、入力ミュート、デバイス変更、120秒上限で中断する。解析に失敗しても原音は残り、「原音から再解析」で再試行できる。

- iPhoneアプリの中のWeb画面のデータは、そのアプリのWebView領域（オリジン`lab://app`）に保存される。Safariや別のブラウザーとは共有しない。
- IndexedDB v2は既存ストアを維持して`observations`を追加。バックアップdata v2へ環境音を含め、復元はv1/v2を受け入れる。ハッシュmanifestはv1を維持する。
- ローカルESSの`AnalysisResult`はschemaVersion 1/source sweepのまま、`localCaptureId`で原音を参照する。以前のバージョンでサーバーへ同期した原音（状態`uploaded`）も、端末内のPCMから再解析できる。
- WebのZIPは「この端末にある」結果・原音・ログ。復元前に全ハッシュを確認する。既存IDを上書きしない。端末を失うとデータも失うので、ZIPを定期的に書き出す。iPhoneアプリでは、画面が作った`blob:`のファイルだけをダウンロードとして受け取り、共有シートに渡す。
- iPhoneアプリが保管するもの: 音響素材（`Application Support/Stimuli`）、Display Labの結果（`Application Support/DisplayLab`、バックアップ対象外）、ペアリングの鍵（Keychain、この端末のみ）、AVRの接続先と証明書の指紋（UserDefaults）。

## 権限

- Apple TVを操作できるのは、TVの画面のQRを読み取ったiPhoneだけ。
- AVRは、iPhoneアプリ（「機器」で接続）またはMac Companion（ループバック、トークン認証）から操作する。測定ロック中は音量などの変更を受け付けない。詳細診断のTLS証明書は、利用者が指紋を確認してから固定する。
- iPhoneアプリはローカルネットワーク、マイク、カメラの許可を使う時だけ求める。

## 検証の範囲

`pnpm test`（応答・比較・品質条件・IR取り込み・AVRブリッジ）、`swift test --package-path native`（FFT・IR・減衰・WAV・±100 ppm・欠落、Display Lab、事前共有鍵TLSでの往復と別の鍵の拒否）、`pnpm test:e2e`（Chromium/WebKitの操作、疑似入力録音、模擬ブリッジでのAVR操作）。疑似入力・シミュレーターは実機の音響精度やAtmos分離を保証しない。
