import { homedir } from "node:os";
import { join } from "node:path";

/** 実行ファイルで使うときのデータの置き場所 */
export const appDataDir = () => {
  const base = process.platform === "darwin" ? join(homedir(), "Library", "Application Support")
    : process.platform === "win32" ? (process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"))
    : (process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"));
  return join(base, "mail-report");
};
