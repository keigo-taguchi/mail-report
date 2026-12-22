import type { Counts } from "./stats.ts";

export type SampleCampaign = {
  id: string; name: string; sentOn: string; subject: string; body: string;
  segments: { existing: Counts; prospect: Counts };
};
const n = (delivered: number, opens: number, clicks: number): Counts => ({ delivered, opens, clicks });

// すべて架空のデータ
export const SAMPLE: SampleCampaign[] = [
  { id: "mk-2026-12-seminar", name: "冬の活用セミナー", sentOn: "2026-12-08", subject: "製品Aをお使いの方へ、冬の活用セミナーのご案内", body: "製品Aの便利な使い方を紹介するオンラインセミナーを開きます。参加は無料です。申し込みはこちら https://example.com/seminar", segments: { existing: n(4000, 2120, 210), prospect: n(6000, 2000, 100) } },
  { id: "mk-2026-11-release", name: "新機能のお知らせ", sentOn: "2026-11-24", subject: "新機能を公開しました", body: "一覧画面に絞り込み機能を追加しました。詳しくはこちら https://example.com/release", segments: { existing: n(3940, 1585, 140), prospect: n(5920, 1955, 106) } },
  { id: "mk-2026-11-case", name: "活用事例のご紹介", sentOn: "2026-11-10", subject: "活用事例のご紹介", body: "作業時間を減らした事例を紹介します。続きはこちら https://example.com/case", segments: { existing: n(3920, 1555, 128), prospect: n(5870, 1925, 97) } },
  { id: "mk-2026-10-survey", name: "アンケートのお願い", sentOn: "2026-10-27", subject: "アンケートにご協力ください", body: "サービス改善のためのアンケートです。所要時間は3分です。回答はこちら https://example.com/survey", segments: { existing: n(3880, 1580, 150), prospect: n(5840, 1980, 112) } },
  { id: "mk-2026-10-update", name: "秋のアップデート", sentOn: "2026-10-13", subject: "秋のアップデートのお知らせ", body: "画面の表示を速くしました。変更点はこちら https://example.com/update", segments: { existing: n(3860, 1510, 120), prospect: n(5790, 1860, 92) } },
  { id: "mk-2026-09-tips", name: "使い方のヒント", sentOn: "2026-09-29", subject: "知っておくと便利な使い方", body: "よく使う操作を短くまとめました。読むにはこちら https://example.com/tips", segments: { existing: n(3830, 1550, 132), prospect: n(5750, 1910, 98) } },
];
