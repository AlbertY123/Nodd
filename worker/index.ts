/**
 * Nodd on Cloudflare, for sharing a link with friends who aren't on your Wi-Fi.
 *
 * Every plan gets its own room: a Durable Object with its own small database, that every phone in the group connects to.
 * The app inside the room is the same one that runs on a computer. See server/app.ts.
 */
import * as Sentry from "@sentry/cloudflare";
import { DurableObject } from "cloudflare:workers";
import { Hono } from "hono";
import OpenAI from "openai";
import { createApp, openRoutes, sayWhatWentWrong, type Purse } from "../server/app.ts";
import { openAiModel, type Model, type ModelReply } from "../server/model.ts";
import { assertWebAddress, quickRead, searcher, tavilyRead, Unreadable, type Web } from "../server/pages.ts";
import { withPreview } from "../server/preview.ts";
import { sentryOptions } from "../server/sentry-options.ts";
import { MODEL, RECORD_WORDS } from "../server/settings.ts";
import { makeStore, newPlanId } from "../server/store.ts";
import type { Free, PhoneView } from "../server/types.ts";

interface Env {
  ASSETS: Fetcher;
  ROOMS: DurableObjectNamespace;
  ERRANDS: DurableObjectNamespace;
  ALLOWANCE: DurableObjectNamespace<Allowance>;
  TAPS: RateLimit;
  NEW_PLANS: RateLimit;
  OPENAI_API_KEY?: string;
  FREE_PLANS: string;
  FREE_PLANS_EACH_A_DAY: string;
  FREE_UNTIL: string;
}

const NEW_PLAN = "x-nodd-new-plan";
const PHONES_IN_A_ROOM = 40;
const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 14;
/** What one plan can use, counting changes of plan. The second number is for someone's own key, so friends can't run that up either. */
const USES = { search: { free: 4, "own key": 12 }, note: { free: 30, "own key": 60 } };
const sorry = (status: number, error: string) => Response.json({ error, ...(status === 402 ? { needsKey: true } : {}) }, { status });
const everyone = (env: Env) => env.ALLOWANCE.get(env.ALLOWANCE.idFromName("everyone"));

// ---------- the front door ----------

const lobby = new Hono();
sayWhatWentWrong(lobby);
openRoutes(lobby);

export default {
  async fetch(request, env, ctx) {
    const { pathname, origin } = new URL(request.url);
    const roomFor = (planId: string) => env.ROOMS.get(env.ROOMS.idFromName(planId));
    const who = { key: request.headers.get("cf-connecting-ip") ?? "someone" };

    if (request.method !== "GET" && !(await env.TAPS.limit(who)).success) return sorry(429, "That's a lot of taps. Give it a minute.");
    if (request.method === "POST" && (pathname === "/api/plans" || pathname === "/api/demo")) {
      if (!(await env.NEW_PLANS.limit(who)).success) return sorry(429, "That's a lot of plans. Give it a minute.");
      const planId = newPlanId();
      const headers = new Headers(request.headers);
      headers.set(NEW_PLAN, planId);
      return roomFor(planId).fetch(new Request(request, { headers }));
    }

    const [, kind, planId] = /^\/(api\/plans|live|p)\/([\w-]{8})(?:\/|$)/.exec(pathname) ?? [];
    if (planId && kind !== "p") return roomFor(planId).fetch(request);
    if (pathname === "/api/free") return Response.json(await everyone(env).left());
    if (pathname.startsWith("/api/")) return lobby.fetch(request, env, ctx);
    if (pathname !== "/" && !pathname.startsWith("/p/")) return env.ASSETS.fetch(request);

    const [page, plan] = await Promise.all([
      env.ASSETS.fetch(new Request(`${origin}/`)),
      planId ? roomFor(planId).fetch(`${origin}/api/plans/${planId}`).then(async (r) => (r.ok ? ((await r.json()) as PhoneView).plan : null)) : null,
    ]);
    return new Response(withPreview(await page.text(), request.url, plan), {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "referrer-policy": "same-origin" },
    });
  },
} satisfies ExportedHandler<Env>;

// ---------- one room for each plan ----------

class PlanRoom extends DurableObject<Env> {
  #nodd: ReturnType<typeof createApp> | null = null;

