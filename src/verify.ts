// Claude の文章に出てくる数字が、集計結果にあるものだけかを確かめる。
const NUMBER = /(\d[\d,]*(?:\.\d+)?)\s*(%|パーセント|ポイント|人|倍)/g;

export const numbersIn = (text: string): string[] =>
  [...text.normalize("NFKC").matchAll(NUMBER)].map((m) => `${Number(m[1]!.replaceAll(",", ""))}${m[2] === "パーセント" ? "%" : m[2]}`);

export const unknownNumbers = (text: string, source: string): string[] => {
  const known = new Set(numbersIn(source));
  return [...new Set(numbersIn(text))].filter((n) => !known.has(n));
};
