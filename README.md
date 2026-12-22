# メール分析

配信したメールの開封率を Claude が分析し、1枚のレポートと次の件名案を作ります。その案からメールを書き、確認して、送信を予約できます。
自分の PC だけで動きます（127.0.0.1 以外からは開けません）。

## 起動

```bash
mise install
mise exec -- bun install
mise exec -- bun run start
```

表示された URL（http://127.0.0.1:4310）を開きます。最初は架空の見本データで、予約しても何も送られません。

1つの実行ファイルにもできます（約430MB。Claude 本体を含みます）。

```bash
mise exec -- bun run build
```

`dist/` にできるのは、ビルドした PC と同じ OS 向けのものです。ほかの OS 向けは、その OS の PC で作ってください。起動するとブラウザが開きます。作った直後の1回目だけ、開くまで数秒かかることがあります。
ほかの人に配るときは、OS の警告を避けるため、開発者の署名（Mac は公証も）が別に必要です。

## 実際の配信で使う

1. 「設定」で「実際の配信を使う」を選ぶ。
2. SendGrid の API キーを登録する。権限は**統計とカテゴリの読み取りだけ**にする。
3. Claude の API キーを登録する。登録しなければ、この PC の Claude Code のログインを使う（自分で使うときだけ。人に配るときは API キーにする）。
4. 「配信一覧」で、過去の配信を CSV で登録し、「開封率を取り込む」を押す。
5. 送信まで使うときは、[送信システムの受け口](docs/sending-api.md) を用意し、URL とトークンを登録する。

### カテゴリの付け方

送信するとき、SendGrid のカテゴリを `配信のid-対象者` にします。件名を2つ試すときは、最後に `-a` か `-b` を付けます。
例：`mk-2026-12-seminar-existing`、`mk-2027-02-check-existing-a`

### CSV の形

1行目は `id,name,sentOn,subject,body`。件名を2つ試した配信は `subjectB` の列も使えます。文字コードは UTF-8 か Shift_JIS です。

```csv
id,name,sentOn,subject,body
mk-2026-12-seminar,冬の活用セミナー,2026-12-08,セミナーのご案内,"本文
2行目"
```

### 数字の見方

- 配信日から7日分を合計します。そろうまでは分析できず、過去との比較にも入れません。
- SendGrid から取れるのは過去13か月分です。
- 開封率には、メールアプリの自動開封が含まれます。
- 過去との比較は、同じ対象者グループだけを使います。

## Claude に任せること、任せないこと

- Claude が使えるのは、集計結果、対象者別の比較、件名と本文を読む3つの道具だけです。送信の道具は渡していません。
- 率や差はコードで計算します。Claude の文に集計と合わない数字があれば1回直させ、残れば保存しません。
- 送信の予約には、テスト送信と、人による人数と日時の確認が必要です。文面を変えると、テスト送信からやり直しです。
- メールアドレスはこのアプリに入りません。件名、本文、集計した数字は Claude に送られます。

## データの置き場所

| 起動のしかた | 場所 |
|---|---|
| `bun run start` | `data/` |
| 実行ファイル（Mac） | `~/Library/Application Support/mail-report` |
| 実行ファイル（Windows） | `%APPDATA%\mail-report` |

キーは OS のキー保管機能に入れ、ファイルには書きません。

環境変数：`PORT`（既定 4310）、`MAIL_REPORT_DATA`（データの場所）、`MAIL_REPORT_MODEL`（既定 claude-opus-5-6）、`MAIL_REPORT_NO_OPEN`（ブラウザを開かない）。費用の上限は「設定」で変えます。

## 開発

```bash
mise exec -- bun run test
mise exec -- bun run typecheck
```

| ファイル | 役割 |
|---|---|
| `src/claude.ts` | Agent SDK の呼び出し、費用の上限、結果の確認とやり直し |
| `src/analyze.ts`、`src/verify.ts` | 分析、質問、Claude に渡す道具、数字の照合 |
| `src/drafts.ts` | 下書き、確認項目、テスト送信、予約、取り消し |
| `src/sender.ts` | 送信システムとの通信と、見本用の送信先 |
| `src/sendgrid.ts`、`src/csv.ts` | 開封率の取り込み、過去の配信の登録 |
| `src/db.ts`、`src/stats.ts` | 保存と集計 |
| `src/server.ts`、`src/page.html`、`src/app.txt` | 画面 |

## まだないもの

- Dialpad の取り込み
- 自動開封を除いた開封率（SendGrid の Event Webhook と、受け取るサーバーが必要）
- 複数人で同じデータを見るサーバー版
- 個人情報を隠す部品（設計は [docs/rattle](docs/rattle/README.md)）
