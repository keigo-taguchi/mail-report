import { resolve } from "node:path";
import { osKeys } from "./settings.ts";
import { createApp } from "./server.ts";

export const start = async ({ dataDir, cliPath, open }: { dataDir: string; cliPath?: string; open?: boolean }) => {
  const app = await createApp({ workDir: resolve(process.env.MAIL_REPORT_DATA ?? dataDir), keys: osKeys, model: process.env.MAIL_REPORT_MODEL ?? "claude-opus-5-6", cliPath });
  const port = Number(process.env.PORT ?? 4310);
  let url: string;
  try { url = `http://127.0.0.1:${app.listen(port).port}`; }
  catch (e) {
    if ((e as { code?: string }).code !== "EADDRINUSE") throw e;
    console.error(`ポート ${port} は使われています。すでに起動していないか確かめるか、PORT=4311 のように別の番号を指定してください`);
    process.exit(1);
  }
  console.log(`メール分析を開始しました: ${url}\n終わるときは Ctrl+C を押してください`);
  if (open && !process.env.MAIL_REPORT_NO_OPEN) {
    const command = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
    try { Bun.spawn(command, { stdout: "ignore", stderr: "ignore" }); } catch { /* 開けなくても、表示した URL から使える */ }
  }
};
