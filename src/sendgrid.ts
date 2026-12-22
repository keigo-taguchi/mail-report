import type { Database } from "bun:sqlite";
import { addDays, lastDay, localDate } from "./dates.ts";
import { type Campaign, listCampaigns, saveStats, type StatRow } from "./db.ts";
import { UserError } from "./errors.ts";

export type Region = "global" | "eu";
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type SendGrid = { key: string; region: Region; fetch?: Fetch; wait?: (ms: number) => Promise<unknown> };

/** 読み取り（GET）しか行わない */
const get = async (sg: SendGrid, path: string, params: [string, string][] = []): Promise<unknown> => {
  const url = `https://api.${sg.region === "eu" ? "eu." : ""}sendgrid.com${path}${params.length ? `?${new URLSearchParams(params)}` : ""}`;
  for (let retry = false; ; retry = true) {
    let r: Response;
    try { r = await (sg.fetch ?? fetch)(url, { headers: { authorization: `Bearer ${sg.key}` }, redirect: "error", signal: AbortSignal.timeout(20_000) }); }
    catch { throw new UserError("SendGrid に接続できませんでした。通信環境を確かめてください", 502); }
    if (r.ok) return r.json();
    if (r.status === 429 && !retry) {
      const reset = Number(r.headers.get("x-ratelimit-reset")) * 1000 - Date.now();
      await (sg.wait ?? Bun.sleep)(Math.min(30_000, Math.max(1_000, reset || 0)));
      continue;
    }
    if (r.status === 401) throw new UserError("SendGrid の API キーが正しくありません", 502);
    if (r.status === 403) throw new UserError("SendGrid の API キーに、統計とカテゴリの読み取り権限がありません", 502);
    if (r.status === 429) throw new UserError("SendGrid の回数制限に達しました。少し待ってから試してください", 502);
    throw new UserError(`SendGrid がエラーを返しました（${r.status}）`, 502);
  }
};

export const checkSendGrid = async (sg: SendGrid) => {
  await get(sg, "/v3/categories", [["limit", "1"]]);
  await get(sg, "/v3/stats", [["start_date", localDate(new Date())]]);
  const { scopes } = (await get(sg, "/v3/scopes").catch(() => ({ scopes: [] }))) as { scopes: string[] };
  return { canSend: scopes.includes("mail.send") };
};

const listCategories = async (sg: SendGrid, prefix: string) => {
  const out: string[] = [], size = 500;
  for (let offset = 0; ; offset += size) {
    const page = (await get(sg, "/v3/categories", [["category", prefix], ["limit", String(size)], ["offset", String(offset)]])) as { category: string }[];
    out.push(...page.map((c) => c.category).filter((c) => c.startsWith(prefix)));
    if (page.length < size) return [...new Set(out)];
  }
};

/** 「配信のid-対象者」または「配信のid-対象者-a」の形だけを、この配信の分とみなす */
export const categoriesOf = (c: Pick<Campaign, "id">, all: string[]) =>
  all.flatMap((category) => {
    const m = category.startsWith(`${c.id}-`) && category.slice(c.id.length + 1).match(/^([a-z0-9]{2,})(?:-([ab]))?$/);
    return m ? [{ category, segment: m[1]!, variant: (m[2] ?? "") as StatRow["variant"] }] : [];
  });

type Day = { date: string; stats: { name: string; metrics: Record<string, number> }[] };

export const refresh = async (db: Database, sg: SendGrid, prefix: string, now = new Date()) => {
  const today = localDate(now), oldest = addDays(today, -390); // 統計は過去13か月分だけ取れる
  const targets = listCampaigns(db).filter((c) => c.sentOn <= today && c.sentOn >= oldest && !(c.statsUntil >= lastDay(c.sentOn)));
  const all = targets.length ? await listCategories(sg, prefix) : [];
  let updated = 0;
  const notFound: string[] = [];
  for (const c of targets) {
    const cats = categoriesOf(c, all);
    if (!cats.length) { notFound.push(c.name); continue; }
    const end = lastDay(c.sentOn) < today ? lastDay(c.sentOn) : today;
    const rows = new Map(cats.map((x) => [x.category, { segment: x.segment, variant: x.variant, delivered: 0, opens: 0, clicks: 0 }]));
    // SendGrid の日付の区切りが日本時間と違っても漏れないよう、1日前から集める。カテゴリは配信ごとに別なので、ほかの配信は混ざらない
    for (let i = 0; i < cats.length; i += 10) { // 1回に指定できるカテゴリは10個まで
      const days = (await get(sg, "/v3/categories/stats", [["start_date", addDays(c.sentOn, -1)], ["end_date", end], ["aggregated_by", "day"], ...cats.slice(i, i + 10).map((x): [string, string] => ["categories", x.category])])) as Day[];
      for (const s of days.flatMap((d) => d.stats)) {
        const row = rows.get(s.name);
        if (!row) continue;
        row.delivered += s.metrics.delivered ?? 0; row.opens += s.metrics.unique_opens ?? 0; row.clicks += s.metrics.unique_clicks ?? 0;
      }
    }
    // 7日目が終わるまでは「集計中」。当日の数字はまだ増えるため、最後の日が過ぎてから完了とする
    saveStats(db, c.id, [...rows.values()], end < today ? end : addDays(today, -1));
    updated++;
  }
  return { updated, notFound };
};
