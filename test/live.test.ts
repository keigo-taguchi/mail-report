import { afterEach, expect, test } from "bun:test";
import { importCampaigns, parseCsv } from "../src/csv.ts";
import { addDays, localDate } from "../src/dates.ts";
import { getCampaign, isReady, openDb, upsertCampaign } from "../src/db.ts";
import { categoriesOf, type Fetch, refresh } from "../src/sendgrid.ts";
import { boot, fake, good, ID, result } from "./helpers.ts";

let app: Awaited<ReturnType<typeof boot>> | undefined;
afterEach(() => { app?.close(); app = undefined; });
const LINK = "https://example.com/check", future = `${addDays(localDate(new Date()), 30)}T10:00`;
const mail = { name: "設定チェック", slug: "check", memo: "設定を3つ確認してほしい", link: LINK, subjectA: "製品Aをお使いの方へ、設定チェック", subjectB: "設定チェック", body: `ご確認ください\n${LINK}`, groupId: "existing", sendAt: future };

/** docs/sending-api.md のとおりに動く、偽の送信システム */
const fakeSystem = () => {
  const s = { reservations: new Map<string, { status: string; body: string }>(), tests: [] as any[], seen: [] as string[], deliverable: 3960, lose: "" as "" | "before" | "after" };
  const handle: Fetch = async (url, init) => {
    const u = new URL(url), at = `${init?.method} ${u.pathname}`;
    s.seen.push(at);
    if ((init?.headers as any).authorization !== "Bearer tok") return Response.json({ error: "no" }, { status: 401 });
    if (at === "GET /mail/groups") return Response.json({ groups: [{ id: "existing", name: "既存顧客" }] });
    if (at === "POST /mail/count") return Response.json({ total: 4000, excluded: 4000 - s.deliverable, deliverable: s.deliverable });
    if (at === "POST /mail/test") { s.tests.push(JSON.parse(String(init!.body))); return Response.json({}); }
    const id = u.pathname.split("/").pop()!, now = s.reservations.get(id);
    if (init?.method === "PUT") {
      if (s.lose === "before") throw new Error("timeout");
      if (now?.status === "cancelled" || (now && now.body !== init.body)) return Response.json({ error: "使えない番号です" }, { status: 409 });
      s.reservations.set(id, { status: "reserved", body: String(init.body) });
      if (s.lose === "after") throw new Error("timeout");
      return Response.json({ status: "reserved" });
    }
    if (init?.method === "DELETE") {
      if (now?.status === "sending" || now?.status === "sent") return Response.json({ error: "送信が始まっています" }, { status: 409 });
      s.reservations.set(id, { status: "cancelled", body: now?.body ?? "" }); return Response.json({ status: "cancelled" });
    }
    return now ? Response.json({ status: now.status }) : Response.json({}, { status: 404 });
  };
  return { s, handle };
};
const live = async (runQuery?: any) => {
  const sys = fakeSystem();
  app = await boot({ fetch: sys.handle, runQuery });
  await app.call("POST", "/settings", { mode: "live", senderUrl: "https://send.example/mail/" });
  expect((await app.call("POST", "/keys", { name: "sender", value: "tok" })).status).toBe(200);
  const id = (await app.call("POST", "/drafts", {})).v.id as string;
  return { ...sys, id, d: `/drafts/${id}`, a: app };
};
const ready = async () => {
  const x = await live();
  await x.a.call("PUT", x.d, mail);
  const { v } = await x.a.call("POST", `${x.d}/test`);
  expect(v.tested).toBe(true);
  return { ...x, confirm: { hash: v.hash, count: 3960 } };
};

