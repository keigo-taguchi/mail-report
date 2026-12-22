import { mkdirSync } from "node:fs";
import page from "./page.html" with { type: "text" };
import appJs from "./app.txt" with { type: "text" };
import { analyze, ask } from "./analyze.ts";
import type { Env, Progress, RunQuery } from "./claude.ts";
import { importCampaigns } from "./csv.ts";
import { addDays, lastDay } from "./dates.ts";
import { getCampaign, getReport, isReady, listCampaigns, listGroups, loadSample, openDb, saveGroups, summarize } from "./db.ts";
import { campaignIdOf, cancel, categoriesFor, checksOf, createDraft, deleteDraft, type Draft, editDraft, getDraft, hashOf, listDrafts, reserve, sync, testSend, writeDraft } from "./drafts.ts";
import { UserError } from "./errors.ts";
import { httpSender, practiceSender, type Sender } from "./sender.ts";
import { checkSendGrid, type Fetch, refresh } from "./sendgrid.ts";
import { KEY_NAMES, type KeyName, type KeyStore, loadSettings, mergeSettings, type Settings } from "./settings.ts";

export type AppOptions = { workDir: string; keys: KeyStore; model: string; cliPath?: string; runQuery?: RunQuery; fetch?: Fetch };

const HEADERS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store",
};
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: HEADERS });
const describe = (e: unknown): [string, number] => {
  if (e instanceof UserError) return [e.message, e.status];
  console.error(e);
  return ["問題が起きました。詳しくは、アプリを起動した画面の表示を見てください", 500];
};
const str = (v: unknown, max: number, what: string) => {
  if (typeof v !== "string" || v.length > max) throw new UserError(`${what}は${max}文字までで入力してください`);
  return v.trim();
};

