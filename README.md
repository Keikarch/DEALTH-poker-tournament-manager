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
5. 大会名を入力し、QRまたは子タイマーURLを参加者へ共有します。
6. 終了後は「結果」タブで順位を記録します。

## 子タイマー

大会ごとに独立した暗号学的乱数でルームID・AES鍵を生成し、同期スナップショットをgzip圧縮・AES-GCM暗号化してECDSA署名付きでSupabase Edge Function経由のSupabase Realtime Broadcastへ送ります。各メッセージには一意ID、単調増加番号、生成時刻、毎回新しい96-bit IVを含み、受信側で署名・認証・形式・順序・鮮度を検証します。

```text
https://dealth.mokusei.date/?room=<ランダムルームID>&pk=<公開署名鍵>&sync=3#key=<復号鍵>
```

復号鍵はURLフラグメントにあり、ブラウザーからSupabaseへのHTTPリクエストやWebSocket通信には送られません。フラグメントは通常のHTTPアクセスログにも含まれませんが、完全なURLはブラウザー履歴、コピーしたリンク、画面撮影等に残ることがあるため、URL全体をログへ出力せず、信頼できる参加者だけに共有してください。AES-GCMは本文の秘匿と改ざん検知を行いますが、URLを持つ閲覧者もAES鍵を持つため暗号文を作成できます。親画面だけが保持するECDSA秘密鍵の署名を併用し、受信側は署名を検証して親の送信者性を確認します。Realtime BroadcastのREST送信はデータベースに永続化されない一時配信のため、子画面が見逃した送信は親画面の起動時送信と約10秒ごとの再送で復旧します。トピック・送信時刻・通信メタデータ、妨害リスクは残ります。

既存の旧形式・プロトコルv2の同期設定は新しい鍵とプロトコルv3へ移行され、古い子タイマーURLは利用できなくなります。親画面で新しいURLをコピーして再共有し、子画面を開き直してください。旧プロトコルや平文スナップショットへのフォールバックはありません。

## 新しい大会を始める

タイマーの共有欄にある「新しく部屋を作る」を使います。確認後、参加者、席、結果、ADD-ON、賞金設定、同期ルームをリセットし、新しい大会専用URLとQRを生成します。

## 保存について

- 親画面の大会データはブラウザのlocalStorageに保存されます。
- 子画面の最後に受信した状態は暗号化済みプロトコルv3スナップショットとしてブラウザーに保存されます。
- 同期スナップショットはSupabase Edge Functionで署名検証された後にSupabase Realtime Broadcastへ配信されます。中継機能はAES復号鍵を受け取りません。
- ブラウザデータを削除すると保存内容も消えるため、運営端末のブラウザデータは保持してください。

## ローカル起動

リポジトリ直下で次を実行します。

```powershell
python -m http.server 8080
```

ブラウザで http://localhost:8080/ を開いてください。スマホから子タイマーへ同期する場合は、GitHub PagesなどのHTTPS公開URLが必要です。

## GitHub Pages

リポジトリの「Settings → Pages」で Source を `Deploy from a branch` にし、Branch を `main` / `/ (root)` に設定します。

## DEALTHクラウド設定

1. Supabaseで新しいプロジェクトを作成します。
2. SQL Editorで `supabase.sql` を実行し、`dealth_tournaments` と履歴テーブルおよびRLSポリシーを作成します。既存プロジェクトへの更新時も再実行してください。`authenticated` だけに必要なテーブル権限を付与し、RLSでユーザーごとのアクセスを制限します。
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

`publish-timer-snapshot` は未認証で呼び出せる公開中継口です。同期ユーザーがゲスト利用できるようJWT検証を無効化し、ランダムルーム・公開鍵との結び付き・ECDSA署名・プロトコルv3の厳密な形式・時刻・本文サイズを検証して、Supabase Realtime Broadcast REST APIへ暗号文のみを転送します。REST配信は一時的な配信で過去のメッセージは再取得できないため、親画面は起動時と約10秒ごとに送信し、子画面はRealtime購読を再接続して次の親送信で同期を復旧します。コード上の間隔制限はEdge Functionインスタンス単位のベストエフォートであり、悪用防止やサービス可用性を保証しません。デプロイ前に運営者が公開エンドポイントの利用制限、ログ、監視を確認してください。

`service_role`キーはアカウント削除用Edge Functionの環境シークレットとしてのみ設定し、フロントエンドや同期中継機能には絶対に設定しません。

```bash
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service_role_key>
```

クラウド未設定でも、ブラウザーのlocalStorageを使った大会運営と同じブラウザー内のBroadcastChannel同期は利用できます。端末間の子タイマー同期にはSupabaseプロジェクト設定と上記Edge Functionのデプロイが必要です。アカウント削除は`supabase.sql`にあるON DELETE CASCADEを利用するため、デプロイ先にも最新SQLの外部キー制約が適用済みであることを確認してください。
