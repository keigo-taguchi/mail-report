const two = (n: number) => String(n).padStart(2, "0");
/** このPCの時間帯での日付（YYYY-MM-DD） */
export const localDate = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s;
export const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
/** 配信日を含めて7日分を集計する */
export const lastDay = (sentOn: string) => addDays(sentOn, 6);
