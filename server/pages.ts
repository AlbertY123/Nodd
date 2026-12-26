/** Searching the web and reading pages without a browser. Runs on a computer and on Cloudflare. */
import { isIP } from "node:net";
import { Parser } from "htmlparser2";
import type OpenAI from "openai";
import { MODEL } from "./settings.ts";
import type { Spot } from "./types.ts";

export interface Found { title: string; url: string; about: string }
export interface Page { title: string; url: string; text: string; links: { text: string; url: string }[]; readWith?: "quick read" | "browser" | "tavily" }
export interface MapQueue { last: Promise<unknown> }
export interface Web {
  /** "usual" marks a search every group gets, whoever is in it. */
  search(query: string, near: Spot, kind?: "usual"): Promise<Found[]>;
  open(url: string): Promise<Page>;
  /** Has this website already turned us away during this plan? */
  refused?(url: string): boolean;
  close(): Promise<void>;
  /** Set when requests have to leave some other way than the usual fetch. */
  fetch?: typeof fetch;
  /** The last question to the map. Set when this copy of the app shouldn't share the usual queue. */
  mapQueue?: MapQueue;
}

// ---------- only ever visit the public internet ----------

export const NOT_PUBLIC = "That address isn't on the public internet";
export const hostIn = (url: URL) => url.hostname.replace(/^\[|\]$/g, "");
export function isPrivate(ip: string): boolean {
  // Of all IPv6, only 2000::/3 is the public internet. 2001:0: and 2002: can wrap a private IPv4 address, so they're out too.
  if (ip.includes(":")) return !/^[23][0-9a-f]{3}:/i.test(ip) || /^(2002:|2001:(0{0,4}):)/i.test(ip);
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}
/** Turns away anything that isn't a web page, and any address that's private just by looking at it. */
export function assertWebAddress(address: string): URL {
  const url = new URL(address);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only web pages can be opened");
  const host = hostIn(url);
  if ((isIP(host) && isPrivate(host)) || /(^|\.)(localhost|local|internal)$/i.test(host)) throw new Error(NOT_PUBLIC);
  return url;
}

// ---------- search ----------

class OutOfSearches extends Error {}

const tavilyHeaders = () => ({ "content-type": "application/json", authorization: `Bearer ${process.env.TAVILY_API_KEY}` });

async function tavily(query: string, get: typeof fetch = fetch): Promise<Found[]> {
  const response = await get("https://api.tavily.com/search", {
    method: "POST",
    headers: tavilyHeaders(),
    body: JSON.stringify({ query, max_results: 10, search_depth: "basic" }),
    signal: AbortSignal.timeout(15_000),
  });
  if ([429, 432, 433].includes(response.status)) throw new OutOfSearches("The free searches have run out");
  if (!response.ok) throw new Error(`Search failed (${response.status})`);
  const data = (await response.json()) as { results: { title: string; url: string; content: string }[] };
  return data.results.map((r) => ({ title: r.title, url: r.url, about: r.content.slice(0, 300) }));
}

async function openAiSearch(client: OpenAI, query: string, near: Spot): Promise<Found[]> {
  const reply = await client.responses.create({
    model: MODEL,
    store: false,
    reasoning: { effort: "low" },
    tools: [{ type: "web_search", search_context_size: "low", user_location: { type: "approximate", ...(near.country ? { country: near.country } : {}), city: near.name } }],
    tool_choice: "required",
    instructions: "Search the web once or twice and list what you find. Prefer each place's own website over directories and review sites. Never invent a link.",
    input: query,
    text: {
      format: {
        type: "json_schema",
        name: "results",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["results"],
          properties: {
            results: {
              type: "array",
              items: { type: "object", additionalProperties: false, required: ["title", "url", "about"], properties: { title: { type: "string" }, url: { type: "string" }, about: { type: "string" } } },
            },
          },
        },
      },
    },
  });
  return (JSON.parse(reply.output_text) as { results: Found[] }).results;
}

/** Tavily if there's a key and it has searches left, OpenAI's own search if not. Once Tavily says it has run out, it isn't asked again. */
export function searcher(client: () => OpenAI, get?: typeof fetch) {
  let ranOut = false;
  return async (query: string, near: Spot, useTavily = true): Promise<Found[]> => {
    if (!useTavily || ranOut || !process.env.TAVILY_API_KEY) return openAiSearch(client(), query, near);
    return tavily(query, get).catch((error) => {
      if (!(error instanceof OutOfSearches)) throw error;
      ranOut = true;
      return openAiSearch(client(), query, near);
    });
  };
}

