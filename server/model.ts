import * as Sentry from "@sentry/node";
import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming, ResponseInputItem, ResponseOutputItem } from "openai/resources/responses/responses";
import { MODEL } from "./settings.ts";
import { agentSpan, toolSpan } from "./trace.ts";

export interface ModelReply { output: ResponseOutputItem[]; output_text: string }
/** Swapped for a scripted one in tests. */
export type Model = (request: ResponseCreateParamsNonStreaming) => Promise<ModelReply>;

export function openAiModel(): Model {
  const client = new OpenAI({ maxRetries: 2, timeout: 60_000 });
  return (request) => client.responses.create(request);
}

type Schema = Record<string, unknown>;
export interface Tool {
  name: string;
  description: string;
  /** A function when the choices change as the job goes on. */
  parameters: Schema | (() => Schema);
  /** Leave out when it's always there. A tool that can't be used right now isn't offered. */
  ready?: () => boolean;
  /** Return { problem } when it didn't work. Return { finished: true } to end the agent's job. */
  run: (args: any) => Promise<unknown>;
}

/** Strict JSON schemas need every field listed as required. */
export const object = (properties: Schema, description?: string): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
  ...(description ? { description } : {}),
});
export const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
export const list = (items: Schema, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });

export interface AgentJob {
  agent: string;
  job: string;
  instructions: string;
  input: string;
  tools?: Tool[];
  /** A tool to run before the first turn, when it's already clear what the first step is. If it doesn't work, the job stops there. */
  first?: { tool: Tool; args: Record<string, unknown> };
  answer?: Schema;
  maxTurns?: number;
  effort?: "none" | "low" | "medium";
  attributes?: Record<string, string | number | boolean | undefined>;
  /** Run the tools it asks for in one turn side by side. Only for tools that don't depend on each other's order. */
  sideBySide?: boolean;
  /** Says what's still missing when the agent tries to stop early, or null if it's done. It gets sent back at most twice. */
  notDone?: () => string | null;
  /** Extra facts about the answer, worked out by plain code, to show on this agent in Sentry. */
  inspect?: (answer: any) => Record<string, string | number | boolean | undefined>;
}

/** Runs one agent until it answers, or until one of its tools says the job is finished. */
export function runAgent<T = string>(model: Model, job: AgentJob): Promise<T | null> {
  return agentSpan(job.agent, job.job, job.input, job.attributes ?? {}, async (span) => {
    const tools = job.tools ?? [];
    const items: ResponseInputItem[] = [{ role: "user", content: job.input }];
    let sentBack = 0;
    const useTool = (tool: Tool, args: string) =>
      toolSpan(job.agent, tool, args, async () => {
        try {
          return await tool.run(JSON.parse(args));
        } catch (error) {
          Sentry.captureException(error);
          return { problem: (error as Error).message };
        }
      });
    if (job.first) {
      const result = await useTool(job.first.tool, JSON.stringify(job.first.args));
      if (result && typeof result === "object" && ("finished" in result || "problem" in result)) return null;
      items.push({ role: "user", content: `${job.first.tool.name}(${JSON.stringify(job.first.args)}) returned:\n${JSON.stringify(result)}` });
    }
    for (let turn = 1; turn <= (job.maxTurns ?? 12); turn++) {
      span.setAttribute("nodd.turns", turn);
      const reply = await model({
        model: MODEL,
        instructions: job.instructions,
        input: items,
        store: false,
        include: ["reasoning.encrypted_content"],
        reasoning: { effort: job.effort ?? "low" },
        ...(tools.length ? { tools: tools.filter((t) => t.ready?.() ?? true).map(({ name, description, parameters }) => ({ type: "function" as const, name, description, parameters: typeof parameters === "function" ? parameters() : parameters, strict: true })) } : {}),
        ...(job.answer ? { text: { format: { type: "json_schema" as const, name: "answer", schema: job.answer, strict: true } } } : {}),
      });
      items.push(...(reply.output as ResponseInputItem[]));
      const calls = reply.output.filter((item) => item.type === "function_call");
      if (calls.length === 0) {
        const missing = sentBack < 2 ? job.notDone?.() : null;
        if (missing) {
          span.setAttribute("nodd.sent_back", ++sentBack);
          items.push({ role: "user", content: missing });
          continue;
        }
        const answer = (job.answer ? JSON.parse(reply.output_text) : reply.output_text) as T;
        if (job.inspect) span.setAttributes(job.inspect(answer));
        return answer;
      }

      let finished = false;
      const use = async (call: (typeof calls)[number]) => {
        const tool = tools.find((t) => t.name === call.name);
        const result = tool
          ? await useTool(tool, call.arguments)
          : { problem: `There is no tool called ${call.name}` };
        if (result && typeof result === "object" && "finished" in result) finished = true;
        return { type: "function_call_output" as const, call_id: call.call_id, output: typeof result === "string" ? result : JSON.stringify(result ?? "ok") };
      };
      if (job.sideBySide) items.push(...(await Promise.all(calls.map(use))));
      else for (const call of calls) items.push(await use(call));
      if (finished) return null;
    }
    span.setAttribute("nodd.ran_out_of_turns", true);
    return null;
  });
}