test("CSV の引用符、改行、日付の形を読み、誤りがあれば何も登録しない", () => {
  expect(parseCsv('\uFEFFa,b\r\n"1,2","x ""y""\nz"\r\n\r\n')).toEqual([["a", "b"], ["1,2", 'x "y"\nz']]);
  const db = openDb(":memory:"), head = "id,name,sentOn,subject,body\n";
  expect(importCampaigns(db, `${head}mk-a,A,2026/1/5,件名,"本文\n2行目"\n`, "mk-")).toBe(1);
  expect(getCampaign(db, "mk-a")).toMatchObject({ sentOn: "2026-01-05", body: "本文\n2行目" });
  expect(() => importCampaigns(db, `${head}mk-b,B,2026-01-05,件名,\nmk-c,C,2026-02-30,件名,\n`, "mk-")).toThrow("CSV の 2 件目");
  expect(getCampaign(db, "mk-b")).toBeNull();
  expect(() => importCampaigns(db, "id,name\nmk-a,A", "mk-")).toThrow("sentOn");
  expect(() => importCampaigns(db, `${head}other,A,2026-01-05,件名,`, "mk-")).toThrow("mk-");
});

test("カテゴリ名から対象者と件名案を見分ける", () => {
  const all = ["mk-x-existing", "mk-x-existing-a", "mk-x-existing-b", "mk-x-y-existing", "mk-xx-existing", "mk-x"];
  expect(categoriesOf({ id: "mk-x" }, all).map((c) => `${c.segment}/${c.variant}`)).toEqual(["existing/", "existing/a", "existing/b"]);
});

test("SendGrid の7日分を合計し、途中の配信は集計中のままにする", async () => {
  const db = openDb(":memory:"), base = { subject: "s", subjectB: "", body: "" }, urls: URL[] = [];
  upsertCampaign(db, { ...base, id: "mk-done", name: "完了", sentOn: "2026-12-01" });
  upsertCampaign(db, { ...base, id: "mk-new", name: "途中", sentOn: "2026-12-18" });
  upsertCampaign(db, { ...base, id: "mk-none", name: "なし", sentOn: "2026-12-02" });
  upsertCampaign(db, { ...base, id: "mk-old", name: "古い", sentOn: "2024-01-01" });
  let limited = true;
  const sg: Fetch = async (url, init) => {
    const u = new URL(url); urls.push(u);
    expect(init?.method ?? "GET").toBe("GET"); expect((init!.headers as any).authorization).toBe("Bearer k");
    if (limited) { limited = false; return new Response("", { status: 429 }); }
    if (u.pathname === "/v3/categories") return Response.json(["mk-done-existing", "mk-new-existing", "zz"].map((category) => ({ category })));
    const name = u.searchParams.getAll("categories")[0]!;
    return Response.json([1, 2].map((i) => ({ date: `2026-12-0${i}`, stats: [{ type: "category", name, metrics: { delivered: 100, unique_opens: 30, unique_clicks: 5, opens: 999, clicks: 999 } }] })));
  };
  const conf = { key: "k", region: "global" as const, fetch: sg, wait: async () => {} };
  expect(await refresh(db, conf, "mk-", new Date(2026, 11, 20, 12))).toEqual({ updated: 2, notFound: ["なし"] });
  const stats = urls.filter((u) => u.pathname.endsWith("/stats")).map((u) => [u.searchParams.get("start_date"), u.searchParams.get("end_date")]);
  expect(stats.sort()).toEqual([["2026-11-30", "2026-12-07"], ["2026-12-17", "2026-12-20"]]);
  expect(db.query("SELECT delivered, opens, clicks FROM stats WHERE campaignId = 'mk-done'").get()).toEqual({ delivered: 200, opens: 60, clicks: 10 });
  expect([isReady(db, getCampaign(db, "mk-done")!), isReady(db, getCampaign(db, "mk-new")!)]).toEqual([true, false]);
  urls.length = 0; await refresh(db, conf, "mk-", new Date(2026, 11, 25, 12));
  expect(urls.some((u) => u.search.includes("mk-done-existing"))).toBe(false); // 完了した分は取り直さない
  expect(isReady(db, getCampaign(db, "mk-new")!)).toBe(true);
});

