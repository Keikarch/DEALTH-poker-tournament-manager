# DEALTH - ポーカートーナメント運営

ポーカー大会の運営に必要な参加者、席、タイマー、ストラクチャー、ペイアウト、順位をまとめて扱える静的Webアプリです。

**公開ページ:** https://dealth.mokusei.date/

このリポジトリは既存のポーカータイマーとは別の大会運営アプリです。

## 主な機能

- 参加者の登録、名前編集、REBUY、BUST、ADD-ON
- 初回アクセス時のDEALTHランディング画面
- ハンバーガーメニューからのログイン、保存、履歴操作
- ローカル保存とログイン時のSupabaseクラウド保存
- 過去大会の一覧、読み込み、削除
- テーブル抽選と席の管理
- レベル・ブレイク付きブラインドタイマー
- 保存したストラクチャーの生成・編集・適用
- 賞金総額と入賞配分
- NO MORE ENTRY後の順位記録
- 大会ごとの専用子タイマーURLとQR
- 登録済み名前による席・現在順位・最終順位の確認
- 最終順位のX共有

## プライバシーと利用規約

- [プライバシーポリシー](privacy.html)
- [利用規約](terms.html)

公開前確認版です。運営者情報、実際のホスティング先・Supabaseリージョン、外部サービスのログ・保存期間など、運営者が確認して記入する項目があります。未確認項目を確定し、実際の運用・適用法令を専門家に確認してから公開してください。

## 運営画面の使い方

1. 「参加者」タブで参加者を追加します。
2. 「席決め」タブで席数を設定し、抽選または未配席配席を行います。
3. 「ストラクチャー」タブで構成を作成・保存します。
4. 「タイマー」タブで保存済みストラクチャーを選択します。
5. 「タイマー」タブの「CHILD TIMER — 共有」欄で大会名を入力し（未入力時は適用中のストラクチャー名を表示）、QRコードまたは子タイマーURLを参加者へ共有します。
6. 終了後は「結果」タブで順位を記録します。

## 子タイマー

大会ごとに独立した暗号学的乱数でルームID・AES鍵を生成し、同期スナップショットをgzip圧縮・AES-GCM暗号化してECDSA署名付きでSupabase Realtimeのprivate Broadcastチャンネルへ送ります。各メッセージには一意ID、単調増加番号、生成時刻、毎回新しい96-bit IVを含み、Edge Functionと受信側で署名・形式・順序・鮮度を検証します。Edge Functionは署名を検証した暗号文だけをRealtimeへ配信し、復号鍵を受け取りません。

子タイマー画面および最終順位のX共有には、「CHILD TIMER — 共有」欄で入力した大会名（未入力時は適用中のストラクチャー名）が表示されます。大会名を途中で変更しても配布済みの子タイマーURLは変わらず、次の同期で子画面の表示名も更新されます。

```text
https://dealth.mokusei.date/?room=<ランダムルームID>&pk=<公開署名鍵>&sync=3#key=<復号鍵>
```

復号鍵はURLフラグメントにあり、ブラウザーからSupabaseへのHTTPリクエストやWebSocket通信には送られません。フラグメントは通常のHTTPアクセスログにも含まれませんが、完全なURLはブラウザー履歴、コピーしたリンク、画面撮影等に残ることがあるため、URL全体をログへ出力せず、信頼できる参加者だけに共有してください。AES-GCMは本文の秘匿と改ざん検知を行いますが、URLを持つ閲覧者もAES鍵を持つため暗号文を作成できます。親画面だけが保持するECDSA秘密鍵の署名を併用し、受信側は署名を検証して親の送信者性を確認します。子画面はログインせずanon API keyでprivateチャンネルを受信します。RLSポリシーはanonに受信のみを許可し、直接送信を拒否します。privateチャンネルを有効にするため、Supabase DashboardのRealtime Settingsで「Allow public access」を無効にしてください。Realtime BroadcastのREST送信はデータベースに永続化されない一時配信ですが、送信トピック・接続時刻・ネットワーク情報等のメタデータや妨害リスクは残ります。配信は起動時・約10秒ごと・大会データ変更時です。

既存の旧形式・プロトコルv2の同期設定は新しい鍵とプロトコルv3へ移行され、古い子タイマーURLは利用できなくなります。親画面で新しいURLをコピーして再共有し、子画面を開き直してください。旧プロトコルや平文スナップショットへのフォールバックはありません。旧版で外部サービスへ送信を試みたデータが存在する場合も、この更新では削除されません。

## 大会の保存と新しい大会の開始

- 進行中の大会を続けたまま控えを残すときは、メニューの「この大会を過去の大会に保存」を使います（参加者・タイマー・配布済みの子タイマーURLはそのまま維持されます）。
- ストラクチャー・1テーブルの席数・賞金配分の設定だけをまとめて残すときは、メニューの「大会のテンプレート」（または「過去の大会」一覧の「設定をテンプレートに保存」）を使います。
- 次の大会へ切り替えるときは、メニューの「新しい大会を始める」またはタイマー共有欄の「新しい大会を始める（新しく部屋を作る）」を使います。必要に応じて現在の大会を「過去の大会」へ保存し、次の大会名（任意）や使うテンプレート（任意）を選んで開始すると、参加者・席・結果・ADD-ON・タイマー・同期ルームがリセットされ、新しい大会専用URLとQRが生成されます。
- メニューの「ファイル書き出し・読み込み」から、大会全体の控え（JSON、子タイマーの署名鍵は含まない）の書き出し・別端末への読み込み、およびExcel等でそのまま開けるUTF-8（BOM付き）形式の参加者一覧CSV・結果CSVの書き出しができます。

