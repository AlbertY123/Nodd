/** npm run groups [-- part of a group id ...]   Runs the thirty test groups, or with "-- fresh" the twelve new ones, and prints how each one went. Stops itself if it gets expensive. */
import * as Sentry from "@sentry/node";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { NOTHING_STATED, settleOrdinaryThings } from "../server/check.ts";
import { openAiModel, type Model } from "../server/model.ts";
import { createPlanner } from "../server/plan.ts";
import { RELEASE } from "../server/settings.ts";
import { openStore } from "../server/sqlite.ts";
import type { Place } from "../server/types.ts";
import { realWeb } from "../server/web.ts";
import { TEST_GROUPS, type TestGroup } from "./groups.ts";

const LIMIT_DOLLARS = 1;
const AT_ONCE = 4;
/** Names this batch in Sentry, so two batches can be compared. */
const RUN = process.env.NODD_RUN ?? `${RELEASE} ${new Date().toISOString().slice(5, 16).replace("T", " ")}`;
const PRICE = { in: 0.1e-6, cached: 0.01e-6, out: 0.5e-6 }; // GPT-6 Luna, dollars per token
const only = process.argv.slice(2);
const wanted = TEST_GROUPS.filter((g) => (only.length ? only.some((o) => g.id.includes(o)) : !g.id.startsWith("fresh")));

const web = realWeb();
const real = openAiModel();
let spent = 0;
const placesFile = (g: TestGroup) => `data/saved-places/${g.city}.json`;
mkdirSync("data/saved-places", { recursive: true });
mkdirSync("data/runs", { recursive: true });

async function run(test: TestGroup) {
  let tokens = 0;
  const model: Model = async (request) => {
    if (spent > LIMIT_DOLLARS) throw new Error(`Stopped at $${LIMIT_DOLLARS}`);
    const reply = (await real(request)) as Awaited<ReturnType<Model>> & { usage?: { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number } } };
    const { input_tokens = 0, output_tokens = 0, input_tokens_details } = reply.usage ?? {};
    const cached = input_tokens_details?.cached_tokens ?? 0;
    tokens += input_tokens + output_tokens;
    spent += (input_tokens - cached) * PRICE.in + cached * PRICE.cached + output_tokens * PRICE.out;
    return reply;
  };
  const store = openStore(":memory:");
  const { what, where, days, people } = test.group;
  const { planId, starterKey } = store.createPlan(what, where, days);
  const friends = people.map((p, i) => {
    const { friend } = store.addFriend(planId, p.name, p.from, i ? undefined : starterKey);
    store.saveAnswers(friend.id, p.answers);
    store.markAnswered(friend.id);
    return friend;
  });
  if (!test.live) {
    if (!existsSync(placesFile(test))) return { id: test.id, outcome: "skipped: run the live group for this city first", seconds: 0, tokens: 0 };
    // Saved before there was a checklist, so it's filled in from what was saved.
    const saved = (JSON.parse(readFileSync(placesFile(test), "utf8")) as Place[]).map((p) => {
      const serves = /restaurant|pub|bar\b|cafe|café|brunch|diner|food|bistro|tasca|lunch|eatery/i.test(p.what);
      const vegetarian = /vegetarian/i.test(p.about.join()) ? "yes" : "not stated";
      return { ...p, serves, checklist: settleOrdinaryThings({ serves, checklist: { ...NOTHING_STATED, vegetarian } }) };
    });
    store.savePlaces(planId, saved);
  }
  const planner = createPlanner({
    store, model, web, askMs: 10_000,
    tell: () => friends.forEach((f) => {
      const { ask } = planner.showing(planId, f.id);
      if (!ask) return;
      // A question can be about money, about something nobody could confirm, or both.
      const about = [...(/\bover\b|more than/i.test(ask.question) ? ["a bit over" as const] : []), ...(/confirm|can't tell|not sure|n't stated|unclear/i.test(ask.question) ? ["not confirmed" as const] : [])];
      const yes = test.accepts ? about.length > 0 && about.every((a) => (test.accepts![f.name] ?? []).includes(a)) : test.stretch === "yes";
      setTimeout(() => planner.answerAsk(f.id, ask.id, yes), 200);
    }),
  });
  store.moveStatus(planId, "asking", "working");
  const start = performance.now();
  await Sentry.withIsolationScope(() =>
    Sentry.startNewTrace(() => {
      Sentry.setConversationId(planId);
      Sentry.setTag("test_group", test.id);
      return planner.run(planId, null, { "nodd.test_run": RUN, "nodd.test_group": test.id, "nodd.saved_places": !test.live });
    }),
  );
  const seconds = Math.round((performance.now() - start) / 100) / 10;
  const plan = store.plan(planId)!;
  if (test.live && !test.accepts && plan.places.length && !existsSync(placesFile(test))) writeFileSync(placesFile(test), JSON.stringify(plan.places, null, 1));
  const outcome = plan.status === "on" ? `on: ${plan.places.find((p) => p.id === plan.pick!.placeId)!.name}, ${plan.pick!.date} ${plan.pick!.start}` : plan.status === "none" ? "no plan" : "failed";
  const result = { id: test.id, outcome, seconds, tokens };
  console.log(`${test.id.padEnd(26)} ${String(seconds).padStart(6)}s ${String(tokens).padStart(8)} tokens  ${outcome}`);
  store.close();
  return result;
}

// Live scouting goes one at a time, so the groups don't slow each other's browser down and spoil the timings.
const results = [];
for (const g of wanted.filter((g) => g.live)) results.push(await run(g));
const queue = wanted.filter((g) => !g.live);
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let g = queue.shift(); g; g = queue.shift()) results.push(await run(g));
}));

console.log(`\n"${RUN}": ${results.length} groups, about $${spent.toFixed(3)}`);
writeFileSync(`data/runs/${RELEASE.replace("@", "-")}-${new Date().toISOString().slice(0, 16).replace(":", "")}.json`, JSON.stringify(results, null, 1));
await web.close();
await Sentry.flush(5000);
process.exit(0);