export const createApp = async (o: AppOptions) => {
  mkdirSync(o.workDir, { recursive: true, mode: 0o700 });
  const settingsPath = `${o.workDir}/settings.json`;
  let settings: Settings = await loadSettings(settingsPath);
  const keys = Object.fromEntries(await Promise.all(KEY_NAMES.map(async (n) => [n, await o.keys.get(n)]))) as Record<KeyName, string | null>;
  // 見本と実際のデータは別のファイルに分け、混ざらないようにする
  const dbs = { sample: openDb(`${o.workDir}/mail-report.sqlite`), live: openDb(`${o.workDir}/live.sqlite`) };
  loadSample(dbs.sample);

  const db = () => dbs[settings.mode];
  const doFetch: Fetch = o.fetch ?? fetch;
  const env = (): Env => ({ db: db(), workDir: o.workDir, budgetUsd: settings.budgetUsd, model: o.model, claudeKey: keys.claude ?? undefined, cliPath: o.cliPath, runQuery: o.runQuery });
  const sender = (): Sender | null => settings.mode === "sample" ? practiceSender(dbs.sample) : settings.senderUrl && keys.sender ? httpSender(settings.senderUrl, keys.sender, doFetch) : null;
  const needSender = () => { const s = sender(); if (!s) throw new UserError("設定で送信システムをつないでください"); return s; };

  const state = () => ({
    settings, keys: Object.fromEntries(KEY_NAMES.map((n) => [n, keys[n] !== null])), sender: sender()?.kind ?? null, groups: listGroups(db()),
  });
  const draftView = (d: Draft) => {
    const { sessionId: _, reservationId: __, testedHash, ...rest } = d;
    const hash = hashOf(d);
    return { ...rest, hash, tested: testedHash === hash, checks: checksOf(db(), d, settings.prefix), categories: categoriesFor(d, settings.prefix), plannedId: campaignIdOf(d, settings.prefix), resultOn: d.sendAt ? addDays(d.sendAt.slice(0, 10), 7) : "", practice: settings.mode === "sample" };
  };

  const setKey = async (name: KeyName, value: string) => {
    if (!value) { await o.keys.delete(name); keys[name] = null; return "登録を消しました"; }
    if (/[^\x21-\x7e]/.test(value)) throw new UserError("キーに使えない文字が入っています");
    let message = "接続できました";
    if (name === "sendgrid") {
      const { canSend } = await checkSendGrid({ key: value, region: settings.region, fetch: doFetch });
      message = canSend ? "統計を読めました。ただし、このキーはメール送信もできます。読み取りだけのキーに替えることをおすすめします" : "統計を読めました";
    } else if (name === "claude") {
      const r = await doFetch("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": value, "anthropic-version": "2023-06-01" }, redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => null);
      if (!r) throw new UserError("Claude に接続できませんでした", 502);
      if (!r.ok) throw new UserError(r.status === 401 ? "Claude の API キーが正しくありません" : `Claude がエラーを返しました（${r.status}）`, 502);
    } else {
      if (!settings.senderUrl) throw new UserError("先に送信システムの URL を保存してください");
      saveGroups(dbs.live, await httpSender(settings.senderUrl, value, doFetch).groups());
    }
    await o.keys.set(name, value);
    keys[name] = value;
    return message;
  };

  const setSettings = async (change: unknown) => {
    const next = mergeSettings(settings, change);
    // 送り先が変わったら、前の相手のトークンを新しい相手に渡さない
    if (next.senderUrl !== settings.senderUrl && keys.sender) { await o.keys.delete("sender"); keys.sender = null; }
    settings = next;
    await Bun.write(settingsPath, JSON.stringify(settings, null, 2));
  };

  let busy: string | null = null; // Claude の二重起動で費用がかさむのを防ぐ
  const exclusive = async <T>(work: () => Promise<T>): Promise<T> => {
    if (busy) throw new UserError("ほかの処理が動いています。終わってから試してください", 409);
    busy = "on";
    try { return await work(); } finally { busy = null; }
  };
  const stream = (req: Request, id: string) => {
    const campaign = getCampaign(db(), id)!;
    if (!isReady(db(), campaign)) throw new UserError("7日分の数字がそろってから分析できます", 409);
    if (busy) throw new UserError("ほかの処理が動いています。終わってから試してください", 409);
    const stop = new AbortController(), enc = new TextEncoder();
    req.signal.addEventListener("abort", () => stop.abort(), { once: true });
    return new Response(new ReadableStream({
      async start(out) {
        const send = (v: Progress | { type: "done" } | { type: "error"; message: string }) => { if (!stop.signal.aborted) out.enqueue(enc.encode(`${JSON.stringify(v)}\n`)); };
        try { await exclusive(() => analyze(env(), campaign, send, stop.signal)); send({ type: "done" }); }
        catch (e) { if (!stop.signal.aborted) send({ type: "error", message: describe(e)[0] }); }
        if (!stop.signal.aborted) out.close();
      },
      cancel() { stop.abort(); },
    }), { headers: { ...HEADERS, "content-type": "application/x-ndjson; charset=utf-8" } });
  };

  const api = async (req: Request, path: string): Promise<Response> => {
    const at = `${req.method} ${path}`;
    const body = async () => { const v: unknown = await req.json().catch(() => null); if (!v || typeof v !== "object") throw new UserError("送られた内容を読めません"); return v as Record<string, unknown>; };
    if (at === "GET /state") return json(state());
    if (at === "POST /settings") { if (busy) throw new UserError("処理が終わってから変えてください", 409); await setSettings(await body()); return json(state()); }
    if (at === "POST /keys") {
      const b = await body(), name = KEY_NAMES.find((n) => n === b.name);
      if (!name) throw new UserError("キーの種類が正しくありません");
      const message = await setKey(name, str(b.value, 500, "キー"));
      return json({ message, state: state() });
    }
    if (at === "POST /import") {
      if (settings.mode !== "live") throw new UserError("見本データを使っている間は読み込めません");
      return json({ count: importCampaigns(db(), str((await body()).csv, 5_000_000, "CSV"), settings.prefix) });
    }
    if (at === "POST /refresh") {
      if (settings.mode !== "live") throw new UserError("見本データを使っている間は取り込めません");
      const s = sender(), problems: string[] = [];
      for (const d of s ? listDrafts(db()) : []) await sync(db(), s!, d.id).catch((e) => problems.push(`${d.name}：${describe(e)[0]}`));
      if (!keys.sendgrid) throw new UserError("設定で SendGrid のキーを登録してください");
      const sg = { key: keys.sendgrid, region: settings.region, fetch: doFetch };
      return json({ ...(await exclusive(() => refresh(db(), sg, settings.prefix))), problems });
    }
    if (at === "GET /campaigns")
      return json({
        campaigns: listCampaigns(db()).map((c) => ({ id: c.id, name: c.name, sentOn: c.sentOn, openRate: c.statsUntil ? summarize(db(), c).total.openRate : "", ready: isReady(db(), c), readyOn: addDays(lastDay(c.sentOn), 1), analyzed: getReport(db(), c.id) !== null })),
        drafts: listDrafts(db()).map((d) => ({ id: d.id, name: d.name, status: d.status, sendAt: d.sendAt, count: d.count })),
      });
    const c = path.match(/^\/campaigns\/([\w-]+)(?:\/(analyze|ask))?$/);
    if (c) {
      const campaign = getCampaign(db(), c[1]!);
      if (!campaign) throw new UserError("見つかりません", 404);
      if (req.method === "GET" && !c[2]) {
        const r = getReport(db(), campaign.id);
        return json({ campaign, summary: summarize(db(), campaign), report: r && { createdAt: r.createdAt, costUsd: r.costUsd, analysis: r.analysis } });
      }
      if (req.method === "POST" && c[2] === "analyze") return stream(req, campaign.id);
      if (req.method === "POST" && c[2] === "ask") {
        const q = str((await body()).question, 500, "質問");
        if (!q) throw new UserError("質問を入力してください");
        return json(await exclusive(() => ask(env(), campaign, q, req.signal)));
      }
    }
    if (at === "POST /drafts") return json(draftView(createDraft(db(), str((await body()).fromCampaign ?? "", 200, "配信"))));
    const d = path.match(/^\/drafts\/([\w-]+)(?:\/(write|count|test|reserve|cancel|sync))?$/);
    if (d) {
      const id = d[1]!, act = `${req.method} ${d[2] ?? ""}`.trim();
      getDraft(db(), id);
      if (act === "GET") return json(draftView(getDraft(db(), id)));
      if (act === "PUT") return json(draftView(editDraft(db(), id, await body())));
      if (act === "DELETE") { deleteDraft(db(), id); return json({}); }
      if (act === "POST write") { const i = str((await body()).instruction ?? "", 500, "指示"); const r = await exclusive(() => writeDraft(env(), id, i, req.signal)); return json({ draft: draftView(r.draft), costUsd: r.costUsd }); }
      if (act === "POST count") return json(await needSender().count(getDraft(db(), id).groupId));
      if (act === "POST test") return json(draftView(await testSend(db(), needSender(), id, settings)));
      if (act === "POST reserve") { const b = await body(); return json(draftView(await reserve(db(), needSender(), id, settings, { hash: String(b.hash), count: Number(b.count) }))); }
      if (act === "POST cancel") return json(draftView(await cancel(db(), needSender(), id)));
      if (act === "POST sync") return json(draftView(await sync(db(), needSender(), id)));
    }
    throw new UserError("使えない操作です", 404);
  };

  return {
    listen: (port: number) => Bun.serve({
      hostname: "127.0.0.1", port, maxRequestBodySize: 8_000_000,
      async fetch(req, srv) {
        const url = new URL(req.url), host = req.headers.get("host") ?? "";
        // ほかのサイトから、このPCのアプリを操作されないようにする
        if (host !== `127.0.0.1:${srv.port}` && host !== `localhost:${srv.port}`) return json({ error: "このアドレスからは使えません" }, 403);
        if (req.method !== "GET" && req.headers.get("origin") !== `http://${host}`) return json({ error: "アプリの画面から操作してください" }, 403);
        if (req.method === "GET" && url.pathname === "/") return new Response(page as unknown as string, { headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } });
        if (req.method === "GET" && url.pathname === "/app.js") return new Response(appJs, { headers: { ...HEADERS, "content-type": "text/javascript; charset=utf-8" } });
        if (!url.pathname.startsWith("/api/")) return json({ error: "見つかりません" }, 404);
        srv.timeout(req, 0); // Claude の返事を待つ間に切れないようにする
        try { return await api(req, url.pathname.slice(4)); }
        catch (e) { const [error, status] = describe(e); return json({ error }, status); }
      },
    }),
    close: () => { dbs.sample.close(); dbs.live.close(); },
  };
};