## 保存とオフライン動作について

- 親画面の大会データはブラウザのlocalStorageに保存されます。
- 一度開いた端末では、Service Worker（`sw.js`）により画面ファイルと同梱スクリプト（`vendor/`）が端末に保存され、電波のないオフライン環境で開き直しても大会運営を続けられます。通信が戻るとクラウド保存と子タイマー同期が自動で再開します。新しい版が公開されたときは画面上部のバナーで通知し、運営者が「今すぐ切り替える」を選んだときだけ更新します。
- 子画面の最後に受信した状態は暗号化済みプロトコルv3スナップショットとしてブラウザーに保存されます。
- 同期スナップショットはSupabase Edge Functionで署名検証された後にprivate Realtime Broadcastへ配信されます。Edge FunctionはAES復号鍵を受け取りません。Broadcastの永続化は要求しませんが、プロジェクトのログ・保持設定は運営者が確認してください。
- ブラウザデータを削除すると保存内容も消えるため、運営端末のブラウザデータは保持してください（必要に応じてJSONファイルへ控えを書き出せます）。

## ファイル構成

| ファイル | 中身 |
| --- | --- |
| `index.html` | 運営画面と子タイマー画面のHTML |
| `css/app.css` | 画面のスタイル |
| `js/main.js` | 起動処理。読み込みと初期化の順番 |
| `js/state.js` | 大会の状態と、端末への保存・読み込み |
| `js/state-parse.js` | 保存データの検査と復元 |
| `js/template-store.js` | 大会のテンプレートの読み書き |
| `js/tournament.js` | 参加者数・順位・大会名などの集計 |
| `js/payout.js` | ペイアウト |
| `js/util.js` | 共通の処理 |
| `js/app.js` | まだ機能ごとに分けていない処理 |
| `js/https-redirect.js` | HTTPで開かれたときにHTTPSへ移す処理 |
| `sw.js` | オフライン用のキャッシュと、新しい版の通知 |
| `vendor/` | 同梱している外部スクリプト |
| `supabase-config.js` | Supabaseの接続先 |
| `supabase/`、`supabase.sql` | Edge Functionとデータベースの定義 |

`index.html`、`css/`、`js/` のどれかを変えて公開するときは、次で版の番号を上げてください。上げないと、開いたことのある端末に新しい版が届きません。`js/` にファイルを足したときは、`sw.js` の `PRECACHE_PATHS` にも足します。

```powershell
python tools/bump_version.py
```

## ローカル起動

リポジトリ直下で次を実行します。

```powershell
python -m http.server 8080
```

ブラウザで http://localhost:8080/ を開いてください。`index.html` をファイルのまま開いても動きません。スマホから子タイマーへ同期する場合は、GitHub PagesなどのHTTPS公開URLが必要です。

## GitHub Pages

リポジトリの「Settings → Pages」で Source を `Deploy from a branch` にし、Branch を `main` / `/ (root)` に設定します。

## DEALTHクラウド設定

1. Supabaseで新しいプロジェクトを作成します。
2. SQL Editorで `supabase.sql` を実行し、`dealth_tournaments` と履歴テーブルおよびRLSポリシーを作成します。既存プロジェクトへの更新時も再実行してください。`authenticated` だけに必要なテーブル権限を付与し、RLSでユーザーごとのアクセスを制限します。`realtime.messages`には形式を限定したBroadcast受信専用のanonポリシーとanon送信を拒否するポリシーも作成します。
3. Authentication → ProvidersでGoogleを有効にし、リダイレクトURLに以下を登録します。

```text
https://dealth.mokusei.date/
http://localhost:8080/
```

4. SupabaseのProject Settingsから公開用URLとpublishable/anon keyを取得し、`supabase-config.js` に設定します。
5. 同期中継とAccount deletion用Edge Functionをデプロイします。

```bash
supabase functions deploy publish-timer-snapshot
supabase functions deploy delete-account
```

`publish-timer-snapshot` は未認証で呼び出せる公開中継口です。同期ユーザーがゲスト利用できるようJWT検証を無効化し、ランダムルーム・公開鍵との結び付き・ECDSA署名・プロトコルv3の厳密な形式・時刻・本文サイズを検証して、private Broadcast REST APIへ暗号文のみを配信します。Edge Functionには`SUPABASE_URL`と`SUPABASE_SERVICE_ROLE_KEY`を設定します。service role keyはRealtimeへのサーバー送信にのみ使い、フロントエンドには置かないでください。Supabase DashboardのRealtime Settingsで「Allow public access」を無効にしてprivateチャンネルを強制します。このEdge FunctionのコードやSQLだけでは、本番Dashboard設定・ポリシー適用・キー設定の状態は確認できません。コード上の間隔制限はEdge Functionインスタンス単位のベストエフォートであり、悪用防止やサービス可用性を保証しません。デプロイ前に運営者が公開エンドポイントの利用制限、ログ、監視を確認してください。

`service_role`キーはアカウント削除およびRealtime送信用Edge Functionの環境シークレットとして設定し、フロントエンドには絶対に設定しません。

```bash
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service_role_key>
```

クラウド未設定でも、ブラウザーのlocalStorageを使った大会運営と同じブラウザー内のBroadcastChannel同期は利用できます。端末間の子タイマー同期にはSupabaseプロジェクト設定、上記SQLのポリシー、Realtimeの設定とEdge Functionのデプロイが必要です。アカウント削除は`supabase.sql`にあるON DELETE CASCADEを利用するため、デプロイ先にも最新SQLの外部キー制約が適用済みであることを確認してください。
