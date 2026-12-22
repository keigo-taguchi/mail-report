import type { Database } from "bun:sqlite";
import { z } from "zod";
import { add } from "./stats.ts";
import { listCampaigns, listGroups } from "./db.ts";
import { UserError } from "./errors.ts";
import type { Fetch } from "./sendgrid.ts";

export type Message = { subjects: { a: string; b?: string }; body: string };
export type Reservation = Message & { group: string; categories: { a: string; b?: string }; sendAt: string; confirmedCount: number };
export type SendStatus = "reserved" | "sending" | "sent" | "cancelled" | null;
/** 相手に届いたかどうか分からない失敗。勝手にやり直さず、状態を確かめてもらう */
export class UnknownOutcome extends UserError { constructor() { super("送信システムから返事がなく、結果が分かりません。「状態を確かめる」を押してください", 502); } }

/** 既存の送信システムとの約束。宛先のメールアドレスは一切やりとりしない */
export type Sender = {
  kind: "practice" | "http";
  groups(): Promise<{ id: string; name: string }[]>;
  count(group: string): Promise<{ total: number; excluded: number; deliverable: number }>;
  test(m: Message): Promise<void>;
  reserve(id: string, r: Reservation): Promise<void>;
  cancel(id: string): Promise<void>;
  status(id: string): Promise<SendStatus>;
};

/** 見本データ用。予約の記録だけを行い、メールは送らない */
export const practiceSender = (db: Database, now = () => new Date()): Sender => {
  const find = (id: string) => db.query<{ content: string; sendAt: string; cancelled: number }, [string]>("SELECT * FROM practice WHERE id = ?").get(id);
  return {
    kind: "practice",
    groups: async () => listGroups(db),
    count: async (group) => {
      const last = listCampaigns(db)[0];
      const total = last ? add(db.query<{ delivered: number; opens: number; clicks: number }, [string, string]>("SELECT delivered, opens, clicks FROM stats WHERE campaignId = ? AND segment = ?").all(last.id, group)).delivered : 0;
      const excluded = Math.round(total / 100);
      return { total, excluded, deliverable: total - excluded };
    },
    test: async () => {},
    reserve: async (id, r) => {
      const old = find(id);
      if (old && old.content !== JSON.stringify(r)) throw new UserError("同じ予約番号で、内容の違う予約があります", 409);
      if (!old) db.prepare("INSERT INTO practice (id, content, sendAt) VALUES (?, ?, ?)").run(id, JSON.stringify(r), r.sendAt);
    },
    cancel: async (id) => {
      const x = find(id);
      if (x && !x.cancelled && new Date(x.sendAt) <= now()) throw new UserError("送信が始まっているため、取り消せません", 409);
      db.prepare("INSERT INTO practice VALUES (?, '', '', 1) ON CONFLICT (id) DO UPDATE SET cancelled = 1").run(id);
    },
    status: async (id) => { const x = find(id); return !x ? null : x.cancelled ? "cancelled" : new Date(x.sendAt) <= now() ? "sent" : "reserved"; },
  };
};

const groupsSchema = z.object({ groups: z.array(z.object({ id: z.string().regex(/^[a-z0-9]{2,}$/), name: z.string().min(1).max(100) })).max(500) });
const countSchema = z.object({ total: z.number().int().min(0), excluded: z.number().int().min(0), deliverable: z.number().int().min(0) });
const statusSchema = z.object({ status: z.enum(["reserved", "sending", "sent", "cancelled"]) });

/** docs/sending-api.md の約束で、既存の送信システムと通信する */
export const httpSender = (base: string, token: string, doFetch: Fetch = fetch, timeoutMs = 15_000): Sender => {
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
    let r: Response, text: string;
    try {
      r = await doFetch(`${base.replace(/\/+$/, "")}${path}`, { method, redirect: "error", signal: AbortSignal.timeout(timeoutMs), headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      text = await r.text();
    } catch { throw new UnknownOutcome(); }
    if (r.status >= 500) throw new UnknownOutcome();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { throw new UnknownOutcome(); }
    if (r.status === 401 || r.status === 403) throw new UserError("送信システムに認証を断られました。設定のトークンを確かめてください", 502);
    return { status: r.status, json };
  };
  const ok = async (method: string, path: string, body?: unknown) => {
    const { status, json } = await call(method, path, body);
    if (status >= 200 && status < 300) return json;
    const why = (json as { error?: unknown } | null)?.error;
    throw new UserError(`送信システムに断られました${typeof why === "string" ? `：${why.slice(0, 200)}` : `（${status}）`}`, status === 409 ? 409 : 502);
  };
  const read = <T>(schema: z.ZodType<T>, v: unknown): T => {
    const r = schema.safeParse(v);
    if (!r.success) throw new UserError("送信システムの返事の形が、決めた形と違います", 502);
    return r.data;
  };
  const at = (id: string) => `/reservations/${encodeURIComponent(id)}`;
  return {
    kind: "http",
    groups: async () => read(groupsSchema, await ok("GET", "/groups")).groups,
    count: async (group) => {
      const c = read(countSchema, await ok("POST", "/count", { group }));
      if (c.total - c.excluded !== c.deliverable) throw new UserError("送信システムが返した人数の合計が合いません", 502);
      return c;
    },
    test: async (m) => { await ok("POST", "/test", m); },
    reserve: async (id, r) => { read(statusSchema, await ok("PUT", at(id), r)); },
    cancel: async (id) => { await ok("DELETE", at(id)); },
    status: async (id) => {
      const { status, json } = await call("GET", at(id));
      if (status === 404) return null;
      if (status !== 200) throw new UserError(`送信システムに断られました（${status}）`, 502);
      return read(statusSchema, json).status;
    },
  };
};