  /** Rooms are only furnished when someone starts a plan, so a mistyped link leaves nothing behind. */
  #open(newPlan: string | null) {
    if (this.#nodd) return this.#nodd;
    const { sql } = this.ctx.storage;
    if (!newPlan && !sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'plans'").toArray().length) return null;
    const store = makeStore({
      exec: (query) => void sql.exec(query),
      all: (query, values) => sql.exec(query, ...values).toArray(),
      together: (work) => this.ctx.storage.transactionSync(work),
    });
    sql.exec("CREATE TABLE IF NOT EXISTS purse (what TEXT PRIMARY KEY, value TEXT NOT NULL)");
    return (this.#nodd = createApp({
      store,
      model: (request) => this.#ask(request),
      web: this.#web(),
      demo: true,
      changed: () => this.#tellPhones(),
      background: (search) => this.ctx.waitUntil(search),
      purse: this.#purse,
      ...(newPlan ? { planId: newPlan } : {}),
    }));
  }

  // ---------- who's paying ----------

  #kept = (what: string) => this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM purse WHERE what = ?", what).toArray()[0]?.value ?? null;
  #keep = (what: string, value: string) => void this.ctx.storage.sql.exec("INSERT INTO purse (what, value) VALUES (?, ?) ON CONFLICT (what) DO UPDATE SET value = excluded.value", what, value);

  #purse: Purse = {
    paying: () => (this.#kept("refused") ? "nobody" : this.#kept("key") ? "own key" : this.env.OPENAI_API_KEY ? "free" : "nobody"),
    take: (kind) => {
      const paying = this.#purse.paying();
      if (paying === "nobody") return "The free plans have run out. Whoever started this one can add their own OpenAI key to finish it.";
      const used = Number(this.#kept(kind) ?? 0);
      if (used >= USES[kind][paying]) {
        if (paying === "own key") return "This plan has been changed a lot. Start a new one to keep going.";
        this.#keep("refused", "used up");
        this.#tellPhones();
        return "That's all the free searches for this plan. Whoever started it can add their own OpenAI key to keep going.";
      }
      this.#keep(kind, String(used + 1));
      return null;
    },
    addKey: async (key) => {
      await checkKey(key);
      this.#keep("key", key);
      this.ctx.storage.sql.exec("DELETE FROM purse WHERE what <> 'key'");
      this.#client = null;
    },
  };

  #client: OpenAI | null = null;
  #openAi(): OpenAI {
    return (this.#client ??= Sentry.instrumentOpenAiClient(
      new OpenAI({ apiKey: this.#kept("key") ?? this.env.OPENAI_API_KEY ?? "", maxRetries: 2, timeout: 60_000, fetch: this.#errand }),
      { recordInputs: RECORD_WORDS, recordOutputs: RECORD_WORDS },
    ));
  }
  async #ask(request: Parameters<Model>[0]): Promise<ModelReply> {
    try {
      return await openAiModel(this.#openAi())(request);
    } catch (error) {
      // The key has expired or hit its own limit at OpenAI. That's the last line of defence, and only a different key will fix it.
      const { status, code } = error as { status?: number; code?: string };
      // Too many requests in one minute is different: that passes by itself.
      if (status === 401 || (status === 429 && code !== "rate_limit_exceeded")) this.#keep("refused", code ?? "no longer works");
      throw error;
    }
  }

  // ---------- reaching the outside ----------

  /** One search makes about 80 requests, and the free plan allows 50 for each tap. Errands run separately, so each has its own allowance. */
  #errand: typeof fetch = (input, init) => {
    const helper = this.env.ERRANDS.get(this.env.ERRANDS.idFromName(this.ctx.id.toString()));
    return helper.fetch(new Request(input as RequestInfo, { ...(init as RequestInit), redirect: "manual" }));
  };

  #web(): Web {
    const search = searcher(() => this.#openAi(), this.#errand);
    return {
      // Someone using their own key gets OpenAI's search, so the free searches are left for the free plans.
      search: (query, near) => search(query, near, !this.#kept("key")),
      async open(address) {
        let refused: Error | null = null;
        const page = await quickRead(address, assertWebAddress, this.fetch).catch((error: Error) => {
          if (error instanceof Unreadable) throw error;
          refused = error;
          return null;
        });
        if (page) return page;
        return tavilyRead(address, this.fetch).catch((error) => {
          throw refused ?? error;
        });
      },
      close: async () => {},
      fetch: this.#errand,
      mapQueue: { last: Promise.resolve() },
    };
  }

  #planDays(): string[] | null {
    const [plan] = this.ctx.storage.sql.exec<{ days: string }>("SELECT days FROM plans").toArray();
    return plan ? (JSON.parse(plan.days) as string[]) : null;
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const starting = pathname === "/api/plans" || pathname === "/api/demo";
    let key = "";
    if (starting) {
      // Everyone who starts a free plan gets to finish it, so it's counted here and not when they search.
      key = String(((await request.clone().json().catch(() => ({}))) as { key?: unknown }).key ?? "").trim();
      const no = key ? await checkKey(key).then(() => null, (error: Error) => error.message) : await everyone(this.env).start(await this.#visitor(request));
      if (no) return sorry(402, no);
    }
    const nodd = this.#open(starting ? request.headers.get(NEW_PLAN) : null);
    if (key) this.#keep("key", key);
    if (!nodd) return sorry(404, "We can't find that plan. Check the link.");

    if (pathname.startsWith("/live/")) {
      if (request.headers.get("upgrade") !== "websocket") return sorry(426, "This address is for phones that are staying in touch.");
      if (this.ctx.getWebSockets().length >= PHONES_IN_A_ROOM) return sorry(429, "Too many phones have this plan open.");
      const { 0: theirs, 1: ours } = new WebSocketPair();
      this.ctx.acceptWebSocket(ours);
      return new Response(null, { status: 101, webSocket: theirs });
    }

    const response = await nodd.app.fetch(request);
    if (starting || pathname.endsWith("/new-days")) {
      const days = this.#planDays();
      if (days) await this.ctx.storage.setAlarm(Date.parse(days.at(-1)!) + (KEEP_DAYS + 1) * DAY);
      else {
        await this.#clearOut();
        if (starting && !key) await everyone(this.env).giveBack(await this.#visitor(request));
      }
    }
    return response;
  }

  /** Enough to count one person's plans for a day, without keeping their address. */
  async #visitor(request: Request): Promise<string> {
    const day = new Date().toISOString().slice(0, 10);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${day} ${request.headers.get("cf-connecting-ip")} ${this.env.OPENAI_API_KEY}`));
    return `${day} ${btoa(String.fromCharCode(...new Uint8Array(hash).slice(0, 12)))}`;
  }

  /** The first message says which plan and which friend. The room can sleep in between, so it's kept with the connection. */
  async webSocketMessage(phone: WebSocket, message: string | ArrayBuffer) {
    try {
      if (typeof message !== "string" || message.length > 300) throw new Error("Not a hello");
      const { planId, token } = JSON.parse(message) as { planId: string; token: string | null };
      phone.serializeAttachment({ planId, token });
      phone.send(JSON.stringify(this.#open(null)!.viewFor(planId, token)));
    } catch {
      phone.close(1008, "No such plan");
    }
  }
  async webSocketClose(phone: WebSocket) {
    phone.close();
  }

  #tellPhones() {
    for (const phone of this.ctx.getWebSockets()) {
      const seat = phone.deserializeAttachment() as { planId: string; token: string | null } | null;
      if (!seat) continue;
      try {
        phone.send(JSON.stringify(this.#nodd!.viewFor(seat.planId, seat.token)));
      } catch {
        phone.close(1011);
      }
    }
  }

  /** Two weeks after the last day it could have been, everything anyone said is deleted. */
  async alarm() {
    await this.#clearOut();
  }
  async #clearOut() {
    for (const phone of this.ctx.getWebSockets()) phone.close(1000, "This plan has been cleared");
    this.#nodd = null;
    this.#client = null;
    await this.ctx.storage.deleteAll();
  }
}
export const Room = Sentry.instrumentDurableObjectWithSentry(() => sentryOptions as Sentry.CloudflareOptions, PlanRoom);

/** Makes one request to the outside for a room. */
export class Errands extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    return fetch(request, { redirect: "manual" });
  }
}

/** Counts the free plans for the whole site. */
export class Allowance extends DurableObject<Env> {
  #used(who: string): number {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS used (who TEXT PRIMARY KEY, plans INTEGER NOT NULL)");
    return this.ctx.storage.sql.exec<{ plans: number }>("SELECT plans FROM used WHERE who = ?", who).toArray()[0]?.plans ?? 0;
  }
  #add(who: string, plans: number) {
    this.ctx.storage.sql.exec("INSERT INTO used (who, plans) VALUES (?, MAX(0, ?)) ON CONFLICT (who) DO UPDATE SET plans = MAX(0, plans + ?)", who, plans, plans);
  }

  left(): Free {
    const of = Number(this.env.FREE_PLANS);
    const open = !!this.env.OPENAI_API_KEY && Date.now() < Date.parse(this.env.FREE_UNTIL);
    return { left: open ? Math.max(0, of - this.#used("everyone")) : 0, of, until: this.env.FREE_UNTIL };
  }
  /** Null if they can go ahead for free. If not, why. */
  start(visitor: string): string | null {
    if (Date.now() >= Date.parse(this.env.FREE_UNTIL)) return "The free plans have finished. You can still use Nodd with your own OpenAI key.";
    if (this.left().left === 0) return "The free plans have run out. You can still use Nodd with your own OpenAI key.";
    if (this.#used(visitor) >= Number(this.env.FREE_PLANS_EACH_A_DAY)) return "That's all your free plans for today. Come back tomorrow, or use your own OpenAI key.";
    this.ctx.storage.sql.exec("DELETE FROM used WHERE who <> 'everyone' AND who < ?", new Date().toISOString().slice(0, 10));
    this.#add(visitor, 1);
    this.#add("everyone", 1);
    return null;
  }
  /** The plan never got started, so it doesn't count. */
  giveBack(visitor: string) {
    this.#add(visitor, -1);
    this.#add("everyone", -1);
  }
}

/** Asks OpenAI whether a key works, which costs nothing. */
async function checkKey(key: string): Promise<void> {
  if (!/^sk-[\w-]{20,250}$/.test(key)) throw new Error("That doesn't look like an OpenAI key. They start with sk-");
  const { status } = await fetch(`https://api.openai.com/v1/models/${MODEL}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) }).catch(() => ({ status: 0 }));
  if (status === 401) throw new Error("OpenAI didn't recognise that key. Check you copied all of it.");
  if (status === 404) throw new Error(`That key isn't allowed to use ${MODEL}.`);
  // 403 is a key that's limited to certain jobs and can't look models up. That's a sensible key to have, so give it a go.
  if (status !== 200 && status !== 403) throw new Error("We couldn't check that key just now. Try again in a moment.");
}
