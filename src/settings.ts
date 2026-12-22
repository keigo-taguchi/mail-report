import { z } from "zod";
import { UserError } from "./errors.ts";

export const settingsSchema = z.object({
  mode: z.enum(["sample", "live"]).default("sample"),
  budgetUsd: z.number().min(0.1).max(20).default(1),
  prefix: z.string().regex(/^[a-z0-9]+-$/, "カテゴリの始まりは mk- のように、半角の英小文字か数字とハイフンにしてください").default("mk-"),
  region: z.enum(["global", "eu"]).default("global"),
  senderUrl: z.string().default("").refine((v) => {
    if (v === "") return true;
    if (!URL.canParse(v)) return false;
    const u = new URL(v);
    return !u.username && !u.search && !u.hash && (u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)));
  }, "送信システムの URL は https:// で始まるものにしてください"),
});
export type Settings = z.infer<typeof settingsSchema>;

export const loadSettings = async (path: string): Promise<Settings> => {
  const f = Bun.file(path);
  return settingsSchema.parse((await f.exists()) ? await f.json() : {});
};
export const mergeSettings = (now: Settings, change: unknown): Settings => {
  const r = settingsSchema.safeParse({ ...now, ...(change as object) });
  if (!r.success) throw new UserError(r.error.issues[0]?.message ?? "設定が正しくありません");
  return r.data;
};

export const KEY_NAMES = ["sendgrid", "claude", "sender"] as const;
export type KeyName = (typeof KEY_NAMES)[number];
export type KeyStore = { get(n: KeyName): Promise<string | null>; set(n: KeyName, v: string): Promise<void>; delete(n: KeyName): Promise<void> };

/** OS のキー保管機能に入れる。ファイルや DB には書かない */
export const osKeys: KeyStore = {
  get: (name) => Bun.secrets.get({ service: "mail-report", name }),
  set: async (name, value) => { await Bun.secrets.set({ service: "mail-report", name, value }); },
  delete: async (name) => { await Bun.secrets.delete({ service: "mail-report", name }); },
};
