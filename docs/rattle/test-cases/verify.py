#!/usr/bin/env python3
"""テストデータの検算。Python 3.9 以降の標準ライブラリだけで動く。

  python3 verify.py                          テストデータそのものを検算する
  python3 verify.py --mask ./mr_mask         マスク部品の実行ファイルを試す
  python3 verify.py --aggregate ./mr_aggregate  集計部品の実行ファイルを試す

下の「見本の実装」は、interface.md、masking.md、aggregation.md の決まりを Python で書いたもの。
期待する出力は手で書いてあり、見本の実装と突き合わせて食い違いを見つける。
"""
import argparse, json, pathlib, re, subprocess, sys
from fractions import Fraction

HERE = pathlib.Path(__file__).resolve().parent
MAX_INPUT, MAX_TEXT = 1_048_576, 65_536
MAX_RECORDS = {"mask": 5_000, "aggregate": 1_000}
MAX_COUNT, MAX_SUM = 1_000_000, 10_000_000
EXIT = {"too_large": 11, "unsupported_version": 12, "wrong_operation": 12, "internal": 20}  # ほかは 10


class Bad(Exception):
    def __init__(self, code, line=0):
        self.code, self.line = code, line


# ---- 行の形式（interface.md） ----
UNESCAPE = {"\\\\": "\\", "\\t": "\t", "\\n": "\n", "\\r": "\r"}


def unescape(s, line):
    if "\\" in re.sub(r"\\[\\tnr]", "", s):
        raise Bad("bad_format", line)
    return re.sub(r"\\[\\tnr]", lambda m: UNESCAPE[m[0]], s)


def escape(s):
    return s.replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n").replace("\r", "\\r")


def fields(line, no):
    if re.search(r"[\x00-\x08\x0a-\x1f]", line):
        raise Bad("bad_format", no)
    return line.split("\t")


def read_request(op, raw, take):
    if len(raw) > MAX_INPUT:
        raise Bad("too_large")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise Bad("bad_utf8")
    if not text.endswith("\n") or text.startswith("\ufeff"):
        raise Bad("bad_format")
    lines = text[:-1].split("\n")
    head = fields(lines[0], 1)
    if len(head) != 3 or head[0] != "MRIO":
        raise Bad("bad_format", 1)
    if head[1] != "1":
        raise Bad("unsupported_version", 1)
    if head[2] != op:
        raise Bad("wrong_operation", 1)
    seen, count = set(), 0
    for no, line in enumerate(lines[1:], 2):
        f = fields(line, no)
        if f[0] == "END":
            if len(f) != 2 or f[1] != str(count):
                raise Bad("bad_format", no)
            if no != len(lines):
                raise Bad("bad_format", no + 1)
            return
        if f[0] != "REC" or len(f) != {"mask": 3, "aggregate": 6}[op]:
            raise Bad("bad_format", no)
        count += 1
        if count > MAX_RECORDS[op]:
            raise Bad("too_large", no)
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", f[1]):
            raise Bad("bad_id", no)
        if f[1] in seen:
            raise Bad("duplicate_id", no)
        seen.add(f[1])
        take(f, no)
    raise Bad("bad_format")  # END がない


# ---- 見本の実装: マスク（masking.md 4 章。番号は表の順） ----
HY = "\\-\u2010-\u2015\u2212\u30fc\uff70"  # ハイフン類
G = f"[{HY} ()の、,.]{{0,3}}"  # すき間
START = rf"(?<![0-9])(?<![0-9][{HY}.])"
END = r"(?![0-9])"


def digits(*parts):  # 数字の間に、すき間があってよい並び
    return G.join(parts)


