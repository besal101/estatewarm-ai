import { randomUUID } from "node:crypto";
import type { AgentContext, AgentResult, Evidence } from "@estateswarm/contracts";

// A known failure with a code that is safe to store and show (no raw error text).
export class AgentError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export type TaskResult<T = unknown> = AgentResult<T> & { agent: string };

// Runs one agent with a deadline. Never throws: failures become a FAILED result,
// so one broken source cannot take down the whole run (partial failure).
export async function runTask<T>(
  ctx: AgentContext,
  agent: string,
  timeoutMs: number,
  work: () => Promise<{ data: T; evidence: Evidence[] }>,
): Promise<TaskResult<T>> {
  const started = Date.now();
  const base = { agent, runId: ctx.runId, taskId: randomUUID(), requirementsVersion: ctx.requirementsVersion };
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AgentError("TIMEOUT")), timeoutMs);
    });
    // shortcut: the losing `work` keeps running in the background; pass an AbortSignal to real providers (M4).
    const output = await Promise.race([work(), timeout]);
    return { ...base, status: "SUCCESS", data: output.data, evidence: output.evidence, durationMs: Date.now() - started };
  } catch (error) {
    const errorCode = error instanceof AgentError ? error.code : "INTERNAL_ERROR";
    if (errorCode === "INTERNAL_ERROR") console.error(`[${agent}] failed:`, error instanceof Error ? error.message : error);
    return { ...base, status: "FAILED", evidence: [], errorCode, durationMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}
