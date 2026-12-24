# ビルドマシンの準備

公式リポジトリ https://github.com/anthropics/rattle のコミット `3237c1496bb7566637d2bacf51c67d8c984d4e56`（2026-12-17、"Initial release"）を読んでまとめました。確認日は 2026-12-22 です。この時点で、`main` のコミットはこの 1 つだけ、リリースは 0 件でした。

3 章と 4 章の手順は、2026-12-22 に Windows 11 の WSL2（Ubuntu 24.04）で試し、そのとおりに動きました。結果は 7 章にあります。まだ確かめていないところには「未確認」と付けています。

## 1. マシンの条件

| 項目 | 条件 | 出典 |
|---|---|---|
| OS と CPU | x86-64 の Linux、AVX2 が使えること | `rattle/README.md` Getting started |
| CPU の細かい条件 | x86-64-v3 に当たるもの。証明は Linux 6.18 のふるまいを前提にしている | `rattle/docs/THREAT_MODEL.md` |
| メモリー | コンパイラのビルドに 32 GiB。その後の利用だけなら 16 GiB | `rattle/README.md` |
| ディスク | 約 10 GB。公式のテストを全部動かすなら 100 GB | 同上 |
| 時間 | コンパイラのビルドに、12 コアと 32 GiB で 4〜6 時間 | 同上 |
| ネットワーク | 必要 | 同上 |
| 道具 | gcc、rustup、Bash 4.4 以降、GNU の基本コマンド（coreutils 8.31 以降）、`bazel` という名前で入れた Bazelisk | 同上 |

- 取得したリポジトリは、履歴を 1 つに絞っても約 1 GB、約 59,000 ファイルでした（Mac で計測）。
- 使う Linux の種類（Ubuntu など）は、公式に指定がありません。WSL2 の Ubuntu 24.04 で動くことを確かめました。
- Docker などのコンテナの中で動くかは未確認です。
- 8 コアなど、12 コア未満での所要時間は未確認です。
- Mac の Docker や Rosetta で x86-64 をまねて動かす方法は、公式に記載がありません。未確認なので、x86-64 の実機か仮想マシンを使ってください。

条件は次で確かめられます。いずれも一般的な Linux のコマンドです。

```bash
uname -sm; nproc; free -g; df -h .; grep -m1 -ow avx2 /proc/cpuinfo
```

`Linux x86_64` と `avx2` が出れば、OS と CPU の条件は満たしています。

## 2. 安全のための前提

公式に、次のように書かれています。

- 研究段階のもので、保守も外からの変更の受け付けもしていません。
- 安全性の監査を受けていないので、本番での利用や、信頼できないコードの検証には使わないこと。
- 証明を省いたビルドでは、安全なはずのコードでもメモリーを壊すことがあります。
- 公式のテストは未検証のプログラムを動かすので、隔離した環境で動かすことが勧められています。
- AnTT と Bazel のキャッシュを、信頼できない人や処理と共有しないこと。

このため、ビルドマシンには本物の通話、顧客情報、API キーを置かないでください。使うのはダミーデータだけです。

## 3. コンパイラを作る

リポジトリを取得し、資料と同じコミットに合わせます。

```bash
git clone https://github.com/anthropics/rattle.git
```

```bash
cd rattle && git checkout 3237c1496bb7566637d2bacf51c67d8c984d4e56
```

以下は、取得したリポジトリの中の `rattle/` フォルダで行います（`rattle/rattle/`）。隣の `antt/` と `x86-model/` も使うので、フォルダの並びは変えません。

```bash
cd rattle
```

```bash
(cd ../antt && rustup target add x86_64-unknown-linux-musl)
```

```bash
./bootstrap.sh
```

- 4〜6 時間かかります。途中で 1 時間ほど何も表示されないことがありますが、正常です。接続が切れても続くように、`tmux` などの中で動かしてください。
- 一部の関数がコンパイルされないという表示が出ますが、無害と書かれています。
- 最後に `Stages 4 and 5 are equal. The compiler is build/rattle, and no theorem covers it.` と SHA-256 が出れば成功です。できたものは `build/rattle` です。
- Rust の版は `antt/rust-toolchain.toml` が `nightly-2026-08-15` に、Bazel の版は `rattle/.bazelversion` が 9.3.1 に決めています。

できた `build/rattle` の SHA-256、かかった時間、マシンの条件を、作業の記録に残してください。

## 4. 動くことを確かめる

### 段階 1: 公式のサンプル

`rattle/` フォルダで動かします。

```bash
echo hello | bazel run //tests/programs/cat
```

標準入力をそのまま標準出力に写すプログラムを、証明を確かめてから動かします。`hello` と出れば成功です。初回は論理と標準ライブラリの検査があり、12 コアで約 5 分と書かれています。

今回の部品も「標準入力を読み、標準出力に書き、終了コードを返す」ので、この確認がいちばん近い土台になります。

```bash
bazel test //tests/runner/stack:stack_test
```