D8 = ["[0-9]"] * 8
MOBILE = digits("0", "[5-9]", "0", *D8)
EMAIL = re.compile(r"(?<![A-Za-z0-9._%+\-])[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+")
ABROAD = re.compile(rf"\+81{G}(?:0{G})?(?:{digits('[5-9]', '0', *D8)}|{digits('[1-9]', *D8)}){END}")
PLAIN_MOBILE = re.compile(rf"{START}0[5-9]0{G}[0-9]{{4}}{G}[0-9]{{4}}{END}")
LEAD = re.compile(r"(?:〒|郵便番号)[ はが:、]{0,3}\Z")  # $ は末尾の改行の手前にも合うので使わない
SEVEN = re.compile(digits(*["[0-9]"] * 7) + END)
POSTAL = re.compile(rf"{START}[0-9]{{3}}[{HY}の][0-9]{{4}}{END}(?![{HY}][0-9])")
LOOSE = re.compile(rf"{START}(?:{MOBILE}{END}|{digits('0', '[1-9]', *D8)}{END})")


def narrow(c):  # 1 文字を 1 文字に対応させるので、位置は変わらない
    return chr(ord(c) - 0xFEE0) if "\uff01" <= c <= "\uff5e" else " " if c == "\u3000" else c


def find(plain, at):
    lead = LEAD.search(plain[max(0, at - 7):at])
    for kind, rule in (("EMAIL", EMAIL), ("PHONE", ABROAD), ("PHONE", PLAIN_MOBILE),
                       ("POSTAL", SEVEN if lead else None), ("POSTAL", POSTAL), ("PHONE", LOOSE)):
        m = rule and rule.match(plain, at)
        if m:
            return kind, m.end()


def key(kind, s):
    if kind == "EMAIL":
        return s.lower()
    d = re.sub(r"[^0-9]", "", s)
    return "0" + re.sub(r"^810?", "", d) if s[0] == "+" else d


def mask(raw):
    numbers, out = {"PHONE": {}, "EMAIL": {}, "POSTAL": {}}, []

    def take(f, no):
        text = unescape(f[2], no)
        if len(text.encode()) > MAX_TEXT:
            raise Bad("too_large", no)
        if re.search(r"\[(PHONE|EMAIL|POSTAL)_[0-9]+\]", text):
            raise Bad("already_masked", no)
        plain, at, made = "".join(map(narrow, text)), 0, ""
        while at < len(text):
            hit = find(plain, at)
            if hit:
                kind, end = hit
                n = numbers[kind].setdefault(key(kind, plain[at:end]), len(numbers[kind]) + 1)
                made, at = made + f"[{kind}_{n}]", end
            else:
                made, at = made + text[at], at + 1
        out.append(f"REC\t{f[1]}\t{escape(made)}\n")

    read_request("mask", raw, take)
    totals = "\t".join(str(len(numbers[k])) for k in ("PHONE", "EMAIL", "POSTAL"))
    return "MRIO\t1\tmask\tok\n" + "".join(out) + f"END\t{len(out)}\t{totals}\n"


# ---- 見本の実装: 集計（aggregation.md）。部品とは違う分数の計算で確かめる ----
def show(x, signed=False):
    if x is None:
        return "-"
    n = int(abs(x) * 10 + Fraction(1, 2))  # 0.1 刻みに四捨五入。ちょうど半分は 0 から遠い側
    sign = "" if n == 0 else "-" if x < 0 else "+" if signed else ""
    return f"{sign}{n // 10}.{n % 10}"


def aggregate(raw):
    total, used = {"now": [0, 0, 0], "past": [0, 0, 0]}, set()

    def take(f, no):
        if f[2] not in total or not all(re.fullmatch(r"0|[1-9][0-9]{0,8}", v) for v in f[3:]):
            raise Bad("bad_format", no)
        d, o, c = map(int, f[3:])
        if max(d, o, c) > MAX_COUNT:
            raise Bad("too_large", no)
        if o > d or c > d:
            raise Bad("inconsistent_count", no)
        used.add(f[2])
        total[f[2]] = [a + b for a, b in zip(total[f[2]], (d, o, c))]
        if total[f[2]][0] > MAX_SUM:
            raise Bad("too_large", no)

    read_request("aggregate", raw, take)
    if "now" not in used:
        raise Bad("missing_now")

    def rate(who, i):
        return Fraction(100 * total[who][i], total[who][0]) if total[who][0] else None

    vals = [(f"{w}_{n}", total[w][i]) for w in ("now", "past") for i, n in enumerate(("delivered", "opens", "clicks"))]
    vals += [(f"{w}_{n}_rate", show(rate(w, i))) for w in ("now", "past") for i, n in ((1, "open"), (2, "click"))]
    for i, n in ((1, "open"), (2, "click")):
        a, b = rate("now", i), rate("past", i)
        vals.append((f"{n}_diff", show(None if a is None or b is None else a - b, True)))
    return "MRIO\t1\taggregate\tok\n" + "".join(f"VAL\t{k}\t{v}\n" for k, v in vals) + f"END\t{len(vals)}\n"


