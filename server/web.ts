/** The scout's eyes: search the web, and read a page. Most pages can be read straight away. The rest are opened in a real browser. */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Parser } from "htmlparser2";
import OpenAI from "openai";
import { chromium, type Browser } from "playwright-core";
import { MODEL } from "./settings.ts";
import type { Spot } from "./types.ts";

export interface Found { title: string; url: string; about: string }
export interface Page { title: string; url: string; text: string; links: { text: string; url: string }[]; readWith?: "quick read" | "browser" }
export interface Web {
  /** "usual" marks a search every group gets, whoever is in it. */
  search(query: string, near: Spot, kind?: "usual"): Promise<Found[]>;
  open(url: string): Promise<Page>;
  /** Has this website already turned us away during this plan? */
  refused?(url: string): boolean;
  close(): Promise<void>;
}

// ---------- only ever visit the public internet ----------

function isPrivate(ip: string): boolean {
  // Of all IPv6, only 2000::/3 is the public internet. 2001:0: and 2002: can wrap a private IPv4 address, so they're out too.
  if (ip.includes(":")) return !/^[23][0-9a-f]{3}:/i.test(ip) || /^(2002:|2001:(0{0,4}):)/i.test(ip);
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}
export async function assertPublic(address: string): Promise<void> {
  const url = new URL(address);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only web pages can be opened");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((r) => r.address);
  if (ips.length === 0 || ips.some(isPrivate)) throw new Error("That address isn't on the public internet");
}

// ---------- search ----------

class OutOfSearches extends Error {}

async function tavily(query: string): Promise<Found[]> {
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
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

// ---------- browser ----------

const PAGE_LIMIT = 6_000;
const LINK_LIMIT = 20;
const PAGES_AT_ONCE = 4;
const USEFUL_LINK = /menu|food|drink|price|pricing|ticket|rate|fee|hour|open|visit|contact|find|location|about|book|faq|access/i;

/** Drops repeated lines, such as a menu that's on the page twice, and cuts what's left to size. */
function tidy(text: string): string {
  const seen = new Set<string>();
  const lines = text.split("\n").map((l) => l.trim().replace(/\s+/g, " ")).filter((l) => l && !seen.has(l) && seen.add(l));
  return lines.join("\n").slice(0, PAGE_LIMIT);
}

function shape(title: string, url: string, text: string, links: Page["links"], readWith: Page["readWith"]): Page {
  const useful = links.filter((l, i) => l.text && l.url.startsWith("http") && !/\.pdf\b/i.test(l.url) && l.url !== url && USEFUL_LINK.test(`${l.text} ${l.url}`) && links.findIndex((o) => o.url === l.url) === i);
  return { title: title.trim(), url, text: tidy(text), links: useful.slice(0, LINK_LIMIT), readWith };
}

const QUICK_LIMIT = 2_000_000;
const SKIP = new Set(["script", "style", "noscript", "svg", "template", "iframe"]);
const INLINE = new Set(["a", "abbr", "b", "bdi", "em", "font", "i", "mark", "small", "span", "strong", "sub", "sup", "u"]);
/** A clock time or a price. Without either, the page probably fills itself in later and needs a browser. */
const HAS_FACTS = /\d{1,2}[:.]\d{2}|\d\s?(am|pm)\b|[$£€¥]\s?\d|\d\s?[円€時]/i;

/** There's no point trying this one in a browser. */
class Unreadable extends Error {}

/** Reads the page without a browser. Returns null when it needs one. */
async function quickRead(address: string): Promise<Page | null> {
  let url = address;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(url);
    const response = await fetch(url, { redirect: "manual", headers: { "user-agent": "Mozilla/5.0 (compatible; Nodd)", accept: "text/html", "accept-language": "en,*;q=0.5" }, signal: AbortSignal.timeout(6000) });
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

export function realWeb(): Web {
  let browser: Promise<Browser> | null = null;
  let client: OpenAI | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let busy = 0;
  const line: (() => void)[] = [];
  const takeTurn = async () => {
    if (busy >= PAGES_AT_ONCE) await new Promise<void>((next) => line.push(next));
    else busy++;
  };
  const doneTurn = () => {
    const next = line.shift();
    if (next) next();
    else busy--;
  };
  const close = async () => {
    clearTimeout(idle);
    const open = browser;
    browser = null;
    if (open) await (await open).close();
  };
  const start = () =>
    (browser ??= chromium.launch({ channel: process.env.NODD_BROWSER ?? "chrome", headless: true }).catch((error) => {
      browser = null;
      throw error;
    }));

  return {
    async search(query, near) {
      const withOpenAi = () => openAiSearch((client ??= new OpenAI()), query, near);
      if (!process.env.TAVILY_API_KEY) return withOpenAi();
      return tavily(query).catch((error) => {
        if (error instanceof OutOfSearches) return withOpenAi();
        throw error;
      });
    },

    async open(address) {
      await assertPublic(address);
      const quick = await quickRead(address).catch((error: Error) => {
        if (error instanceof Unreadable) throw error;
        return null;
      });
      if (quick) return quick;
      await takeTurn();
      clearTimeout(idle);
      const context = await start().then((b) => b.newContext({ acceptDownloads: false, serviceWorkers: "block" })).catch((error) => {
        doneTurn();
        throw error;
      });
      try {
        // Words are all we need, so skip pictures, video and fonts. Re-check every address a page tries to move to.
        await context.route("**/*", async (route) => {
          const request = route.request();
          if (["image", "media", "font"].includes(request.resourceType())) return route.abort();
          if (request.isNavigationRequest()) {
            try {
              await assertPublic(request.url());
            } catch {
              return route.abort();
            }
          }
          return route.continue();
        });
        const page = await context.newPage();
        const response = await page.goto(address, { waitUntil: "domcontentloaded", timeout: 10_000 });
        if (response && response.status() >= 400) throw new Error(`The page answered ${response.status()}`);
        const read = () => page.evaluate(() => ({
          title: document.title,
          text: document.body?.innerText ?? "",
          links: [...document.querySelectorAll("a[href]")].map((a) => ({ text: (a as HTMLElement).innerText.trim().slice(0, 60), url: (a as HTMLAnchorElement).href })),
        }));
        // Wait for words, not for every script and tracker to finish.
        await page.waitForFunction(() => (document.body?.innerText.length ?? 0) > 400, undefined, { timeout: 3000 }).catch(() => {});
        // Some sites jump to another page just after loading, which interrupts the reading.
        const { title, text, links } = await read().catch(async () => {
          await page.waitForLoadState("load", { timeout: 8000 });
          return read();
        });
        const seen = shape(title, page.url(), text, links, "browser");
        if (seen.text.length < 40) throw new Error("The page was blank");
        return seen;
      } finally {
        await context.close();
        doneTurn();
        // A hidden Chrome is a lot of memory to leave lying around.
        clearTimeout(idle);
        idle = setTimeout(() => void close().catch(() => {}), 60_000).unref();
      }
    },

    close,
  };
}
