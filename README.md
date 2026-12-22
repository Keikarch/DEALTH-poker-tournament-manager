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

## 運営画面の使い方

1. 「参加者」タブで参加者を追加します。
2. 「席決め」タブで席数を設定し、抽選または未配席配席を行います。
3. 「ストラクチャー」タブで構成を作成・保存します。
4. 「タイマー」タブで保存済みストラクチャーを選択します。
5. 大会名を入力し、QRまたは子タイマーURLを参加者へ共有します。
6. 終了後は「結果」タブで順位を記録します。

## 子タイマー

親画面の大会名から大会ごとの専用ルームURLを生成します。

```text
https://poker.mokusei.date/?room=<大会名-ルームID>&pk=<公開鍵>
```

子画面では登録済みの名前を入力すると、その参加者の席と順位を確認できます。親画面の操作はntfy.sh経由で子画面へ同期されます。

## 新しい大会を始める

タイマーの共有欄にある「新しく部屋を作る」を使います。確認後、参加者、席、結果、ADD-ON、賞金設定、同期ルームをリセットし、新しい大会専用URLとQRを生成します。

## 保存について

- 親画面の大会データはブラウザのlocalStorageに保存されます。
- 子画面の最後に受信した状態はブラウザに保存されます。
- 同期状態はntfy.sh経由で配信され、ルームごとの公開鍵署名付きデータを子画面が受け付けます。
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
https://poker.mokusei.date/
http://localhost:8080/
```

4. SupabaseのProject Settingsから公開用URLとpublishable/anon keyを取得し、`supabase-config.js` に設定します。
5. Account deletion用Edge Functionをデプロイします。

```bash
supabase functions deploy delete-account
```

`service_role`キーはEdge Functionの環境シークレットとしてのみ設定し、フロントエンドには絶対に設定しません。

```bash
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service_role_key>
```

クラウド設定前でも、ブラウザのlocalStorageを使った大会運営は利用できます。
