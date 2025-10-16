# AppSync Events WebSocket 検証アプリ

AWS AppSync GraphQL (AppSync Events を含む) の WebSocket 接続とサブスクリプションを簡単に検証するための React アプリです。ブラウザから API キーまたは IAM 認証 (SigV4) を用いた接続を確認できます。

## 必要要件

- Node.js 18 以上
- npm または互換パッケージマネージャ
- AppSync GraphQL API のエンドポイント URL
- 認証情報 (API キーまたは AWS 認証情報)

## セットアップ

```bash
npm install
npm run dev
```

ブラウザで `http://localhost:5173` を開くと UI を利用できます。

## 使い方

1. AppSync の GraphQL エンドポイント (例: `https://xxxxxxxx.appsync-api.ap-northeast-1.amazonaws.com/graphql`) を入力します。
2. 認証方式として `API_KEY` または `IAM (SigV4)` を選択します。
   - API キー認証の場合は API キーを入力します。
   - IAM 認証の場合はアクセスキー ID、シークレットアクセスキー、必要に応じてセッショントークンを入力します。
3. リージョンはエンドポイントから自動推測されますが、必要に応じて編集してください。
4. `接続` ボタンで WebSocket 接続を開始します。ログ領域にハンドシェイクのメッセージが表示されます。
5. サブスクリプション欄に検証したい GraphQL サブスクリプションを入力し、`サブスクライブ開始` を押下すると購読メッセージを送信します。
6. 受信イベントはログ領域に逐次表示されます。`切断` ボタンで接続を閉じられます。

## 注意事項

- ブラウザが `crypto.randomUUID` をサポートしていない場合、ログ ID が生成できません。その際は最新ブラウザをご利用ください。
- IAM 認証で STS など一時クレデンシャルを利用する場合はセッショントークンも入力してください。
- フロントエンドに認証情報を直接入力するため、検証用途のみに利用し、公開環境での利用や共有は避けてください。

## 構成

- React + Vite + TypeScript
- `@aws-sdk/signature-v4` を利用して IAM 認証ヘッダーを生成
- WebSocket サブプロトコル `graphql-ws` を用いた AppSync リアルタイム接続

## 今後の拡張例

- サブスクリプションレスポンスの整形表示
- 変数やヘッダーの任意追加
- 永続化された接続設定の保存
