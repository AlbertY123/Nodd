/** The scout's eyes on a computer: search the web, and read a page. Most pages can be read straight away. The rest are opened in a real browser. */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import OpenAI from "openai";
import { chromium, type Browser } from "playwright-core";
import { assertWebAddress, hostIn, isPrivate, NOT_PUBLIC, quickRead, searcher, shape, Unreadable, type Web } from "./pages.ts";

export type { Found, Page, Web } from "./pages.ts";

const PAGES_AT_ONCE = 4;

/** Also looks up where the name really leads, so a public name can't point at something private. */
export async function assertPublic(address: string): Promise<void> {
  const host = hostIn(assertWebAddress(address));
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((r) => r.address);
  if (ips.length === 0 || ips.some(isPrivate)) throw new Error(NOT_PUBLIC);
}

export function realWeb(): Web {
  const search = searcher(() => (client ??= new OpenAI()));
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
    search: (query, near) => search(query, near),

    async open(address) {
      await assertPublic(address);
      const quick = await quickRead(address, assertPublic).catch((error: Error) => {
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
