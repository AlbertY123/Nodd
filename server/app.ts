import * as Sentry from "@sentry/node";
import { Hono } from "hono";
import { DEMO_GROUPS, type DemoGroup } from "./demo.ts";
import type { Model } from "./model.ts";
import { createPlanner } from "./plan.ts";
import { RELEASE, SENTRY_ENVIRONMENT } from "./settings.ts";
import type { PlanRow, Store } from "./store.ts";
import type { Answers, Friend, PhoneView, Rule, Spot } from "./types.ts";
import type { Web } from "./pages.ts";
import { currencyFor, dayLabel, dayName, findSpots, FIRST_HOUR, isDate, LAST_HOUR, shiftDays, ticketFor } from "./when-where.ts";

const MAX_FRIENDS = 6;
const MAX_DAYS = 4;

class Oops extends Error {
  status: 400 | 402 | 403 | 404 | 409;
  constructor(status: 400 | 402 | 403 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

// ---------- checking what phones send ----------

const words = (value: unknown, max: number) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "");
function spot(value: unknown, message: string): Spot {
  const s = value as Spot | null;
  if (!s || typeof s !== "object" || !words(s.label, 200) || !Number.isFinite(s.lat) || !Number.isFinite(s.lon) || Math.abs(s.lat) > 90 || Math.abs(s.lon) > 180) throw new Oops(400, message);
  return { label: words(s.label, 200), name: words(s.name, 80) || words(s.label, 80), country: /^[A-Z]{2}$/.test(s.country) ? s.country : "", lat: s.lat, lon: s.lon };
}
function days(value: unknown): string[] {
  const list = Array.isArray(value) ? [...new Set(value.filter(isDate))].sort() : [];
  // A day either side of the server's today, so every time zone can pick its own today.
  const today = new Date().toISOString().slice(0, 10);
  if (!list.length || list.length > MAX_DAYS || list[0]! < shiftDays(today, -1) || list.at(-1)! > shiftDays(today, 60)) throw new Oops(400, `Pick between one and ${MAX_DAYS} days.`);
  return list;
}
const rules = (value: unknown): Rule[] =>
  Array.isArray(value) ? value.map((r) => ({ text: words(r?.text, 120), must: r?.must === true })).filter((r) => r.text).slice(0, 8) : [];

/** The public copy gives away a set number of plans, then asks for the starter's own OpenAI key. */
export interface Purse {
  /** Null if it's paid for. If not, a sentence saying why, and the starter is asked for a key. */
  take(kind: "search" | "note"): string | null;
  /** Throws a readable message if the key doesn't work. */
  addKey(key: string): Promise<void>;
  paying(): "free" | "own key" | "nobody";
}

export interface AppParts {
  store: Store;
  model: Model;
  web: Web;
  demo?: boolean;
  askMs?: number;
  /** Told after every change, for phones that are connected some other way than `listen`. */
  changed?: (planId: string) => void;
  /** Given each search, for a server that would otherwise stop once the tap has been answered. */
  background?: (search: Promise<void>) => void;
  /** Who pays for this plan's searches. Left out when it's simply whoever runs Nodd. */
  purse?: Purse;
  /** Plans get this name instead of a new one. */
  planId?: string;
}

/** The two questions that aren't about any one plan. */
export function openRoutes(app: Hono) {
  app.get("/api/config", (c) => c.json({ dsn: process.env.SENTRY_BROWSER_DSN || null, release: RELEASE, environment: SENTRY_ENVIRONMENT }));

  // POST, so where someone lives never ends up in an address or a log.
  app.post("/api/where", async (c) => {
    const query = words((await c.req.json<{ query: string }>()).query, 80);
    if (query.length < 2) return c.json({ spots: [] });
    try {
      return c.json({ spots: await findSpots(query, undefined, true, fetch, c.req.header("cf-ipcountry")) });
    } catch (error) {
      console.error((error as Error).message); // Says why, never what was typed.
      throw new Oops(409, "We couldn't look that up just now. Try again in a moment.");
    }
  });
}

export function sayWhatWentWrong(app: Hono) {
  app.onError((error, c) => {
    // 402 is "payment required": the phone shows the box for a key.
    if (error instanceof Oops) return c.json({ error: error.message, ...(error.status === 402 ? { needsKey: true } : {}) }, error.status);
    if (error instanceof SyntaxError) return c.json({ error: "That didn't come through properly. Try again." }, 400);
    console.error(error.message);
    Sentry.captureException(error);
    return c.json({ error: "Something went wrong on our side. Try again." }, 500);
  });
}

export function createApp({ store, model, web, demo = false, askMs, changed, background, purse, planId: givenId }: AppParts) {
  const listeners = new Map<string, Set<() => void>>();
  /** Every open phone in the group hears about a change in the same moment. */
  function tellEveryone(planId: string) {
    // Redrawing phones isn't part of working out a plan, so it stays out of the plan's trace.
    Sentry.withActiveSpan(null, () => {
      for (const listener of listeners.get(planId) ?? []) listener();
      changed?.(planId);
    });
  }
  function listen(planId: string, listener: () => void) {
    const set = listeners.get(planId) ?? new Set();
    listeners.set(planId, set.add(listener));
    return () => {
      set.delete(listener);
      if (set.size === 0) listeners.delete(planId);
    };
  }
  const planner = createPlanner({ store, model, web, tell: tellEveryone, ...(askMs ? { askMs } : {}) });

  function needPlan(planId: string): PlanRow {
    const plan = store.plan(planId);
    if (!plan) throw new Oops(404, "We can't find that plan. Check the link.");
    return plan;
  }
  function needFriend(planId: string, header: string | undefined): Friend {
    const friend = header ? store.friendByToken(planId, header) : null;
    if (!friend) throw new Oops(403, "Open the link from your group chat to join first.");
    return friend;
  }

  function viewFor(planId: string, token: string | null): PhoneView {
    const plan = needPlan(planId);
    const me = token ? store.friendByToken(planId, token) : null;
    const now = planner.showing(planId, me?.id ?? null);
    const currency = currencyFor(plan.where.country);
    const place = plan.pick && plan.places.find((p) => p.id === plan.pick!.placeId);
    return {
      plan: {
        id: plan.id,
        what: plan.what,
        where: plan.where.name,
        days: plan.days.map((date) => ({ date, day: dayName(date), label: dayLabel(date) })),
        currency,
        status: plan.status,
        friends: store.friends(planId).map(({ name, colour, answered, out, starter }) => ({ name, colour, answered, out, starter })),
        progress: me && plan.status === "working" ? now.progress : null,
        ticket: me && place && plan.status === "on" ? ticketFor(place, plan.pick!, currency) : null,
        change: me ? plan.change : null,
        tooFew: plan.tooFew,
        problem: me ? now.problem : null,
        needsKey: !!me && purse?.paying() === "nobody",
      },
      me: me && {
        name: me.name,
        colour: me.colour,
        starter: me.starter,
        answered: me.answered,
        out: me.out,
        answers: store.answersOf(me.id),
        why: plan.status === "on" && !me.out ? store.whyFor(me.id) : [],
        activity: now.activity,
        ballot: now.ballot,
        ask: now.ask,
      },
      trace: me ? now.trace : null,
    };
  }

  const app = new Hono();
  sayWhatWentWrong(app);
  /** Puts a whole group's traces together in Sentry, and names the request after what it does. */
  const label = (name: string, planId?: string) => {
    if (planId) Sentry.setConversationId(planId);
    const span = Sentry.getActiveSpan();
    if (span) Sentry.updateSpanName(Sentry.getRootSpan(span), name);
  };

  const run: typeof planner.run = (...job) => {
    const search = planner.run(...job);
    background?.(search);
    return search;
  };
  const pay = (kind: "search" | "note") => {
    const no = purse?.take(kind);
    if (no) throw new Oops(402, no);
  };

  openRoutes(app);
  app.get("/api/free", (c) => c.json(null)); // Nothing's being given away on your own computer.

  app.post("/api/plans", async (c) => {
    label("Start a plan");
    const body = await c.req.json<{ what: string; where: Spot; days: string[] }>();
    const what = words(body.what, 120);
    if (what.length < 2) throw new Oops(400, "Say what you're up for.");
    return c.json(store.createPlan(what, spot(body.where, "Pick a place from the list."), days(body.days), givenId));
  });

  app.get("/api/plans/:id", (c) => c.json(viewFor(c.req.param("id"), c.req.header("x-nodd-friend") ?? null)));

  app.post("/api/plans/:id/join", async (c) => {
    const plan = needPlan(c.req.param("id"));
    label("Join a plan", plan.id);
    if (plan.status !== "asking") throw new Oops(409, "This plan's already been made, so it's too late to join.");
    const body = await c.req.json<{ name: string; from: Spot; starterKey?: string }>();
    const name = words(body.name, 20);
    if (!name) throw new Oops(400, "Pop your first name in.");
    const from = spot(body.from, "Pick where you're coming from.");
    const already = store.friends(plan.id);
    if (already.length >= MAX_FRIENDS) throw new Oops(409, `This plan is full. Nodd works for up to ${MAX_FRIENDS} people.`);
    if (already.some((f) => f.name.toLowerCase() === name.toLowerCase())) throw new Oops(409, `There's already a ${name} here. Add an initial.`);
    const { token } = store.addFriend(plan.id, name, from, typeof body.starterKey === "string" ? body.starterKey : undefined);
    tellEveryone(plan.id);
    return c.json({ token });
  });

  /** Saves private answers. If there's a note, their agent reads it and shows them what it understood before anything counts. */
  app.put("/api/plans/:id/answers", async (c) => {
    const plan = needPlan(c.req.param("id"));
    const me = needFriend(plan.id, c.req.header("x-nodd-friend"));
    label("Save private answers", plan.id);
    if (plan.status !== "asking") throw new Oops(409, "The search has already started.");
    const body = await c.req.json<{ free: string[]; spend: number | null; note: string }>();
    const hours = new Set(plan.days.flatMap((d) => Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, i) => `${d}T${String(FIRST_HOUR + i).padStart(2, "0")}`)));
    const free = Array.isArray(body.free) ? [...new Set(body.free)].filter((h) => hours.has(h)).sort() : [];
    if (!free.length) throw new Oops(400, "Mark at least one time you're free.");
    if (body.spend !== null && !(Number.isFinite(body.spend) && body.spend >= 0)) throw new Oops(400, "Pick the most you'd spend.");
    const note = words(body.note, 400);
    const before = store.answersOf(me.id);
    const known = before && before.note === note ? before.rules : null;
    if (note && !known) pay("note");
    const answers: Answers = { free, spend: body.spend, note, rules: known ?? (await planner.readNote(plan, me, note)), agreed: [] };
    store.saveAnswers(me.id, answers);
    // Nothing new to check, so they're done.
    if (!note || known) store.markAnswered(me.id);
    tellEveryone(plan.id);
    return c.json({ rules: answers.rules, check: !!note && !known });
  });

  app.post("/api/plans/:id/confirm", async (c) => {
    const plan = needPlan(c.req.param("id"));
    const me = needFriend(plan.id, c.req.header("x-nodd-friend"));
    label("Confirm private answers", plan.id);
    if (plan.status !== "asking") throw new Oops(409, "The search has already started.");
    const answers = store.answersOf(me.id);
    if (!answers) throw new Oops(409, "Answer the questions first.");
    store.saveAnswers(me.id, { ...answers, rules: rules((await c.req.json<{ rules: Rule[] }>()).rules) });
    store.markAnswered(me.id);
    tellEveryone(plan.id);
    return c.json({ ok: true });
  });

  app.post("/api/plans/:id/find", (c) => {
    const plan = needPlan(c.req.param("id"));
    const me = needFriend(plan.id, c.req.header("x-nodd-friend"));
    label("Find our plan", plan.id);
    if (!me.starter) throw new Oops(403, "Only the person who started the plan can do that.");
    const going = store.friends(plan.id).filter((f) => !f.out);
    if (going.length < 2) throw new Oops(409, "You need at least two people.");
    if (going.some((f) => !f.answered)) throw new Oops(409, "Not everyone has answered yet.");
    if (plan.status !== "asking") return c.json({ ok: true });
    pay("search");
    if (store.moveStatus(plan.id, "asking", "working")) void run(plan.id, null);
    return c.json({ ok: true });
  });

  /** The free plans have run out, so the starter is paying for this one. */
  app.post("/api/plans/:id/key", async (c) => {
    const plan = needPlan(c.req.param("id"));
    const me = needFriend(plan.id, c.req.header("x-nodd-friend"));
    if (!purse) throw new Oops(404, "This copy of Nodd doesn't need a key.");
    if (!me.starter) throw new Oops(403, "Only the person who started the plan can do that.");
    try {
      await purse.addKey(words((await c.req.json<{ key: string }>()).key, 300));
    } catch (error) {
      throw new Oops(402, (error as Error).message);
    }
    tellEveryone(plan.id);
    return c.json({ ok: true });
  });

  /** A yes or no to a private question. */
  app.post("/api/plans/:id/ask", async (c) => {
    const plan = needPlan(c.req.param("id"));
    const me = needFriend(plan.id, c.req.header("x-nodd-friend"));
    label("Answer a private question", plan.id);
    const { askId, yes } = await c.req.json<{ askId: string; yes: boolean }>();
    if (!planner.answerAsk(me.id, askId, yes === true)) throw new Oops(409, "That question's gone. We've moved on.");
    return c.json({ ok: true });
  });

  app.post("/api/plans/:id/changed", async (c) => {
    const plan = needPlan(c.req.param("id"));
    const me = needFriend(plan.id, c.req.header("x-nodd-friend"));
    label("Something's changed", plan.id);
    const body = await c.req.json<{ what: "cant-make-it" | "closed" | "words"; words?: string }>();
    if (me.out) throw new Oops(409, "You're already out of this one.");
    if (!plan.pick || plan.status !== "on") throw new Oops(409, "The plan is already being changed.");
    const lock = () => {
      if (!store.moveStatus(plan.id, "on", "working")) throw new Oops(409, "The plan is already being changed.");
    };
    const leave = () => {
      lock();
      store.dropOut(me.id);
      void run(plan.id, { kind: "dropout", name: me.name });
      return c.json({ result: "out" });
    };

    if (body.what === "cant-make-it") return leave();
    if (body.what === "closed") {
      pay("search");
      lock();
      store.saveClosed(plan.id, [...plan.closed, plan.pick.placeId]);
      void run(plan.id, { kind: "closed" });
      return c.json({ result: "replan" });
    }
    const said = words(body.words, 300);
    if (body.what !== "words" || !said) throw new Oops(400, "Tell us what's changed.");
    pay("search");
    // Checked privately first. If the plan still suits them, nobody else hears about it.
    const result = await planner.readUpdate(plan, me, said);
    if (result === "replan") {
      lock();
      void run(plan.id, { kind: "answers" });
    }
    return c.json({ result });
  });

  app.post("/api/plans/:id/new-days", async (c) => {
    const plan = needPlan(c.req.param("id"));
    needFriend(plan.id, c.req.header("x-nodd-friend"));
    label("Try other days", plan.id);
    const next = days((await c.req.json<{ days: string[] }>()).days);
    if (!store.moveStatus(plan.id, "none", "asking")) throw new Oops(409, "Someone's already moved it.");
    store.askAgain(plan.id, next);
    tellEveryone(plan.id);
    return c.json({ ok: true });
  });

  // Made-up people for the four-phone page, so the later screens can be reached without filling in every phone.
  if (demo) {
    app.post("/api/demo", async (c) => {
      const { group } = await c.req.json<{ group: DemoGroup }>();
      if (!Object.hasOwn(DEMO_GROUPS, group)) throw new Oops(400, "No such group.");
      const made = DEMO_GROUPS[group]();
      const { planId, starterKey } = store.createPlan(made.what, made.where, made.days, givenId);
      const phones = made.people.map((person, i) => {
        const { friend, token } = store.addFriend(planId, person.name, person.from, i === 0 ? starterKey : undefined);
        store.saveAnswers(friend.id, person.answers);
        store.markAnswered(friend.id);
        return { seat: person.name.toLowerCase(), token };
      });
      return c.json({ planId, phones });
    });
  }

  app.all("/api/*", (c) => c.json({ error: "Not found." }, 404));
  return { app, listen, viewFor };
}
