import { afterEach, expect, test } from "bun:test";
import { problemsOf, reportTools } from "../src/analyze.ts";
import type { RunQuery } from "../src/claude.ts";
import { getCampaign, loadSample, openDb, saveStats, summarize, upsertCampaign } from "../src/db.ts";
import { add, beyondChance, compare, percent, points } from "../src/stats.ts";
import { unknownNumbers } from "../src/verify.ts";
import { boot, fake, good, ID, result, toolUse } from "./helpers.ts";

let app: Awaited<ReturnType<typeof boot>> | undefined;
afterEach(() => { app?.close(); app = undefined; });
const sample = () => { const db = openDb(":memory:"); loadSample(db); return db; };

test("率と差の計算", () => {
  const s = (part: number, whole: number) => ({ part, whole });
  expect([percent(s(0, 0)), percent(s(0, 5)), percent(s(5, 5)), percent(s(1, 3))]).toEqual(["計算できない", "0.0%", "100.0%", "33.3%"]);
  expect(percent(s(23, 80))).toBe("28.8%"); // 小数で計算すると 28.7% になる
  expect(points(s(4120, 10000), s(17410, 48600))).toBe("+5.4ポイント");
  expect(points(s(23, 80), s(0, 80))).toBe("+28.8ポイント");
  expect(points(s(0, 80), s(23, 80))).toBe("-28.8ポイント");
  expect(points(s(3500, 10000), s(3504, 10000))).toBe("0.0ポイント");
  expect(points(s(1, 2), s(0, 0))).toBe("比べられない");
  expect(compare(add([]), add([])).openRate).toBe("計算できない");
  expect(beyondChance([412, 1000], [358, 1000])).toBe(true);
  expect(beyondChance([5, 10], [4, 10])).toBe(false);
});
test("見本データの集計が画面案と同じ", () => {
  const db = sample(); loadSample(db);
  const s = summarize(db, getCampaign(db, ID)!);
  expect([s.total.openRate, s.total.pastOpenRate, s.total.openDiff, s.total.clickRate, s.pastCount, s.ab]).toEqual(["41.2%", "35.8%", "+5.4ポイント", "3.1%", 5, null]);
  expect(s.segments.map((x) => [x.segment, x.openRate, x.pastOpenRate])).toEqual([["既存顧客", "53.0%", "40.0%"], ["見込み客", "33.3%", "33.0%"]]);
  const first = summarize(db, getCampaign(db, "mk-2026-09-tips")!);
  expect([first.pastCount, first.total.openDiff]).toEqual([0, "比べられない"]);
});
test("件名AとBを比べ、過去は同じ対象者だけと比べる", () => {
  const db = sample(), id = "mk-2027-02-check";
  upsertCampaign(db, { id, name: "確認", sentOn: "2027-02-02", subject: "Aの件名", subjectB: "Bの件名", body: "" });
  const row = (variant: "a" | "b", opens: number) => ({ segment: "existing", variant, delivered: 1980, opens, clicks: 100 });
  saveStats(db, id, [row("a", 990), row("b", 792)], "2027-02-08");
  const s = summarize(db, getCampaign(db, id)!);
  expect(s.ab).toMatchObject({ openRateA: "50.0%", openRateB: "40.0%", openDiffAminusB: "+10.0ポイント", openDiffNote: "偶然だけでは起きにくい差" });
  expect(s.total.pastOpenRate).toBe("42.6%"); // 直近5回の既存顧客だけ：8350 ÷ 19600
});
test("集計にない数字を見つける", () => {
  const src = '"41.2%" "+5.4ポイント" "10,000人"';
  expect(unknownNumbers("41.2%、５.４ポイント、10000人、過去5回", src)).toEqual([]);
  expect(unknownNumbers("約41%で1.5倍、42.0 %", src)).toEqual(["41%", "1.5倍", "42%"]);
});
test("結論の数字と次の件名を確かめる", () => {
  const db = sample(), c = getCampaign(db, ID)!, check = (x: object) => problemsOf({ ...good, ...x }, db, c).join();
  expect(check({})).toBe("");
  expect(check({ headline: "開封率は過去より高い" })).toContain("+5.4ポイント");
  expect(check({ nextTest: { ...good.nextTest, subjectB: c.subject } })).toContain("送信済み");
  expect(check({ nextTest: { ...good.nextTest, subjectB: good.nextTest.subjectA } })).toContain("同じです");
});
test("ツールは読み取りだけで、ほかの配信は見られない", () => {
  const db = sample(), tools = reportTools(db, getCampaign(db, "mk-2026-10-update")!);
  expect(tools.map((t) => t.name)).toEqual(["get_campaign_stats", "compare_segments", "get_email_content"]);
  expect((tools[2]!.inputSchema as any).campaignId.safeParse(ID).success).toBe(false);
});
test("分析して保存し、質問は同じ会話の続きになる", async () => {
  const f = fake([result({ structured_output: good }), result({ session_id: "s2", total_cost_usd: 0.15, result: "クリック率は3.1%です" })]);
  app = await boot({ runQuery: f.run });
  const lines = (await (await app.raw("POST", `/campaigns/${ID}/analyze`)).text()).trim().split("\n").map((l) => JSON.parse(l).type);
  expect(lines).toEqual(["tool", "check", "done"]);
  expect(f.calls[0]!.options).toMatchObject({ tools: [], allowedTools: ["mcp__report__*"], permissionMode: "dontAsk", settingSources: [], strictMcpConfig: true, maxBudgetUsd: 1 });
  expect((await app.call("POST", `/campaigns/${ID}/ask`, { question: "クリックは？" })).v).toEqual({ answer: "クリック率は3.1%です", costUsd: expect.closeTo(0.05) });
  expect(f.calls[1]!.options.resume).toBe("s1");
  const { v } = await app.call("GET", `/campaigns/${ID}`);
  expect(v.report.costUsd).toBeCloseTo(0.15); // 再開した会話の費用を二重に数えない
  expect(v.report.sessionId).toBeUndefined();
});
test("合わない数字は一度だけ直させ、残れば保存しない", async () => {
  const bad = result({ structured_output: { ...good, headline: "開封率は99.9%" } }), f = fake([bad, bad]);
  app = await boot({ runQuery: f.run });
  const out = await (await app.raw("POST", `/campaigns/${ID}/analyze`)).text();
  expect(out).toContain('"retry"'); expect(out).toContain("保存しませんでした");
  expect(f.calls[1]!.prompt).toContain("99.9%"); expect(f.calls[1]!.options.maxBudgetUsd).toBeCloseTo(0.9);
  expect((await app.call("GET", `/campaigns/${ID}`)).v.report).toBeNull();
});
test("ほかのサイトからの操作と不正な入力を断る", async () => {
  const f = fake([]); app = await boot({ runQuery: f.run });
  for (const method of ["POST", "PUT", "DELETE"]) expect((await app.raw(method, `/campaigns/${ID}/analyze`, {}, { origin: "https://evil.example" })).status).toBe(403);
  expect((await fetch(app.base, { headers: { host: "evil.example" } })).status).toBe(403);
  expect((await app.call("POST", `/campaigns/${ID}/ask`, { question: "あ".repeat(501) })).status).toBe(400);
  expect((await app.call("POST", "/campaigns/none/analyze")).status).toBe(404);
  expect(f.calls.length).toBe(0);
});
test("やめると Claude 側も止まり、次の分析ができる", async () => {
  let aborted = false, first = true;
  const run: RunQuery = async function* ({ options }) {
    if (!first) { yield result({ structured_output: good }); return; }
    first = false;
    yield toolUse;
    await new Promise((_, no) => options.abortController!.signal.addEventListener("abort", () => { aborted = true; no(new Error("aborted")); }));
  };
  app = await boot({ runQuery: run });
  const c = new AbortController(), r = await app.raw("POST", `/campaigns/${ID}/analyze`, undefined, {}, c.signal);
  await r.body!.getReader().read();
  expect((await app.call("POST", `/campaigns/${ID}/analyze`)).status).toBe(409);
  c.abort(); await Bun.sleep(200);
  expect(aborted).toBe(true);
  expect(await (await app.raw("POST", `/campaigns/${ID}/analyze`)).text()).toContain('"done"');
});