test("キーは確かめてから保管し、画面やファイルに出さない", async () => {
  const f: Fetch = async (url) => url.includes("anthropic") ? new Response("", { status: 401 }) : url.endsWith("/v3/scopes") ? Response.json({ scopes: ["mail.send"] }) : Response.json([]);
  app = await boot({ fetch: f });
  expect((await app.call("POST", "/keys", { name: "claude", value: "bad-key" })).status).toBe(502);
  const ok = await app.call("POST", "/keys", { name: "sendgrid", value: "secret-key" });
  expect(ok.v.message).toContain("読み取りだけ"); expect(JSON.stringify(ok.v)).not.toContain("secret-key");
  expect([...app.keys]).toEqual([["sendgrid", "secret-key"]]);
  await app.call("POST", "/settings", { budgetUsd: 2 });
  expect(await Bun.file(`${app.workDir}/settings.json`).text()).not.toContain("secret-key");
  for (const bad of [{ budgetUsd: 0 }, { senderUrl: "http://send.example" }, { prefix: "MK" }]) expect((await app.call("POST", "/settings", bad)).status).toBe(400);
});

test("Claude の下書きは、リンクと数字を確かめてから反映する", async () => {
  const w = (body: string, extra = {}) => result({ structured_output: { subjectA: "製品Aをお使いの方へ、設定チェック", subjectB: "設定チェック", body }, ...extra });
  const f = fake([result({ structured_output: good }), w("99%の人が満足 https://evil.example"), w(`3つ確認してください ${LINK}`, { total_cost_usd: 0.15 }), w(`短い文 ${LINK}`, { total_cost_usd: 0.2 })]);
  app = await boot({ runQuery: f.run });
  await (await app.raw("POST", `/campaigns/${ID}/analyze`)).text();
  const { v } = await app.call("POST", "/drafts", { fromCampaign: ID }), d = `/drafts/${v.id}`;
  expect(v.subjectB).toBe("設定チェック");
  expect((await app.call("POST", `${d}/write`, {})).v.error).toContain("伝えたいこと");
  await app.call("PUT", d, { memo: mail.memo, link: LINK });
  const one = await app.call("POST", `${d}/write`, {});
  expect(f.calls[2]!.prompt).toContain("99%"); expect(f.calls[2]!.prompt).toContain(LINK);
  expect(one.v.draft.body).toBe(`3つ確認してください ${LINK}`); expect(one.v.costUsd).toBeCloseTo(0.15);
  const two = await app.call("POST", `${d}/write`, { instruction: "短く" });
  expect(f.calls[3]!.options.resume).toBe("s1"); expect(two.v.costUsd).toBeCloseTo(0.05); expect(two.v.draft.costUsd).toBeCloseTo(0.2);
  expect(f.calls.every((c) => Object.keys(c.options.mcpServers!).every((k) => k === "report"))).toBe(true);
});

test("確認からテスト送信、予約、取り消しまで", async () => {
  const x = await ready();
  expect(x.s.tests).toEqual([{ subjects: { a: mail.subjectA, b: mail.subjectB }, body: mail.body }]);
  const r = await x.a.call("POST", `${x.d}/reserve`, x.confirm);
  expect(r.v.status).toBe("reserved");
  const [sent] = [...x.s.reservations.values()], month = future.slice(0, 7);
  expect(JSON.parse(sent!.body)).toEqual({ subjects: { a: mail.subjectA, b: mail.subjectB }, body: mail.body, group: "existing", categories: { a: `mk-${month}-check-existing-a`, b: `mk-${month}-check-existing-b` }, sendAt: new Date(future).toISOString(), confirmedCount: 3960 });
  expect((await x.a.call("PUT", x.d, { body: "変更" })).status).toBe(409);
  expect((await x.a.call("DELETE", x.d)).status).toBe(409);
  expect((await x.a.call("POST", `${x.d}/reserve`, x.confirm)).status).toBe(409);
  expect((await x.a.call("POST", `${x.d}/cancel`)).v).toMatchObject({ status: "draft", tested: false });
  expect([...x.s.reservations.values()].map((v) => v.status)).toEqual(["cancelled"]);
});

