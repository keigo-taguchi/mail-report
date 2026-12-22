import type { Database } from "bun:sqlite";
import { createSdkMcpServer, type Options, query, type SdkMcpToolDefinition, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { UserError } from "./errors.ts";

export type Progress = { type: "tool"; name: string } | { type: "check" } | { type: "retry" };
export type RunQuery = (p: { prompt: string; options: Options }) => AsyncIterable<SDKMessage>;
export type Env = { db: Database; workDir: string; budgetUsd: number; model: string; claudeKey?: string; cliPath?: string; runQuery?: RunQuery };

type RunInput = {
  env: Env; system: string; prompt: string; tools: SdkMcpToolDefinition<any>[]; schema?: z.ZodType;
  budget: number; resume?: { sessionId: string; spent: number }; signal?: AbortSignal; onProgress?: (p: Progress) => void;
};

const run = async ({ env, system, prompt, tools, schema, budget, resume, signal, onProgress }: RunInput) => {
  signal?.throwIfAborted();
  const abortController = new AbortController();
  const stop = () => abortController.abort();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const messages = (env.runQuery ?? query)({
      prompt,
      options: {
        abortController, cwd: env.workDir, model: env.model, systemPrompt: system,
        tools: [], // 標準ツールは使わせない。メールを送る手段も渡さない
        mcpServers: tools.length ? { report: createSdkMcpServer({ name: "report", tools, alwaysLoad: true }) } : {},
        strictMcpConfig: true, allowedTools: tools.length ? ["mcp__report__*"] : [], permissionMode: "dontAsk", settingSources: [],
        maxTurns: 20, maxBudgetUsd: budget,
        ...(env.claudeKey ? { env: { ...process.env, ANTHROPIC_API_KEY: env.claudeKey } } : {}),
        ...(env.cliPath ? { pathToClaudeCodeExecutable: env.cliPath } : {}),
        ...(resume ? { resume: resume.sessionId } : {}),
        ...(schema ? { outputFormat: { type: "json_schema" as const, schema: z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown> } } : {}),
      },
    });
    for await (const m of messages) {
      if (m.type === "assistant") {
        for (const b of m.message.content) if (b.type === "tool_use" && b.name.startsWith("mcp__report__")) onProgress?.({ type: "tool", name: b.name.slice("mcp__report__".length) });
      } else if (m.type === "result") {
        if (m.subtype === "error_max_budget_usd") throw new UserError("費用の上限に達したため止めました", 500);
        if (m.subtype !== "success" || m.is_error) throw new UserError(`Claude の処理が失敗しました（${m.subtype === "success" ? m.result.slice(0, 200) : m.subtype}）`, 500);
        // 再開した会話では、前回までの費用も含む合計が返る。この呼び出しの分だけを取り出す
        const spent = resume?.spent ?? 0, total = m.total_cost_usd;
        return { sessionId: m.session_id, total, cost: total >= spent ? total - spent : total, text: m.result, structured: m.structured_output };
      }
    }
    throw new UserError("Claude から結果が届きませんでした", 500);
  } finally {
    signal?.removeEventListener("abort", stop);
  }
};

/** 結果をコードで確かめ、問題があれば1回だけ直させる。それでも残れば失敗にする */
export const runChecked = async <T>(input: Omit<RunInput, "budget">, read: (r: { text: string; structured: unknown }) => T, problems: (v: T) => string[], failure: string) => {
  let { prompt, resume } = input;
  let cost = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await run({ ...input, prompt, resume, budget: input.env.budgetUsd - cost });
    cost += r.cost;
    input.onProgress?.({ type: "check" });
    const value = read(r);
    const bad = problems(value);
    if (!bad.length) return { value, cost, total: r.total, sessionId: r.sessionId };
    if (cost >= input.env.budgetUsd || attempt) break;
    input.onProgress?.({ type: "retry" });
    prompt = `次の点を直して、全体を書き直してください。\n${bad.map((p) => `- ${p}`).join("\n")}`;
    resume = { sessionId: r.sessionId, spent: r.total };
  }
  throw new UserError(failure, 500);
};
