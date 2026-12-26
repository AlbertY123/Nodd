import * as Sentry from "@sentry/node";
import { RECORD_WORDS } from "./settings.ts";

type Attributes = Record<string, string | number | boolean | undefined>;
const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/** One agent doing one job. Model calls and tools inside it nest underneath. */
export function agentSpan<T>(agent: string, job: string, input: unknown, attributes: Attributes, work: (span: Sentry.Span) => Promise<T>): Promise<T> {
  return Sentry.startSpan(
    {
      op: "gen_ai.invoke_agent",
      name: `invoke_agent ${agent}`,
      attributes: {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": agent,
        "gen_ai.pipeline.name": "make a plan",
        "nodd.job": job,
        ...(RECORD_WORDS ? { "gen_ai.input.messages": JSON.stringify([{ role: "user", parts: [{ type: "text", content: text(input) }] }]) } : {}),
        ...attributes,
      },
    },
    async (span) => {
      const result = await work(span);
      if (RECORD_WORDS && result !== null) span.setAttribute("gen_ai.output.messages", JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: text(result) ?? "" }] }]));
      return result;
    },
  );
}

/** One tool call. A tool that reports a problem is marked as failed, so it shows up in Sentry's tool errors. */
export function toolSpan<T>(agent: string, tool: { name: string; description: string }, args: unknown, work: (span: Sentry.Span) => Promise<T>): Promise<T> {
  return Sentry.startSpan(
    {
      op: "gen_ai.execute_tool",
      name: `execute_tool ${tool.name}`,
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.agent.name": agent,
        "gen_ai.tool.name": tool.name,
        "gen_ai.tool.description": tool.description,
        ...(RECORD_WORDS ? { "gen_ai.tool.call.arguments": text(args) } : {}),
      },
    },
    async (span) => {
      const result = await work(span);
      const problem = result && typeof result === "object" && "problem" in result ? String(result.problem) : null;
      if (problem) {
        span.setStatus({ code: 2, message: "internal_error" });
        span.setAttribute("error.type", RECORD_WORDS ? problem.slice(0, 200) : "tool_problem");
      }
      if (RECORD_WORDS) span.setAttribute("gen_ai.tool.call.result", (text(result) ?? "").slice(0, 8000));
      return result;
    },
  );
}

export function dbSpan<T>(summary: string, sql: string, work: () => T): T {
  if (!Sentry.getActiveSpan()) return work();
  return Sentry.startSpan({ op: "db.query", name: summary, attributes: { "db.system.name": "sqlite", "db.query.text": sql, "db.query.summary": summary } }, work);
}