test("テスト後の変更、人数の変化、不備があれば予約しない", async () => {
  const x = await ready();
  x.s.deliverable = 3950;
  expect((await x.a.call("POST", `${x.d}/reserve`, x.confirm)).v.error).toContain("3950人に変わりました");
  x.s.deliverable = 3960;
  const changed = await x.a.call("PUT", x.d, { subjectA: "変えた件名" });
  expect(changed.v.tested).toBe(false);
  expect((await x.a.call("POST", `${x.d}/reserve`, x.confirm)).v.error).toContain("内容が変わりました");
  expect((await x.a.call("POST", `${x.d}/reserve`, { ...x.confirm, hash: changed.v.hash })).v.error).toContain("テスト送信");
  for (const bad of [{ sendAt: "2020-01-01T10:00" }, { body: "リンクなし" }, { body: `${LINK} https://other.example` }, { groupId: "nobody" }, { slug: "だめ" }]) {
    await x.a.call("PUT", x.d, { ...mail, ...bad });
    expect((await x.a.call("POST", `${x.d}/test`)).status).toBe(400);
  }
  expect(x.s.reservations.size).toBe(0);
});

test("返事が届かないときは二重に予約せず、状態を確かめて続ける", async () => {
  const x = await ready();
  x.s.lose = "after"; // 予約は成立したが、返事が届かなかった
  expect((await x.a.call("POST", `${x.d}/reserve`, x.confirm)).v.error).toContain("状態を確かめる");
  expect((await x.a.call("GET", x.d)).v.status).toBe("reserving");
  expect((await x.a.call("POST", `${x.d}/reserve`, x.confirm)).status).toBe(409);
  expect((await x.a.call("POST", `${x.d}/sync`)).v.status).toBe("reserved");
  expect(x.s.reservations.size).toBe(1);
});
test("予約が届いていなければ、その番号を使えなくしてから下書きに戻す", async () => {
  const x = await ready();
  x.s.lose = "before";
  await x.a.call("POST", `${x.d}/reserve`, x.confirm);
  expect((await x.a.call("POST", `${x.d}/sync`)).v.status).toBe("draft");
  expect([...x.s.reservations.values()].map((v) => v.status)).toEqual(["cancelled"]);
});
test("送信が終わると、結果を待つ配信として一覧に入る", async () => {
  const x = await ready();
  await x.a.call("POST", `${x.d}/reserve`, x.confirm);
  const r = [...x.s.reservations.values()][0]!;
  r.status = "sending";
  expect((await x.a.call("POST", `${x.d}/cancel`)).v.error).toContain("送信が始まっています");
  r.status = "sent";
  expect((await x.a.call("POST", `${x.d}/sync`)).v.status).toBe("sent");
  const { v } = await x.a.call("GET", "/campaigns");
  expect(v.drafts).toEqual([]); expect(v.campaigns).toMatchObject([{ id: `mk-${future.slice(0, 7)}-check`, ready: false }]);
});
test("送信先を変えるとトークンを消し、見本では外に通信しない", async () => {
  const x = await live();
  await x.a.call("POST", "/settings", { senderUrl: "https://other.example" });
  expect(x.a.keys.has("sender")).toBe(false);
  expect((await x.a.call("POST", `${x.d}/count`)).v.error).toContain("つないで");
  const n = x.s.seen.length;
  await x.a.call("POST", "/settings", { mode: "sample" });
  const id = (await x.a.call("POST", "/drafts", {})).v.id, d = `/drafts/${id}`;
  await x.a.call("PUT", d, mail);
  const t = await x.a.call("POST", `${d}/test`);
  expect((await x.a.call("POST", `${d}/count`)).v).toEqual({ total: 4000, excluded: 40, deliverable: 3960 });
  expect((await x.a.call("POST", `${d}/reserve`, { hash: t.v.hash, count: 3960 })).v).toMatchObject({ status: "reserved", practice: true });
  expect(x.s.seen.length).toBe(n);
});
