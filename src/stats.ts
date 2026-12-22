// 率と差の計算。Claude には計算させず、ここで作った文字列だけを渡す。
export type Counts = { delivered: number; opens: number; clicks: number };

export const add = (list: Counts[]): Counts =>
  list.reduce((a, c) => ({ delivered: a.delivered + c.delivered, opens: a.opens + c.opens, clicks: a.clicks + c.clicks }), {
    delivered: 0,
    opens: 0,
    clicks: 0,
  });

export type Share = { part: number; whole: number };

// 0.1 を 1 とした整数で計算する。小数だと 23 ÷ 80 のような「ちょうど半分」の四捨五入がずれるため。
const tenths = (v: number) => `${Math.floor(v / 10)}.${v % 10}`;

/** 届いた人が 0 のときは率を出せない */
export const percent = ({ part, whole }: Share) => {
  if (whole === 0) return "計算できない";
  const [p, w] = [BigInt(part), BigInt(whole)];
  return `${tenths(Number((2000n * p + w) / (2n * w)))}%`;
};

/** 丸める前の率どうしの差 */
export const points = (now: Share, past: Share) => {
  if (now.whole === 0 || past.whole === 0) return "比べられない";
  const [n, d, pn, pd] = [now.part, now.whole, past.part, past.whole].map(BigInt) as [bigint, bigint, bigint, bigint];
  const diff = n * pd - pn * d;
  const size = Number((2000n * (diff < 0n ? -diff : diff) + d * pd) / (2n * d * pd));
  return `${size === 0 ? "" : diff > 0n ? "+" : "-"}${tenths(size)}ポイント`;
};

export const people = (n: number) => `${n.toLocaleString("en-US")}人`;

/** 2 つの率の差が、人数だけから見て偶然の範囲を超えるか（95%の目安） */
export const beyondChance = (a: [number, number], b: [number, number]): boolean | null => {
  if (a[1] === 0 || b[1] === 0) return null;
  const pool = (a[0] + b[0]) / (a[1] + b[1]);
  const se = Math.sqrt(pool * (1 - pool) * (1 / a[1] + 1 / b[1]));
  return se === 0 ? false : Math.abs(a[0] / a[1] - b[0] / b[1]) / se >= 1.96;
};

export const compare = (now: Counts, past: Counts) => {
  const share = (part: number, x: Counts): Share => ({ part, whole: x.delivered });
  const [o, po, c, pc] = [share(now.opens, now), share(past.opens, past), share(now.clicks, now), share(past.clicks, past)];
  const chance = beyondChance([now.opens, now.delivered], [past.opens, past.delivered]);
  return {
    delivered: people(now.delivered),
    opens: people(now.opens),
    clicks: people(now.clicks),
    openRate: percent(o),
    pastOpenRate: percent(po),
    openDiff: points(o, po),
    openDiffNote: chance === null ? "比べる過去の配信がない" : chance ? "偶然だけでは起きにくい差" : "偶然でも起きる程度の差",
    clickRate: percent(c),
    pastClickRate: percent(pc),
    clickDiff: points(c, pc),
  };
};
export type Comparison = ReturnType<typeof compare>;
