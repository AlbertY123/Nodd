/** What Nodd sends to Sentry, and what it never does. The same on a computer and on Cloudflare. */
import type * as Sentry from "@sentry/node";
import { RECORD_WORDS, RELEASE, SENTRY_ENVIRONMENT } from "./settings.ts";

const secrets = ["OPENAI_API_KEY", "TAVILY_API_KEY", "SENTRY_AUTH_TOKEN"].map((k) => process.env[k]).filter((v): v is string => !!v && v.length > 8);
const clean = <T>(value: T): T => {
  if (typeof value === "string") return secrets.reduce((text, s) => text.replaceAll(s, "[key removed]"), value as string).replace(/\bsk-[\w*-]{8,}/g, "[key removed]") as T;
  if (Array.isArray(value)) return value.map(clean) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)])) as T;
  return value;
};

/** The OpenAI integration saves a structured answer as bare JSON, which Sentry's viewer shows as "No output". Wrap it as a message so it can be read. */
type SentSpan = Parameters<NonNullable<NonNullable<Parameters<typeof Sentry.init>[0]>["beforeSendSpan"]>>[0];
const readable = (span: SentSpan): SentSpan => {
  const field = ["gen_ai.output.messages", "gen_ai.response.text"].find((key) => key in span.attributes);
  const said = field && span.attributes[field];
  if (span.attributes["sentry.op"] !== "gen_ai.chat" || typeof said !== "string" || !said.startsWith("{")) return span;
  return { ...span, attributes: { ...span.attributes, [field!]: JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: said }] }]) } };
};

export const sentryOptions = {
  dsn: process.env.SENTRY_DSN || undefined,
  release: RELEASE,
  environment: SENTRY_ENVIRONMENT,
  tracesSampleRate: 1,
  // By default a repeat of the last event is dropped. On a server a repeat is news: one alarm fired 56 times and Sentry showed 1.
  integrations: (defaults) => defaults.filter((i) => i.name !== "Dedupe"),
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: false, response: false },
    httpBodies: [],
    urlQueryParams: false,
    stackFrameVariables: false,
    // Prompts and answers are only kept when everyone in the plan is made up.
    genAI: { inputs: RECORD_WORDS, outputs: RECORD_WORDS },
  },
  tracePropagationTargets: [],
  ignoreSpans: [/^GET \/(assets|src|node_modules|@|p\/|demo|$)/, /api\/(choices|where|config)/],
  beforeSendSpan: (span) => clean(readable(span)),
  beforeSend: (event) => clean(event),
} satisfies Parameters<typeof Sentry.init>[0];