/** Reads a page that needs a real browser, for when there isn't one here. */
export async function tavilyRead(address: string, get: typeof fetch = fetch): Promise<Page> {
  assertWebAddress(address);
  const response = await get("https://api.tavily.com/extract", {
    method: "POST",
    headers: tavilyHeaders(),
    body: JSON.stringify({ urls: [address], extract_depth: "basic", format: "text" }),
    signal: AbortSignal.timeout(11_000),
  });
  if (!response.ok) throw new Error(`The page couldn't be read (${response.status})`);
  const { results } = (await response.json()) as { results: { url: string; raw_content: string | null }[] };
  const page = shape("", address, results[0]?.raw_content ?? "", [], "tavily");
  if (page.text.length < 40) throw new Error("The page was blank");
  return page;
}

// ---------- reading a page ----------

const PAGE_LIMIT = 6_000;
const LINK_LIMIT = 20;
const USEFUL_LINK = /menu|food|drink|price|pricing|ticket|rate|fee|hour|open|visit|contact|find|location|about|book|faq|access/i;

/** Drops repeated lines, such as a menu that's on the page twice, and cuts what's left to size. */
function tidy(text: string): string {
  const seen = new Set<string>();
  const lines = text.split("\n").map((l) => l.trim().replace(/\s+/g, " ")).filter((l) => l && !seen.has(l) && seen.add(l));
  return lines.join("\n").slice(0, PAGE_LIMIT);
}

export function shape(title: string, url: string, text: string, links: Page["links"], readWith: Page["readWith"]): Page {
  const useful = links.filter((l, i) => l.text && l.url.startsWith("http") && !/\.pdf\b/i.test(l.url) && l.url !== url && USEFUL_LINK.test(`${l.text} ${l.url}`) && links.findIndex((o) => o.url === l.url) === i);
  return { title: title.trim(), url, text: tidy(text), links: useful.slice(0, LINK_LIMIT), readWith };
}

const QUICK_LIMIT = 2_000_000;
const SKIP = new Set(["script", "style", "noscript", "svg", "template", "iframe"]);
const INLINE = new Set(["a", "abbr", "b", "bdi", "em", "font", "i", "mark", "small", "span", "strong", "sub", "sup", "u"]);
/** A clock time or a price. Without either, the page probably fills itself in later and needs a browser. */
const HAS_FACTS = /\d{1,2}[:.]\d{2}|\d\s?(am|pm)\b|[$£€¥]\s?\d|\d\s?[円€時]/i;

/** There's no point trying this one in a browser. */
export class Unreadable extends Error {}

/** Reads the page without a browser. Returns null when it needs one. `check` runs on every address it's sent to. */
export async function quickRead(address: string, check: (url: string) => unknown, get: typeof fetch = fetch): Promise<Page | null> {
  let url = address;
  for (let hop = 0; hop < 5; hop++) {
    await check(url);
    const response = await get(url, { redirect: "manual", headers: { "user-agent": "Mozilla/5.0 (compatible; Nodd)", accept: "text/html", "accept-language": "en,*;q=0.5" }, signal: AbortSignal.timeout(6000) });
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next) {
      await response.body?.cancel();
      url = new URL(next, url).href;
      continue;
    }
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !response.body || !type.includes("html")) {
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) throw new Unreadable(`The page answered ${response.status}`);
      if (type.includes("pdf")) throw new Unreadable("It's a PDF, not a web page");
      if ([401, 403, 429, 451].includes(response.status)) throw new Error(`The page answered ${response.status}`);
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      chunks.push(chunk);
      if ((size += chunk.length) > QUICK_LIMIT) break;
    }
    const bytes = Buffer.concat(chunks);
    const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]{0,200}charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 4000).toString("latin1"))?.[1] ?? "utf-8";
    const html = new TextDecoder(charset).decode(bytes);

    let title = "", text = "", skipping = 0, inTitle = false;
    let link: Page["links"][number] | null = null;
    const links: Page["links"] = [];
    const parser = new Parser({
      onopentag(name, attributes) {
        if (SKIP.has(name)) skipping++;
        if (name === "title" && !title) inTitle = true;
        if (!INLINE.has(name)) text += "\n";
        if (name === "a" && attributes.href && URL.canParse(attributes.href, url)) link = { text: "", url: new URL(attributes.href, url).href };
      },
      ontext(words) {
        if (skipping) return;
        if (inTitle) return void (title += words);
        text += words;
        if (link) link.text += words;
      },
      onclosetag(name) {
        if (SKIP.has(name)) skipping--;
        if (name === "title") inTitle = false;
        if (!INLINE.has(name)) text += "\n";
        if (name === "a" && link) {
          links.push({ ...link, text: link.text.trim().replace(/\s+/g, " ").slice(0, 60) });
          link = null;
        }
      },
    });
    parser.end(html);
    const page = shape(title, url, text, links, "quick read");
    return page.text.length > 300 && HAS_FACTS.test(page.text) ? page : null;
  }
  return null;
}