`#[test]` の付いた関数を動かす、公式の例です。

### 段階 2: 自分のフォルダの最小のプログラム

公式の `rattle/tests/outside` をまねて、別のフォルダに 4 つのファイルを作ります。公式の文書にあるのは、`.bazelversion` を写すことと、ラベルを `@rattle//…` と書くことです。`tests/outside` の説明にある確認は `bazel build --nobuild :program` までですが、**外のフォルダから証明つきでビルドし、動かせることを確かめました**（2026-12-22）。

`.bazelversion`:

```
9.3.1
```

`MODULE.bazel`（`path` は、自分のフォルダから見た `rattle/rattle` の場所に変える）:

```
bazel_dep(name = "rattle")
local_path_override(
    module_name = "rattle",
    path = "../rattle/rattle",
)
```

`BUILD.bazel`:

```
load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "program",
    deps = ["@rattle//library/std"],
)
```

`src/main.rt`（公式の `rattle/tests/programs/hello/src/main.rt` の本文と同じ）:

```rattle
#![dialect(Rust)]

use std::io::{self, Write};
use std::process::ExitCode;

fn main() -> io::Result<ExitCode> {
    let text = "hello\n";
    io::stdout().write_all(text.as_bytes())?;
    Ok(ExitCode::SUCCESS)
}
```

まず公式と同じ確認をし、通ったら動かします。

```bash
bazel build --nobuild :program
```

```bash
bazel run :program
```

外のフォルダからうまくいかないときは、公式の `rattle/` フォルダの中に部品のフォルダを置き、`//library/std` のように書く方法に切り替えてください。公式のサンプルはすべてこの形です。

`rattle/.bazelrc` には `build --@rules_rust//rust/toolchain/channel=nightly` などの設定があります。外のフォルダには、この設定がなくても動きました。

## 5. ビルドの種類

| やり方 | 証明 | 使いどころ |
|---|---|---|
| `bazel build` | 確かめる | 仕上げ。成否は Bazel の終了コードで見る。失敗しても前回の実行ファイルが残るため、ファイルの有無で判断しない |
| `bazel run //PACKAGE:NAME.dev` | 変えたところだけ | 書いている途中。合格の判定にはならない |
| 規則に `proved = False` | 省く | 動きを急いで見たいとき。何も保証されない |
| `rattle build --unproved` | 省く | 同上。Bazel なしで動く |

規則に `o3 = True` を足すと、速い実行ファイルになります。できた実行ファイルは `bazel-bin/PACKAGE/NAME` です。

実行ファイルは起動時に 256 MiB のアドレス空間を予約します。`ulimit -v` をそれより小さくすると、何も言わずに `SIGSEGV` で落ちます。

## 6. 部品を作るときに使えるもの

次は、上のコミットのソースにあることを確かめました。場所は `rattle/library/` からの相対です。部品で使ったのは、標準入出力、`take`、`from_utf8`、終了コードと、`std::collections` の `BTreeMap` と `BTreeSet` です。

| 用途 | 使うもの | 場所 |
|---|---|---|
| 標準入力 | `std::io::stdin()`、`Read` の `read_to_end` | `std/src/io/input.rt` |
| 読む量の上限 | `Read` の `take(limit: u64)` | `std/src/io/read.rt` |
| 標準出力 | `std::io::stdout()`、`Write` の `write_all` | `std/src/io/streams.rt`、`output.rt` |
| UTF-8 の確認 | `std::str::from_utf8`、`String::from_utf8` | `core/src/str/utf8.rt`、`std/src/string.rt` |
| 文字列 | `as_bytes`、`push`、`push_str`、`split_once`、`strip_prefix`、`parse` | `core/src/str/`、`std/src/string.rt` |
| 終了コード | `main` から `u8` か `ExitCode` を返す。`std::process::exit(code: i32)` もある | `std/src/process.rt` |

次は、標準ライブラリに**ありません**。

- JSON の読み書き、正規表現
- TLS
- ほかのプロセスの起動（`Command`）。公式が「ない」と明記しています

書き方の選び方は次のとおりです。

- 最初は、先頭に `#![dialect(Rust)]` を付けた Rust 風の書き方で始めます。桁あふれや範囲外の読み取りは異常終了になり、多くの場合は手書きの証明なしで、メモリーの安全までは確かめられます。
- 近い例は `rattle/tests/first_programs/settings_parser`（行を読み分ける）、`rattle/tests/programs/cat`（標準入出力の証明）、`rattle/tests/programs/head`（1 行目だけを写す）です。
- ただし、公式に「安全なコードでも証明を作れないことがある」と書かれています。その場合は書き方を変えるか、手で証明します。
- AI に手伝わせるときは、公式の `skills/rattle` と `skills/antt` を読ませます。Rattle は Rust ではないので、Rust の知識だけで書かせないでください。

