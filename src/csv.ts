import type { Database } from "bun:sqlite";
import { isDate } from "./dates.ts";
import { upsertCampaign } from "./db.ts";
import { UserError } from "./errors.ts";

/** 引用符、改行、カンマを含む値に対応した読み取り */
export const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (quoted) throw new UserError("CSV の引用符が閉じていません");
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
};

/** 1行でも誤りがあれば、何も登録しない */
export const importCampaigns = (db: Database, text: string, prefix: string) => {
  const [head, ...rows] = parseCsv(text);
  const at = (name: string) => (head ?? []).findIndex((h) => h.trim() === name);
  const missing = ["id", "name", "sentOn", "subject", "body"].filter((n) => at(n) < 0);
  if (missing.length) throw new UserError(`CSV の1行目に ${missing.join("、")} の列がありません`);
  if (!rows.length) throw new UserError("CSV に配信が1件もありません");
  const seen = new Set<string>();
  const list = rows.map((r, i) => {
    const v = (n: string) => (at(n) < 0 ? "" : (r[at(n)] ?? "").trim());
    const c = { id: v("id"), name: v("name"), sentOn: v("sentOn").replaceAll("/", "-").replace(/-(\d)(?=-|$)/g, "-0$1"), subject: v("subject"), subjectB: v("subjectB"), body: v("body") };
    const bad = (why: string) => new UserError(`CSV の ${i + 1} 件目の配信：${why}`);
    if (!c.id.startsWith(prefix) || !/^[a-z0-9-]+$/.test(c.id)) throw bad(`id は ${prefix} で始まる半角の英小文字、数字、ハイフンにしてください`);
    if (seen.has(c.id)) throw bad(`id「${c.id}」が重複しています`);
    if (!isDate(c.sentOn)) throw bad("sentOn は 2026-12-08 の形にしてください");
    if (!c.name || !c.subject) throw bad("name と subject は空にできません");
    seen.add(c.id);
    return c;
  });
  db.transaction(() => list.forEach((c) => upsertCampaign(db, c)))();
  return list.length;
};
