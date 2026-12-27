# 実装・保存・運用

外部のサーバーは使わない。iPhoneとApple TV（とAVR）が同じLANにあることを前提にする。測定結果・原音・素材・機器の情報は、すべてiPhoneアプリ（またはブラウザー）の中に置き、Apple TVには測定中の一時データだけを置く。2026-11-29にSupabaseを撤去した。

## 構成

- iOS SwiftUI: 4つのタブ。
  - 音響: アプリに同梱したWeb画面（`pnpm build`の`dist`）を`lab://app/`としてWKWebViewで開く。インターネットは使わない。画面の外へのリンクは、`lab://tab/…`（ほかのタブ）、`lab://signal/…`（テスト信号の共有シート）、タップされた`https`（Safari）だけを受け付ける。
  - アンプ: AVアンプの操作と、届いている信号の表示。ネイティブの画面。
  - ディスプレイ: Display Lab（[docs/display-lab](display-lab/design.md)）。
  - 機器: Apple TVのペアリング（TVの画面のQRを読み取る）、AVアンプへの接続。
- 同梱のReact画面（`src/acoustics`）: 測定の手順、解析、調整、ライブ、履歴、設定。マイク、Apple TV、テスト信号、アンプは、ネイティブのブリッジ（`window.webkit.messageHandlers.acousticLab`、`src/acoustics/native.ts`）で使う。ブリッジは同梱ページからの呼び出しだけに答える。解析はWeb Workerで行う。3Dの表示も含めて、外部から読み込むものはない。色は端末の外観（ライト・ダーク）に合わせる。
- ブラウザーで開いた場合はブリッジがないので、読み込んだデータの解析と比較だけができる。
- tvOS SwiftUI: ペアリングしたiPhoneから操作される再生端末。受け取った測定音をAVPlayerで再生し、Display Labのパターンを描画する。保存するのはペアリングの鍵だけで、測定音は一時領域に置き、接続が切れたら消す。
- Mac: AVアンプのループバックAPI、HomeKit、CLI（機器の診断、IRの解析、ネイティブ録音）。測定には関わらない。

## iPhoneとApple TVの通信

- Bonjour（`_immersivelab._tcp`）で見つけ、TCP上のTLSで話す。鍵はTVが生成した32バイトの乱数で、TVの画面のQRコードにだけ出る。iPhoneはそれを読み取ってKeychainに保存し、TLSの事前共有鍵（`TLS_PSK_WITH_AES_128_GCM_SHA256`）に使う。鍵を知らない相手はハンドシェイクを通れない。TLSのセッション再開は無効にしてあり、接続のたびに鍵を確認する（再開を許すと、鍵を作り直した後も古い接続相手が入れるため）。
- TVの「ペアリングをやり直す」で鍵を作り直すと、それまでのiPhoneはすべて接続できなくなる。
- メッセージは長さ付きのJSON（`{id, op, body}` → `{id, ok, result | error}`）。操作は`hello`、`asset.has / begin / chunk / end`、`prepare`、`start`、`renew`、`stop`。
- 再生・表示はリース制。`start`から5秒以内に`renew`が来なければ止める。iPhoneとの接続が切れた時も止める。TVは0.1秒ごとに監視し、音声経路の変化やアプリ状態の変化でも止める。
- 測定音は測定の前にTVへ送る（1 MiBずつ）。TVはSHA-256を照合してから一時領域に置く。iPhoneとの接続がすべて切れた時、受信を止めた時、アプリの起動時に消すので、次の接続では送り直す。

## 測定の流れ

1. `stimulus.make`: iPhoneがテスト信号を作る（`AcousticCore/StimulusFile.swift`）。同じ条件なら作り置きを使う。利用者が追加したファイルも使える（`Application Support/Stimuli`、SHA-256で識別）。
2. `stimulus.push` → `prepare`: TVへ送り、再生の準備をさせる。TVは長さと、いまの出力先・チャンネル数を返す。
3. `mic.start` → `start`: 録音を始めてから鳴らす。リースを1秒ごとに更新する。鳴っている間に、1秒ごとにアンプの表示（`avr.playing`）を読む。
4. `mic.read`: 録音は150 msごとに画面へ渡し、IndexedDBに書く。
5. `stop`の後、次のスピーカーを鳴らしている間に、前の録音をWeb Workerで解析する。

「調整」の書き込みは`avr.apply`。まとめて書いてから読み返して確かめ、書く前の構成を新しい8つまで残す。アンプの設定（`avr.setup`）は測り始めに一度読み、それぞれの結果へ記録する。

`mic.*`は1つだけ開ける。iOSの測定モード（`AVAudioSession.Mode.measurement`）で、選んだ入力の1チャンネルを渡す。途切れ、着信、マイクの変更、アプリを離れた時は録音を中断し、理由を返す。

## 保存

録音はFloat32のまとまりでIndexedDBへ順に保存する。途切れ、音割れ、中断、120秒の上限で止める。解析に失敗しても録音は残り、「履歴」から解析し直せる。

- iPhoneアプリの中のWeb画面のデータは、そのアプリのWebView領域（オリジン`lab://app`）に保存される。Safariや別のブラウザーとは共有しない。
- IndexedDBはv3。`results`には一覧に要るものだけを置き、グラフのもとの大きなデータは`details`に分けた。v1・v2のデータはそのまま読める。
- バックアップのZIPは、結果・録音（選んだ場合）・記録・環境音とハッシュの一覧。以前の版が書き出したZIPも復元できる。
- 結果（`AnalysisResult`）は`localCaptureId`で録音を参照する。サーバーへ同期していた頃の録音（状態`uploaded`）も、端末内のデータから解析し直せる。
- 復元の前に全ハッシュを確認する。同じIDは上書きしない。iPhoneを失うとデータも失うので、ZIPを定期的に書き出す。画面が作った`blob:`のファイルは共有シートに渡す。
- 画面の外で保管するもの: 追加した信号ファイル（`Application Support/Stimuli`）、テスト信号の作り置き（キャッシュ）、Display Labの結果（`Application Support/DisplayLab`、バックアップ対象外）、ペアリングの鍵（Keychain、この端末のみ）、AVアンプの接続先と変更前のスピーカーの構成（UserDefaults）。

## 権限

- Apple TVを操作できるのは、TVの画面のQRを読み取ったiPhoneだけ。
- AVアンプは、iPhoneアプリ（「機器」で接続）またはMac（ループバック、トークン認証）から操作する。Macの診断に使うTLSの証明書は、利用者が指紋を確認してから固定する。
- iPhoneアプリは、ローカルネットワーク、マイク、カメラの許可を使う時だけ求める。マイクは録音を始める時に求める。

## 検証の範囲

- `pnpm test`: 応答、歪み、到達差、極性、明瞭さ、反射、群遅延、ライブの解析、距離の探索、測定の手順、保存と復元。
- `pnpm test:e2e`: ChromiumとWebKitで、画面から測定・解析・調整を通す。`tests/e2e/phone.ts`が、寸法の分かっている部屋・Apple TV・アンプの代わりをする。
- `pnpm native:test`: テスト信号、FFT、IR、アンプの通信と画面の動き、Display Lab、事前共有鍵TLSでの往復と別の鍵の拒否。

仮想の部屋とシミュレーターは、実機の音の正しさやDolby Atmosの出力を保証しない。