読む順番は、`rattle/docs/GUIDE.md`、`rattle/tests/dialect/README.md`、`skills/rattle/SKILL.md`、必要になったら `rattle/docs/REFERENCE.md` です。
## 7. 作業の記録（2026-12-22）

| 項目 | 結果 |
|---|---|
| マシン | Core i7-12700（12 コア、20 スレッド）、メモリー 64 GB。WSL2 の上限は 48 GB（`.wslconfig` の `memory=48GB`） |
| OS | Windows 11 の WSL2、Ubuntu 24.04、gcc 13.3 |
| コンパイラのビルド | 約 2 時間 5 分。うち段階 1（Stage 1）が約 80 分 |
| `build/rattle` の SHA-256 | `f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0` |
| 公式の `cat` | `hello` が返った。初回 225 秒 |
| 外のフォルダの最小のプログラム | `hello` が出た。初回 174 秒。ほとんどが標準ライブラリの検査で、フォルダごとに 1 回かかる |
| 部品のビルド | 証明を省かずに通った。手書きの証明は使っていない。初回 193 秒 |

部品は、`mail-report` と公式の `rattle` を同じフォルダに並べて置き、`mail-report/rattle/` でビルドします。Windows 側（`/mnt/c`）ではなく、Linux 側のフォルダに置いて試しました。

```bash
bazel build //...
```

```bash
python3 ../docs/rattle/test-cases/verify.py --mask bazel-bin/mask/mr_mask --aggregate bazel-bin/aggregate/mr_aggregate
```

確かめたこと:

- `verify.py` の 44 件がすべて一致した。
- 見本の実装と、架空のデータで作ったランダムな依頼（壊れた依頼を含む）を比べ、マスク約 24.9 万件、集計約 18.8 万件がすべて一致した。
- 上限いっぱいの依頼は、試した中でいちばん遅いもので約 30 ミリ秒だった。
- 集計は、本体の見本データと乱数の計 3,003 件で、本体の `compare` と率と差が一致した。

比べる途中で、見本の実装の誤りを 1 つ見つけて直した。`郵便番号` と番号の間に改行があっても郵便番号と読んでいた（正規表現の `$` が末尾の改行の手前にも合うため）。仕様の文章は変えていない。

## 8. Mac と Windows で動かす

Rattle が作れるのは x86-64 Linux 用の実行ファイルだけです。Mac と Windows 用は、**同じソースを通常の Rust でビルドします**。部品のソースは、Rattle と Rust の両方が読める書き方（`.rs`）にしてあります。

| 作るもの | 道具 | 使いみち |
|---|---|---|
| Linux 用 | Rattle と Bazel（4 章） | 証明の確認 |
| Mac、Windows 用 | Rust と Cargo | アプリから使う |

[rustup](https://rustup.rs) を入れ、使う OS の PC で、`mail-report/rattle/` の中で実行します。Windows では、rustup の案内に従って Visual Studio の C++ ビルドツールも入れます。外部のパッケージは使いません。

```bash
cargo build --release
```

`target/release/` に `mr_mask` と `mr_aggregate`（Windows は `.exe` 付き）ができます。次で確かめます。Windows では `python3` を `python` に、ファイル名を `.exe` 付きに変えます。

```bash
python3 ../docs/rattle/test-cases/verify.py --mask target/release/mr_mask --aggregate target/release/mr_aggregate
```

**証明との関係。** Rattle が証明するのは、Rattle で作った Linux 用のものです。Mac と Windows 用の実行ファイルには証明が付きません。メモリーの安全は通常の Rust の検査によります（`unsafe` は使っていません）。桁あふれを異常終了にする設定は `Cargo.toml` で Rattle とそろえています。ソースを直したら、Rattle のビルドと、使う OS での `verify.py` の両方をやり直してください。

`.rs` のファイルには、Rattle の `requires` や `ensures` を書けません。約束を書いて証明したい関数は `.rt` に分ける必要があり、その部分は Rust ではビルドできなくなります。

確かめたこと（2026-12-23）:

| OS | 結果 |
|---|---|
| Windows 11（x64） | WSL から作った `.exe`（`x86_64-pc-windows-gnu`）を Windows で動かし、`verify.py` の 44 件と、ランダムな依頼（マスク約 2.4 万件、集計約 1.3 万件）がすべて一致。上限いっぱいの依頼は最大約 72 ミリ秒 |
| Windows（MSVC） | コンパイルの検査（`cargo check`）まで。実行は未確認 |
| Mac（Apple シリコン、macOS 27.3） | Rust 1.100.1 の `cargo build --release` で作り、`verify.py` の 44 件と、ランダムな依頼（マスク 3 万件、集計 1.5 万件）がすべて一致。上限（1,048,576 バイト）近くのマスクの依頼は、6 種類を 5 回ずつ試し、起動の時間を含めて最大約 19 ミリ秒 |
| Mac（Intel） | コンパイルの検査（`cargo check`）まで。**実行は未確認** |
| Linux（x64） | Rust で作ったものと、Rattle で作り直したものの両方で 44 件が一致 |
