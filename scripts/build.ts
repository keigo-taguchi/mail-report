// 1つの OS 向けの実行ファイルを作る。例: bun run build / bun run build win32-x64
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const target = process.argv[2] ?? `${process.platform}-${process.arch}`;
if (!/^(darwin|linux|win32)-(arm64|x64)$/.test(target)) throw new Error(`対応していない OS です: ${target}`);
const [os, arch] = target.split("-") as [string, string];
const exe = os === "win32" ? ".exe" : "";
const cli = `@anthropic-ai/claude-agent-sdk-${target}/claude${exe}`;
if (!existsSync(`${root}/node_modules/${cli}`)) {
  const version = (await Bun.file(`${root}/node_modules/@anthropic-ai/claude-agent-sdk/package.json`).json()).version;
  console.error(`${target} 用の Claude 本体がありません。その OS の PC でビルドするか、@anthropic-ai/claude-agent-sdk-${target}@${version} を入れてください`);
  process.exit(1);
}
const entry = `${root}/src/entry.gen.ts`, outfile = `${root}/dist/mail-report-${target}${exe}`;
mkdirSync(`${root}/dist`, { recursive: true });
await Bun.write(entry, `import cli from "${cli}" with { type: "file" };
import { extractFromBunfs } from "@anthropic-ai/claude-agent-sdk/extract";
import { appDataDir } from "./paths.ts";
import { start } from "./start.ts";
await start({ dataDir: appDataDir(), cliPath: extractFromBunfs(cli), open: true });
`);
try {
  const r = await Bun.build({ entrypoints: [entry], compile: { target: `bun-${os === "win32" ? "windows" : os}-${arch}` as Bun.Build.CompileTarget, outfile } });
  if (!r.success) throw new AggregateError(r.logs, "ビルドに失敗しました");
} finally { rmSync(entry, { force: true }); }
console.log(`${outfile}（${Math.round(Bun.file(outfile).size / 1e6)}MB）`);
