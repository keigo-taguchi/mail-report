import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RunQuery } from "../src/claude.ts";
import type { Fetch } from "../src/sendgrid.ts";
import { createApp } from "../src/server.ts";
import type { KeyName, KeyStore } from "../src/settings.ts";

export const ID = "mk-2026-12-seminar";
export const good = { headline: "開封率は41.2%で、過去より5.4ポイント高い", finding: "既存顧客だけが伸びた", hypotheses: [{ text: "件名に製品名を入れた", evidence: "内容も違うため断定できない" }], nextTest: { subjectA: "製品Aをお使いの方へ、設定チェック", subjectB: "設定チェック", reason: "製品名の効果を見る" } };
export const result = (extra: object) => ({ type: "result", subtype: "success", is_error: false, session_id: "s1", total_cost_usd: 0.1, result: "", ...extra }) as unknown as SDKMessage;
export const toolUse = { type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__report__compare_segments" }] } } as unknown as SDKMessage;
export const fake = (replies: SDKMessage[]) => {
  const calls: Parameters<RunQuery>[0][] = [];
  const run: RunQuery = async function* (p) { calls.push(p); yield toolUse; yield replies.shift()!; };
  return { run, calls };
};
export const memoryKeys = () => {
  const m = new Map<KeyName, string>();
  const store: KeyStore = { get: async (n) => m.get(n) ?? null, set: async (n, v) => { m.set(n, v); }, delete: async (n) => { m.delete(n); } };
  return { m, store };
};
export const boot = async (o: { runQuery?: RunQuery; fetch?: Fetch } = {}) => {
  const workDir = mkdtempSync(join(tmpdir(), "mail-report-")), keys = memoryKeys();
  const noNetwork: Fetch = async (u) => { throw new Error(`通信しないはず: ${u}`); };
  const app = await createApp({ workDir, keys: keys.store, model: "test", runQuery: o.runQuery, fetch: o.fetch ?? noNetwork });
  const server = app.listen(0), base = `http://127.0.0.1:${server.port}`;
  const raw = (method: string, path: string, body?: object, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    fetch(`${base}/api${path}`, { method, headers: { origin: base, "content-type": "application/json", ...headers }, body: body && JSON.stringify(body), signal });
  const call = async (method: string, path: string, body?: object) => { const r = await raw(method, path, body); return { status: r.status, v: (await r.json()) as any }; };
  return { base, raw, call, workDir, keys: keys.m, close: () => { server.stop(true); app.close(); rmSync(workDir, { recursive: true }); } };
};
