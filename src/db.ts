import { Database } from "bun:sqlite";
import { lastDay } from "./dates.ts";
import { SAMPLE } from "./sample.ts";
import { add, compare, type Counts } from "./stats.ts";
import type { Analysis } from "./analyze.ts";

export type Campaign = { id: string; name: string; sentOn: string; subject: string; subjectB: string; body: string; statsUntil: string };
export type StatRow = Counts & { segment: string; variant: "" | "a" | "b" };
const PAST = 5;

export const openDb = (path: string) => {
  const db = new Database(path, { create: true, strict: true });
  const columns = (t: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  db.exec("PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS campaigns (id TEXT PRIMARY KEY, name TEXT NOT NULL, sentOn TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL)");
  for (const c of ["subjectB", "statsUntil"]) if (!columns("campaigns").includes(c)) db.exec(`ALTER TABLE campaigns ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
  // 最初の試作の表には件名案（A/B）の列がない。中身は取り込み直せるので作り直す
  if (columns("stats").length && !columns("stats").includes("variant")) db.exec("DROP TABLE stats");
  db.exec(`CREATE TABLE IF NOT EXISTS stats (
      campaignId TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, segment TEXT NOT NULL, variant TEXT NOT NULL CHECK (variant IN ('', 'a', 'b')),
      delivered INTEGER NOT NULL CHECK (delivered >= 0), opens INTEGER NOT NULL CHECK (opens >= 0), clicks INTEGER NOT NULL CHECK (clicks >= 0),
      PRIMARY KEY (campaignId, segment, variant));
    CREATE TABLE IF NOT EXISTS reports (
      campaignId TEXT PRIMARY KEY REFERENCES campaigns(id), createdAt TEXT NOT NULL, sessionId TEXT NOT NULL, costUsd REAL NOT NULL, analysis TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS drafts (
      id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK (status IN ('draft', 'reserving', 'reserved', 'sent')), updatedAt TEXT NOT NULL,
      name TEXT NOT NULL, slug TEXT NOT NULL, memo TEXT NOT NULL, link TEXT NOT NULL, subjectA TEXT NOT NULL, subjectB TEXT NOT NULL, body TEXT NOT NULL,
      groupId TEXT NOT NULL, sendAt TEXT NOT NULL, fromCampaign TEXT NOT NULL, sessionId TEXT NOT NULL, costUsd REAL NOT NULL,
      testedHash TEXT NOT NULL, reservationId TEXT NOT NULL, campaignId TEXT NOT NULL, count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS practice (id TEXT PRIMARY KEY, content TEXT NOT NULL, sendAt TEXT NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0);`);
  return db;
};

export const saveGroups = (db: Database, list: { id: string; name: string }[]) =>
  db.transaction(() => { for (const g of list) db.prepare("INSERT OR REPLACE INTO groups VALUES (?, ?)").run(g.id, g.name); })();

export const upsertCampaign = (db: Database, c: Omit<Campaign, "statsUntil">) =>
  db.prepare(`INSERT INTO campaigns (id, name, sentOn, subject, subjectB, body) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET statsUntil = CASE WHEN sentOn = excluded.sentOn THEN statsUntil ELSE '' END,
      name = excluded.name, sentOn = excluded.sentOn, subject = excluded.subject, subjectB = excluded.subjectB, body = excluded.body`)
    .run(c.id, c.name, c.sentOn, c.subject, c.subjectB, c.body);

export const saveStats = (db: Database, campaignId: string, rows: StatRow[], until: string) =>
  db.transaction(() => {
    db.prepare("DELETE FROM stats WHERE campaignId = ?").run(campaignId);
    for (const r of rows) db.prepare("INSERT INTO stats VALUES (?, ?, ?, ?, ?, ?)").run(campaignId, r.segment, r.variant, r.delivered, r.opens, r.clicks);
    db.prepare("UPDATE campaigns SET statsUntil = ? WHERE id = ?").run(until, campaignId);
  })();

export const loadSample = (db: Database) => {
  saveGroups(db, [{ id: "existing", name: "既存顧客" }, { id: "prospect", name: "見込み客" }]);
  for (const x of SAMPLE) {
    upsertCampaign(db, { ...x, subjectB: "" });
    saveStats(db, x.id, Object.entries(x.segments).map(([segment, v]) => ({ segment, variant: "" as const, ...v })), lastDay(x.sentOn));
  }
};

export const listCampaigns = (db: Database) => db.query<Campaign, []>("SELECT * FROM campaigns ORDER BY sentOn DESC, id").all();
export const getCampaign = (db: Database, id: string) => db.query<Campaign, [string]>("SELECT * FROM campaigns WHERE id = ?").get(id);
export const listGroups = (db: Database) => db.query<{ id: string; name: string }, []>("SELECT * FROM groups ORDER BY id").all();
const statsOf = (db: Database, id: string) => db.query<StatRow, [string]>("SELECT segment, variant, delivered, opens, clicks FROM stats WHERE campaignId = ? ORDER BY segment, variant").all(id);

/** 7日分がそろい、届いた人がいる配信だけを比べる */
export const isReady = (db: Database, c: Campaign) => c.statsUntil >= lastDay(c.sentOn) && add(statsOf(db, c.id)).delivered > 0;

/** 画面にも Claude にも同じこの結果を渡す */
export const summarize = (db: Database, c: Campaign) => {
  const now = statsOf(db, c.id);
  const segments = [...new Set(now.map((s) => s.segment))];
  const same = (id: string) => statsOf(db, id).filter((s) => segments.includes(s.segment)); // 対象者の構成が違う配信と比べない
  const past = listCampaigns(db).filter((p) => p.sentOn < c.sentOn && isReady(db, p) && add(same(p.id)).delivered > 0).slice(0, PAST);
  const before = past.flatMap((p) => same(p.id));
  const names = new Map(listGroups(db).map((g) => [g.id, g.name]));
  const [a, b] = (["a", "b"] as const).map((v) => add(now.filter((s) => s.variant === v))) as [Counts, Counts];
  const ab = a.delivered && b.delivered ? compare(a, b) : null;
  return {
    pastCount: past.length,
    total: compare(add(now), add(before)),
    segments: segments.map((s) => ({ segment: names.get(s) ?? s, ...compare(add(now.filter((x) => x.segment === s)), add(before.filter((x) => x.segment === s))) })),
    ab: ab && { subjectA: c.subject, subjectB: c.subjectB, openRateA: ab.openRate, openRateB: ab.pastOpenRate, openDiffAminusB: ab.openDiff, openDiffNote: ab.openDiffNote, clickRateA: ab.clickRate, clickRateB: ab.pastClickRate, clickDiffAminusB: ab.clickDiff },
    past: past.map((p) => {
      const r = compare(add(same(p.id)), add([]));
      return { id: p.id, name: p.name, sentOn: p.sentOn, subject: p.subject, subjectB: p.subjectB, openRate: r.openRate, clickRate: r.clickRate };
    }),
  };
};

export type Report = { campaignId: string; createdAt: string; sessionId: string; costUsd: number; analysis: Analysis };
export const saveReport = (db: Database, r: Report) =>
  db.prepare("INSERT OR REPLACE INTO reports VALUES (?, ?, ?, ?, ?)").run(r.campaignId, r.createdAt, r.sessionId, r.costUsd, JSON.stringify(r.analysis));
export const getReport = (db: Database, id: string): Report | null => {
  const r = db.query<Omit<Report, "analysis"> & { analysis: string }, [string]>("SELECT * FROM reports WHERE campaignId = ?").get(id);
  return r && { ...r, analysis: JSON.parse(r.analysis) as Analysis };
};