def reference(op, raw):
    try:
        return 0, {"mask": mask, "aggregate": aggregate}[op](raw).encode()
    except Bad as e:
        return EXIT.get(e.code, 10), f"MRIO\t1\t{op}\terror\nERR\t{e.code}\t{e.line}\nEND\t0\n".encode()


# ---- 返事の形の確認（本体側が行う確認と同じ内容） ----
def shape_problem(op, raw, status, out):
    text = out.decode("utf-8")
    if not text.endswith("\n") or "\r" in text:
        return "末尾の改行がない、または CR がある"
    lines = [x.split("\t") for x in text[:-1].split("\n")]
    if status:
        good = lines[0] == ["MRIO", "1", op, "error"] and len(lines) == 3 and lines[1][0] == "ERR" and len(lines[1]) == 3
        return None if good and lines[2] == ["END", "0"] else "失敗の返事の形が違う"
    if lines[0] != ["MRIO", "1", op, "ok"] or lines[-1][:2] != ["END", str(len(lines) - 2)]:
        return "成功の返事の最初か最後の行が違う"
    if op == "mask":
        ids = [x.split("\t")[1] for x in raw.decode().split("\n") if x.startswith("REC\t")]
        if [x[1] for x in lines[1:-1]] != ids:
            return "id の数か順番が違う"
        body = "\n".join(x[2] for x in lines[1:-1])
        for kind, n in zip(("PHONE", "EMAIL", "POSTAL"), lines[-1][2:]):
            if {int(x) for x in re.findall(rf"\[{kind}_(\d+)\]", body)} != set(range(1, int(n) + 1)):
                return f"{kind} の番号に抜けがある"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mask")
    ap.add_argument("--aggregate")
    args = ap.parse_args()
    exes = {"mask": args.mask, "aggregate": args.aggregate}
    cases, failed, ran = json.loads((HERE / "cases.json").read_text("utf-8")), 0, 0
    listed = {c[k] for c in cases for k in ("input", "expected") if k in c}
    found = {p.relative_to(HERE).as_posix() for op in exes for p in (HERE / op).iterdir()}
    if listed != found:
        sys.exit(f"cases.json とファイルが合わない: {sorted(listed ^ found)}")
    for c in cases:
        op = c["operation"]
        if any(exes.values()) and not exes[op]:
            continue
        ran += 1
        if "input" in c:
            raw = (HERE / c["input"]).read_bytes()
        else:  # 大きすぎる入力は、ファイルに置かずここで作る
            raw = f"MRIO\t1\tmask\nREC\tu1\t{c['repeat'][0] * c['repeat'][1]}\nEND\t1\n".encode()
        want, noise = (c["exit"], (HERE / c["expected"]).read_bytes()), b""
        problem = shape_problem(op, raw, *want)
        if exes[op]:
            try:
                p = subprocess.run([str(pathlib.Path(exes[op]).resolve())], input=raw, capture_output=True, timeout=5, env={})
                got, noise = (p.returncode, p.stdout), p.stderr
            except subprocess.TimeoutExpired:
                got = "時間切れ"
        else:
            got = reference(op, raw)
        if problem or got != want or noise:
            failed += 1
            print(f"NG {op} {c['name']} {problem or ''}{' 標準エラー出力が空でない' if noise else ''}\n  期待: {want}\n  実際: {got}")
    print(f"{ran} 件中 {ran - failed} 件が一致")
    sys.exit(1 if failed or not ran else 0)


if __name__ == "__main__":
    main()
