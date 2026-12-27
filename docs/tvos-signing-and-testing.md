# Apple TV実機への署名・インストール・テスト

対象: Immersive Acoustic Lab / Apple TV 4K → AVC-A110 / 7.1.6構成。

Apple Developer Programへの登録後は、**Xcodeから直接インストールして接続と停止を確認 → 音響経路を検証 → 必要に応じてTestFlightで継続テスト**の順に進めます。App Store公開は実機テストの前提ではありません。

この文書は手順書です。開発用Teamの設定、実機インストール、App Store Connectへの登録・アップロードはまだ実施していません。Simulatorのビルド成功は実音・Atmosのチャンネル分離の検証を意味しません。

## 1. どの経路を使うか

| 経路 | 用途 | 必要な準備 | 更新方法 |
| --- | --- | --- | --- |
| Xcode → 自分のApple TV | 最初の動作確認、ログを見ながら修正 | 有料Teamでの開発署名、端末ペアリング | Xcodeで⌘R |
| TestFlight内部テスト | Macをつながず継続利用・更新 | 配布用ビルド、App Store Connect、内部テスター設定 | TVのTestFlightから更新 |
| TestFlight外部テスト | チーム外の協力者による検証 | 外部テスト情報、TestFlight App Review | 招待からインストール |

内部テスターはアプリへのアクセス権を持つApp Store Connectユーザーです。外部テストは初回ビルドの審査が必要です。TestFlightの各ビルドはアップロードから最大90日間利用できます。開発署名にも有効期限があるため、有料登録でも一度入れれば永久に動作するという扱いにはしません。[TestFlight概要](https://developer.apple.com/testflight/)・[テスター向け公式手順](https://testflight.apple.com/)

## 2. 登録済みアカウントをXcodeへ反映する

- [ ] Apple DeveloperのAccount画面でメンバーシップが有効になっている。
- [ ] Xcode → **Settings → Apple Accounts**で登録したApple Accountを追加する。バージョンによっては名称がAccounts。
- [ ] 有料の開発チームが表示されることを確認する。以前使っていた **Personal Teamではなく、今回登録したTeam**を選ぶ。
- [ ] Teamが表示されない場合は、登録完了・契約への同意状況を確認してからXcodeのアカウント情報を更新する。
- [ ] Apple TVの「設定 → 一般 → 情報」でモデルとtvOSバージョンを記録する。使用するXcodeがそのtvOSの実機開発に対応していることを確認する。

Appleは実機実行時にTeamと端末に対応する署名情報を用意します。自動署名を使う場合、接続端末の登録もXcodeから行えます。[実機での実行](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)・[端末登録](https://developer.apple.com/help/account/devices/register-a-single-device)

## 3. AcousticTVの署名を設定する

リポジトリのルートから開きます。すでに開いていれば実行不要です。

```sh
open native/AppleTV/AcousticTV.xcodeproj
```

1. 左側でプロジェクトを選び、**TARGETS → AcousticTV → Signing & Capabilities**を開く。
2. **Automatically manage signing**を有効にする。
3. **Team**に登録済みの有料Teamを指定する。DebugとReleaseの両方に適用されていることを確認する。
4. **Bundle Identifier**を確認する。現状は `app.immersive.acoustic.tv`。そのTeamで登録できない場合は、自分固有の逆ドメイン形式へ変更する。
5. Signingのエラーが解消され、開発用証明書とProvisioning Profileが選ばれるまで待つ。Register Deviceが表示されたら登録する。

### このリポジトリでの注意

| 項目 | 現在の設定 |
| --- | --- |
| Target / Scheme | AcousticTV |
| 最低対応tvOS | 27.0 |
| 署名 | Automatic。Teamは未指定 |
| Bundle ID | app.immersive.acoustic.tv |
| Version / Build | Info.plistに1.0 / 1を直接記載 |
| ローカル依存パッケージ | native/Package.swiftのAcousticTransport |

`pnpm native:tv`は `native/generate-project.mjs`でプロジェクトファイルを上書きします。**署名設定後は、通常のビルドのために再生成する必要はありません。** 再生成する時は`DEVELOPMENT_TEAM=チームID pnpm native:tv`とすれば、Teamの設定が残ります。Bundle IDを変えている場合は再設定してください。

Bundle IDはApp Store Connectの登録と一致させます。運用開始後に変更すると別アプリになるため、最初の登録時に確定してください。

## 4. Apple TVをMacとペアリングする

1. MacとApple TVを同じLANに接続する。Apple TVはAVC-A110にHDMI接続しておく。
2. Apple TVで **設定 → リモコンとデバイス → Remote Appとデバイス**を開いたままにする。
3. Xcodeで **Window → Devices and Simulators → Devices**を開く。
4. 検出されたApple TVを選び、**Pair**を押す。
5. テレビに表示された確認コードをMacへ入力する。
6. 接続・開発準備が完了したことを確認する。

新しいXcodeでは **実行先メニュー → Manage Devices**または **Xcode → Open Developer Tool → Device Hub**から端末管理を開きます。iPhone用の「プライバシーとセキュリティ」手順をtvOSに当てはめず、端末管理画面の案内に従ってください。[Apple TVのペアリング](https://help.apple.com/xcode/mac/current/en.lproj/devbc48d1bad.html)・[Device Hub](https://developer.apple.com/documentation/xcode/managing-your-simulated-and-physical-devices-in-device-hub)

見つからない場合は、同一LAN、ゲストネットワークの端末間隔離、VPN、Mac側ファイアウォールを確認します。Apple TVを再検出するまで上記の設定画面を開いておきます。

## 5. Xcodeからインストールする

1. Xcode上部のSchemeを **AcousticTV**にする。
2. 実行先を **実際のApple TV名**にする。Simulatorや汎用のtvOS Deviceではないことを確認する。
3. **Product → Run（⌘R）**を実行する。
4. 初回の端末準備・署名・ビルド・転送を待つ。
5. テレビに **IMMERSIVE / ACOUSTIC LAB**とペアリング用のQRコードが表示されれば、インストールの確認は完了。

再実行・更新も⌘Rです。ログはXcodeのDebug Area、ビルドエラーはIssue Navigatorで確認します。通常の直接インストールではApp Store Connectのアプリ登録や審査を先に行う必要はありません。

## 6. iPhoneとペアリングする

Appleによる端末ペアリング（Xcode）と、Acoustic LabのiPhoneとのペアリングは別の操作です。サーバーは使いません。iPhoneとApple TVを同じネットワークにつなぎます。

1. TVで **受信を開始**を押す。初回はローカルネットワークの許可を求められるので許可する。
2. iPhoneアプリの **機器**タブで、Apple TVが「未ペアリング」として表示されることを確認する。
3. **コードを読み取ってペアリング**を押し、TVの画面右側のQRコードを読み取る。
4. 「接続できます」と表示されれば完了。

TVが保存するのはこの鍵だけです。iPhoneから送られた素材は一時領域に置き、接続が切れると消します。鍵はTVのKeychainとiPhoneのKeychainにだけあります。iPhoneを替える・手放す場合は、TVの **ペアリングをやり直す**で鍵を作り直してください（それまでのiPhoneはすべて接続できなくなります）。

## 7. 実機テストを段階的に進める

### A. 接続と操作

- [ ] 受信開始だけでは音が出ない。
- [ ] iPhoneアプリの「機器」にApple TVが「接続できます」と表示される。
- [ ] TVの「受信・再生を停止」で待ち受けを終了できる。
- [ ] アプリを起動し直した後、保存済み設定で再接続できる。

### B. 低い音量で鳴らして止める

測定音はiPhoneアプリが作ってTVへ送ります。素材の用意は要りません。Apple TVの「設定 → ビデオとオーディオ → オーディオフォーマット」は自動のままにします。

1. AVアンプの音量を下げる。iPhoneアプリの「機器」でAVアンプにもつなぐと、「アンプ」タブに届いている信号の形式が出ます。
2. 「音響」の「測定 → ノイズ」でFLを押す。FLだけから鳴り、「AVアンプ」にPCMと出ることを確認する。
3. 以下の停止を一つずつ確認し、止まるまでの時間を記録する。

| 操作 | 期待結果 |
| --- | --- |
| iPhoneアプリの「停止」 | 再生が止まる |
| TVの「受信・再生を停止」 | TV上で直ちに止まる |
| TVアプリをバックグラウンドへ移す | 再生が止まる |
| iPhoneのWi-Fiを切る | 再生のリースが切れて止まる。リースは最大5秒、監視間隔は0.1秒。切ってから止まるまでの時間も測る |
| 通信を戻す | 止まった再生が勝手に始まらない |

### C. スピーカーの割り当てを確かめる

- [ ] FL / FR / C / SW / SL / SR / SBL / SBRを「ノイズ」で1本ずつ鳴らし、画面の名前と鳴るスピーカーが合う。低い音は、AVアンプの低域管理でサブウーファーからも鳴る。
- [ ] TFL / TFR / TRL / TRRを1本ずつ鳴らし、「AVアンプ」にDolby Atmosと出る。TML・TMRがある構成では、どのスピーカーから鳴るかを記録する。
- [ ] 高さを鳴らしてもDolby Atmosと出ない場合は、表示された形式を記録する（[Dolby Atmosの扱い](acoustics.md#dolby-atmos)）。

**Dolby Atmosと表示されただけでは合格にしません。** 狙ったスピーカーから鳴ったかを耳で確かめます。

### D. 測定と解析を確かめる

1. マイクの位置・向き・ゲインとアンプの音量を固定する。
2. FLを「測定の詳細」の「回数」3回で測り、「解析 → 情報」のばらつきを見る。
3. FL・C・SW・SL・SRを1回で測り、「調整」の距離が巻尺の値とおよそ合うかを見る（SWを除く）。
4. SN比、時計のずれ、「情報」に出る理由を確認する。
5. 条件を一つ変えて測り直し、「履歴」で前後を比べて記録を残す。
6. 周波数応答とレポートを書き出す。REWなどで同じ位置を測った結果と比べる。

内蔵マイクやSM58での比較と、校正した測定マイクでの評価を区別します。シミュレーターや仮想の部屋の合格を代用しません。

## 8. TestFlightで継続テストする場合

Xcodeによる直接インストールと上記テストが通ってから進めます。**現状はTestFlightアップロード検証前です。** 次の配布準備を済ませてください。

### 配布用ビルドの準備

- [ ] 有料Teamと確定したBundle IDをDebug / Releaseに設定する。
- [ ] tvOS用App Icon等、現在のXcode検証で要求されるアセットを追加する。現状のプロジェクトにはアセットカタログがない。
- [ ] `native/AppleTV/Info.plist`の `CFBundleShortVersionString`と `CFBundleVersion`を設定する。再アップロード時はBuildを増やす。現状はリテラル値なので、Build Settingsだけの変更で更新されたと思い込まない。
- [ ] ArchiveのValidateで提示されるメタデータ・SDK・アセットの不足を解消する。
- [ ] 暗号化に関する設問は実装に応じて回答する。警告回避のためだけにInfo.plistの申告値を固定しない。

### App Store Connectから内部テストへ

1. App Store Connect → **Apps → ＋ → New App**でtvOSアプリを作成する。Bundle IDはXcodeと一致させる。SKUは自分の管理用に一意な値を指定する。
2. Xcodeの実行先を汎用のtvOS実機向けターゲットにし、**Product → Archive**を実行する。SimulatorではArchiveしない。
3. Organizerでアーカイブを選び、**Validate App**で確認後、**Distribute App**からApp Store Connect / TestFlight向けにアップロードする。名称はXcodeの版で異なる。
4. App Store Connectで処理完了を待ち、TestFlightタブで必要な情報と輸出コンプライアンスの設問を完了する。
5. **Internal Testing**に自分用のグループを作り、アプリへのアクセス権を持つ自分のアカウントとビルドを追加する。
6. Apple TVのApp StoreからTestFlightをインストールする。
7. 招待メールをMacまたはiPhoneで開き、**View in TestFlight**に表示される引き換えコードをTVのTestFlightの **Redeem**へ入力する。
8. Acoustic Labをインストールし、接続・受信・停止・測定を再確認する。署名経路の変更後は保存済み認証が引き継がれると仮定せず、必要なら再ペアリングする。

メール招待とコード引き換えはApple TV向けの公式手順です。TestFlightでは各ビルドの残り日数を確認でき、期限前に新しいビルドをアップロードして更新します。[Apple TVへのTestFlightインストール](https://testflight.apple.com/)

外部の人に渡す場合はExternal Testingを使い、テスト情報とレビュー用のアクセス手順を用意してTestFlight App Reviewへ提出します。内部テストはApp Storeへの一般公開を意味しません。[外部テスターの招待](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers)

## 9. よくある詰まりどころ

| 症状 | 確認すること |
| --- | --- |
| TeamがPersonal Teamしかない | 有料登録の有効化、登録に使ったApple Account、契約同意、Xcodeのアカウント更新 |
| Signing requires a development team | AcousticTVターゲットのTeam。Debug / Release両方 |
| Bundle IDを登録できない | 一意なBundle IDに変更し、App Store Connectと一致させる |
| No profiles / Register Device | 自動署名、ネット接続、実機のペアリング、端末登録権限 |
| 実行先にApple TVが出ない | 同一LAN、TVのペアリング画面、端末隔離・VPN、Device Hub |
| tvOSが非対応 | 実機OSをサポートするXcodeとtvOS開発コンポーネント |
| ローカルパッケージが見つからない | xcodeproj単体を移動していないか。native/Package.swiftとの位置関係 |
| iPhoneにTVが出ない | 同じネットワーク（ゲストネットワークの端末間隔離に注意）、TVの「受信を開始」、両方のローカルネットワーク許可 |
| 再生の準備に失敗する | TVの画面の表示、Apple TVのオーディオフォーマットの設定、iPhoneとTVのアプリの版が同じか |
| 録音はあるが結果がない | 「履歴」の「結果のない録音」に出る理由。直してから「解析し直す」 |
| TestFlightでビルドが選べない | 処理完了、コンプライアンス、内部グループへのビルド追加、テスター権限 |
| 再生成したら署名が消えた | pnpm native:tvの上書き。`DEVELOPMENT_TEAM=チームID`を付けて再生成 |

## 10. 実機試験の記録テンプレート

以下を試験ごとに別のMarkdownへコピーします。秘密鍵・トークンは記録しません。

```markdown
# AcousticTV実機テスト

- 日時:
- 実装リビジョン / Version / Build:
- インストール経路: Xcode / TestFlight
- Apple TVモデル / tvOS:
- Xcodeバージョン:
- AVCのHDMI入力 / Sound Mode:
- Apple TV音声設定:
- Audyssey / Dynamic EQ / Dynamic Volume / クロスオーバー:
- マイク / 校正ファイル / 向き / 位置 / ゲイン:
- アンプ音量:
- 対象スピーカー / 基準スピーカー:
- アンプに表示された信号の形式:

| 試験 | 結果（合格 / 不合格 / 未実施） | 根拠・実測値 |
| --- | --- | --- |
| 署名・インストール・起動 | | |
| iPhoneとのペアリング・受信 | | |
| 開始・手動停止 | | |
| バックグラウンド停止 | | |
| 通信切断時の停止時間 / 復旧時の非再開 | | |
| 対象ch・対象外への漏れ・マーカー | | |
| 録音の保存・解析 | | |
| 3回の再現性 | | |
| 比較・ログ・出力 | | |

- 不具合の再現手順:
- エラー全文（認証情報は除外）:
- 出力ファイルの保存先:
- 次回変更する条件:
```

## 関連資料

- [導入README](../README.md)
- [音響理論・能力調査・実機受け入れ](acoustics.md)
- [保存・権限・バックアップ](architecture.md)

Appleの画面名称・配布条件は更新されるため、実行時に差異があれば本文中の公式資料とXcodeの案内を確認してください。
