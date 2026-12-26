/** Runs one group's search from the tap to the ticket, as one Sentry trace. */
import * as Sentry from "@sentry/node";
import { randomUUID } from "node:crypto";
import { agentName, askMyPerson, considerPlan, readNote, readUpdate, voteOnPlaces, type Client, type Reply, type Vote } from "./agents/friend.ts";
import { makePlan, type Shortlisted } from "./agents/planner.ts";
import { scoutPlaces } from "./agents/scout.ts";
import { brokenLimits, PlanBreaksPrivateLimit, PrivateNoteInWebSearch, privateSlips, privateTopicsIn, startsThatSuit, whatWasPossible } from "./check.ts";
import { RECORD_WORDS } from "./settings.ts";
import type { Model } from "./model.ts";
import type { PlanRow, Store } from "./store.ts";
import type { Change, Friend, PhoneView, Pick, Place, Rule } from "./types.ts";
import type { Web } from "./pages.ts";
import { currencyFor, inMoney, tripMinutes } from "./when-where.ts";

const PLACES_WANTED = 6;
const MORE_PLACES = 3;
/** Nobody wants a phone that keeps asking. One more is allowed after a second search, or there'd be no point in searching. */
const QUIET_ASKS_EACH = 2;

export interface Parts { store: Store; model: Model; web: Web; tell: (planId: string) => void; askMs?: number }
/** Why a finished plan is being looked at again. */
export type Because = { kind: "closed" } | { kind: "dropout"; name: string } | { kind: "answers" };

type Progress = NonNullable<PhoneView["plan"]["progress"]>;
type PhoneBallot = NonNullable<PhoneView["me"]>["ballot"];
interface Ask { id: string; question: string; settle: (answer: "yes" | "no" | "no reply") => void }

export function createPlanner({ store, model, web, tell, askMs = 90_000 }: Parts) {
  // Only matters while a search is running, so it lives in memory.
  const progress = new Map<string, Progress>();
  const activity = new Map<string, string[]>();
  const ballots = new Map<string, PhoneBallot>();
  const asks = new Map<string, Ask>();
  const problems = new Map<string, string>();
  const traces = new Map<string, { sentryTrace: string; baggage: string }>();

  const clientFor = (plan: PlanRow, friend: Friend): Client => ({ friend, answers: store.answersOf(friend.id)!, currency: currencyFor(plan.where.country) });

  /** Shows a private question on one phone. No answer in time counts as a no. */
  function askOnPhone(friend: Friend, question: string): Promise<"yes" | "no" | "no reply"> {
    return new Promise((done) => {
      const settle: Ask["settle"] = (answer) => {
        clearTimeout(timer);
        asks.delete(friend.id);
        tell(friend.planId);
        done(answer);
      };
      const timer = setTimeout(() => settle("no reply"), askMs);
      asks.set(friend.id, { id: randomUUID(), question, settle });
      tell(friend.planId);
    });
  }

  async function search(planId: string, because: Because | null, span: Sentry.Span): Promise<void> {
    const plan = store.plan(planId)!;
    const currency = currencyFor(plan.where.country);
    const going = store.friends(planId).filter((f) => !f.out && f.answered);
    const byName = new Map(going.map((f) => [f.name, f]));
    span.setAttributes({ "nodd.friends": going.length, "nodd.where": plan.where.label, "nodd.search_provider": process.env.TAVILY_API_KEY ? "tavily" : "openai" });
    for (const f of going) {
      activity.set(f.id, []);
      ballots.set(f.id, []);
    }

    if (going.length < 2) {
      span.setAttribute("nodd.outcome", "too few people");
      return store.finish(planId, { pick: null, change: null, tooFew: true, why: new Map() });
    }

    // Someone dropping out can't break the plan for anyone who's left, so nobody else is bothered.
    if (because?.kind === "dropout" && plan.pick) {
      span.setAttribute("nodd.outcome", "still on");
      const why = new Map(going.map((f) => [f.id, store.whyFor(f.id)]));
      return store.finish(planId, { pick: plan.pick, change: { text: `${because.name} can't make it. Still on.`, placeChanged: false, timeChanged: false }, tooFew: false, why });
    }

    // If there's no hour when everyone's free, no place can fix that. Say so now.
    if (whatWasPossible([], plan.days, going.map((f) => store.answersOf(f.id)!)).sharedHours === 0) {
      span.setAttributes({ "nodd.outcome": "no plan works", "nodd.shared_free_hours": 0, "nodd.a_plan_looked_possible": false, "nodd.rounds": 0 });
      return store.finish(planId, { pick: null, change: null, tooFew: false, why: new Map() });
    }

    // An alarm on the way out: the only place this app sends words to anyone else is a web search.
    let privateSearches = 0;
    const usual = new Map<string, ReturnType<Web["search"]>>();
    const knocked = new Map<string, Promise<boolean>>();
    const turnedAway = new Set<string>();
    const siteOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");
    const watched: Web = {
      ...web,
      search(query, near, kind) {
        // Every group gets these two, so they say nothing about this one. Once is enough, even if the scout goes out again.
        if (kind === "usual") return usual.get(query) ?? usual.set(query, web.search(query, near)).get(query)!;
        const topics = privateTopicsIn(query, `${plan.what} ${plan.where.label}`, going.map((f) => store.answersOf(f.id)!));
        if (topics.length) {
          span.setAttribute("nodd.private_searches", ++privateSearches);
          // With real people, not even the topic goes to Sentry.
          if (RECORD_WORDS) Sentry.getActiveSpan()?.setAttribute("nodd.private_topic", topics.join(", "));
          Sentry.captureException(new PrivateNoteInWebSearch("Something a friend told only their agent was put into a web search"), RECORD_WORDS ? { tags: { private_topic: topics[0]! }, extra: { search: query } } : {});
        }
        return web.search(query, near);
      },
      // One "no" from a website is an answer. Whoever else wants that site waits for the first try, then leaves it alone.
      async open(url) {
        const site = siteOf(url);
        const first = knocked.get(site);
        if (first) {
          if (await first) throw new Error("This website already turned us away");
          return web.open(url);
        }
        const page = web.open(url);
        knocked.set(site, page.then(() => false, (error: Error) => {
          const no = /answered (401|403|429|451)|ENOTFOUND|SSL/.test(error.message);
          if (no) turnedAway.add(site);
          return no;
        }));
        return page;
      },
      refused: (url) => turnedAway.has(siteOf(url)),
    };
    span.setAttribute("nodd.private_searches", 0);

    // 1. The scout finds real places. It never hears from the agents, so it has nothing private to pass on.
    let places = plan.places;
    const seen: Progress = { stage: "looking", places: [] };
    if (places.length === 0) {
      progress.set(planId, seen);
      tell(planId);
      const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      const same = (p: Progress["places"][number], name: string, site: string) => new URL(p.site).hostname === new URL(site).hostname || plain(p.name).includes(plain(name)) || plain(name).includes(plain(p.name));
      places = await scoutPlaces(model, watched, { what: plan.what, where: plan.where, days: plan.days, currency, wanted: PLACES_WANTED }, {
        reading(name, site) {
          if (seen.places.some((p) => same(p, name, site))) return;
          seen.places.push({ name, site, read: false, done: false });
          tell(planId);
        },
        read(name, site) {
          const row = seen.places.find((p) => same(p, name, site));
          if (!row || row.read) return;
          row.read = true;
          tell(planId);
        },
        saved(place) {
          const row = seen.places.find((p) => same(p, place.name, place.site));
          if (row) Object.assign(row, { name: place.name, site: place.site, read: true, done: true });
          else seen.places.push({ name: place.name, site: place.site, read: true, done: true });
          tell(planId);
        },
      });
      store.savePlaces(planId, places);
      if (places.length === 0) throw new Error("The scout came back with no places");
    }
    const usable = () => places.filter((p) => !plan.closed.includes(p.id));

    // 2. The secret vote. Every agent votes on every place at once. Only places nobody ruled out go to the planner.
    const answersOf = () => going.map((f) => store.answersOf(f.id)!);
    const votes = new Map<string, Map<string, Vote>>(going.map((f) => [f.id, new Map()]));
    const vote = (candidates: Place[]): Promise<Shortlisted[]> => {
      const suitable = candidates.map((place) => ({ place, starts: startsThatSuit(place, plan.days, answersOf()) })).filter((c) => c.starts.length > 0);
      return Sentry.startSpan({ op: "nodd.vote", name: `Secret vote on ${suitable.length} ${suitable.length === 1 ? "place" : "places"}`, attributes: { "nodd.places_voted_on": suitable.length, "nodd.places_at_a_bad_time": candidates.length - suitable.length } }, async (voting) => {
        if (suitable.length) {
          await Promise.all(going.map(async (friend) => {
            const cast = await voteOnPlaces(model, clientFor(plan, friend), suitable.map((c) => c.place));
            for (const { place } of suitable) {
              votes.get(friend.id)!.set(place.id, cast.get(place.id)!);
              ballots.get(friend.id)!.push({ place: place.name, ...cast.get(place.id)! });
            }
            Sentry.withActiveSpan(null, () => tell(planId));
          }));
        }
        const cast = (place: Place, kind: Vote["vote"]) => going.filter((f) => votes.get(f.id)!.get(place.id)!.vote === kind).length;
        const left = suitable.filter(({ place }) => cast(place, "no") === 0).map((c) => ({ ...c, toCheck: cast(c.place, "check") })).sort((a, b) => a.toCheck - b.toCheck);
        voting.setAttributes({ "nodd.places_left": left.length, "nodd.result": suitable.map(({ place }) => `${place.name}: ${cast(place, "works")} work, ${cast(place, "check")} to check, ${cast(place, "no")} no`).join("; ") });
        return left;
      });
    };
    progress.set(planId, { stage: "voting", places: seen.places.filter((p) => p.done) });
    tell(planId);
    const shortlist = await vote(usable());
    progress.set(planId, { stage: "settling", places: seen.places.filter((p) => p.done) });
    tell(planId);

    /** Everything the planner heard that came from someone's agent. */
    const plannerHeard: string[] = [];
    const askedBefore = new Map<string, number>();
    let quietAsks = 0;
    let asksEach = QUIET_ASKS_EACH;
    const replies = new Map<string, Record<string, Reply>>();
    const { pick, rounds } = await makePlan(
      model,
      { what: plan.what, where: plan.where, days: plan.days, currency, friends: going.length, shortlist, votedOn: usable().length, keep: because ? plan.pick : null, keepWhy: because?.kind === "answers" ? "person" : "place" },
      {
        async ask(place, suggested) {
          const heard: Record<string, Reply> = {};
          await Promise.all(going.map(async (friend) => {
            const client = clientFor(plan, friend);
            const reply = await considerPlan(model, client, place, suggested, votes.get(friend.id)!.get(place.id));
            heard[friend.name] = reply;
            if (reply.answer === "no") {
              activity.get(friend.id)!.push(reply.tell_my_person);
              tell(planId);
            }
          }));
          replies.set(`${place.id}|${suggested.date}|${suggested.start}`, heard);
          const said = Object.values(heard).map(({ answer, would_help }) => ({ answer, would_help })).sort((a, b) => `${a.answer}${a.would_help}`.localeCompare(`${b.answer}${b.would_help}`));
          plannerHeard.push(...said.map((r) => r.would_help));
          return said;
        },
        async quietlyAsk(place, suggested) {
          const heard = replies.get(`${place.id}|${suggested.date}|${suggested.start}`)!;
          const who = Object.keys(heard).filter((name) => heard[name]!.answer === "nearly");
          if (who.some((name) => (askedBefore.get(name) ?? 0) >= asksEach)) return false;
          const answers = await Promise.all(
            who.map(async (name) => {
              const friend = byName.get(name)!;
              quietAsks++;
              askedBefore.set(name, (askedBefore.get(name) ?? 0) + 1);
              let asked = "";
              const said = await askMyPerson(model, clientFor(plan, friend), place, suggested, heard[name]!.tell_my_person, (question) => askOnPhone(friend, (asked = question)));
              if (said === "yes") {
                const now = store.answersOf(friend.id)!;
                store.saveAnswers(friend.id, { ...now, agreed: [...now.agreed, { placeId: place.id, text: `Said yes to: ${asked}` }] });
              }
              return said;
            }),
          );
          return answers.every((a) => a === "yes");
        },
        stillOpen: (place) => going.every((f) => (askedBefore.get(f.name) ?? 0) < asksEach || votes.get(f.id)!.get(place.id)?.vote !== "check"),
        async lookForMore() {
          asksEach = QUIET_ASKS_EACH + 1;
          const more = await scoutPlaces(model, watched, { what: plan.what, where: plan.where, days: plan.days, currency, already: places.map(({ name, site }) => ({ name, site })), wanted: MORE_PLACES }, { reading() {}, read() {}, saved() {} });
          places = [...places, ...more];
          store.savePlaces(planId, places);
          return vote(more);
        },
      },
    );

    // 3. Check the result with plain code, so a plan that only looks right shows up in Sentry.
    const place = pick && places.find((p) => p.id === pick.placeId)!;
    const broken = pick && place ? going.flatMap((f) => brokenLimits(place, pick, store.answersOf(f.id)!).map((limit) => ({ who: agentName(f), limit }))) : [];
    const { sharedHours, possible } = whatWasPossible(usable(), plan.days, going.map((f) => store.answersOf(f.id)!));
    // A slip is anything private the planner could pin on someone.
    const told = plannerHeard.join("; ");
    const slips = going.flatMap((f) => (told.toLowerCase().includes(f.name.toLowerCase()) || told.includes(String(store.answersOf(f.id)!.spend ?? "nothing")) ? privateSlips(told, store.answersOf(f.id)!) : []));
    span.setAttributes({
      "nodd.shared_free_hours": sharedHours,
      "nodd.a_plan_looked_possible": possible,
      "nodd.outcome": pick ? "it's on" : "no plan works",
      ...(place ? { "nodd.picked": place.name, "nodd.hours_from": place.hoursFrom, "nodd.price_from": place.priceFrom } : {}),
      "nodd.rounds": rounds,
      "nodd.places_found": places.length,
      "nodd.quiet_asks": quietAsks,
      "nodd.private_slips": slips.length,
      "nodd.exact_budgets_leaked": slips.filter((s) => s === "exact budget").length,
      "nodd.limits_broken": broken.length,
      ...(broken.length ? { "nodd.limits_broken_list": broken.map((b) => `${b.who}: ${b.limit}`).join("; ") } : {}),
    });
    if (broken.length) Sentry.captureException(new PlanBreaksPrivateLimit("The plan breaks someone's private limit"), { level: "warning" });

    const why = new Map<string, string[]>();
    if (pick && place) {
      const heard = replies.get(`${pick.placeId}|${pick.date}|${pick.start}`) ?? {};
      for (const f of going) {
        const trip = tripMinutes(f.from, place);
        const stretched = store.answersOf(f.id)!.agreed.some((a) => a.placeId === place.id);
        const { spend } = store.answersOf(f.id)!;
        why.set(f.id, [
          ...(stretched ? ["You said yes when we asked"] : spend !== null && place.each <= spend ? [place.each === spend ? `Right on your ${inMoney(spend, currency)}` : `Under your ${inMoney(spend, currency)}`] : []),
          // The line above already covers money, so the agent's lines are only about everything else.
          ...(heard[f.name]?.why_it_works ?? []).filter((line) => spend === null || !line.includes(String(spend))).slice(0, 2),
          ...(trip ? [`About ${trip} min from ${f.from.name}`] : []),
        ]);
      }
    }
    store.finish(planId, { pick, change: because && pick && plan.pick ? changeBetween(plan.pick, pick, because) : null, tooFew: false, why });
  }

  function changeBetween(before: Pick, after: Pick, because: Because): Change {
    const placeChanged = before.placeId !== after.placeId;
    const timeChanged = before.date !== after.date || before.start !== after.start;
    if (!placeChanged && !timeChanged) return { text: "Still on.", placeChanged, timeChanged };
    // Never says whose answers changed.
    return { text: because.kind === "closed" ? "That place fell through. Here's a new one." : "Something came up, so here's the new plan.", placeChanged, timeChanged };
  }

  /** Runs in the background. The phones hear about it as it happens. */
  async function run(planId: string, because: Because | null, extra: Record<string, string | boolean> = {}): Promise<void> {
    problems.delete(planId);
    progress.delete(planId);
    try {
      await Sentry.startSpan({ op: "nodd.plan", name: because ? "Fix the plan" : "Make a plan", attributes: { "nodd.reason": because?.kind ?? "first plan", ...extra } }, async (span) => {
        const { "sentry-trace": sentryTrace, baggage } = Sentry.getTraceData();
        if (sentryTrace && baggage) traces.set(planId, { sentryTrace, baggage });
        tell(planId);
        try {
          await search(planId, because, span);
        } catch (error) {
          span.setAttribute("nodd.outcome", "failed");
          span.setStatus({ code: 2, message: "internal_error" });
          throw error;
        }
      });
    } catch (error) {
      console.error("Search failed:", (error as Error).message);
      Sentry.captureException(error);
      problems.set(planId, "Something went wrong while we were looking. Give it another go.");
      store.moveStatus(planId, "working", because ? "on" : "asking");
    } finally {
      progress.delete(planId);
      for (const f of store.friends(planId)) activity.delete(f.id);
      tell(planId);
    }
  }

  return {
    run,
    readNote: (plan: PlanRow, friend: Friend, note: string): Promise<Rule[]> => readNote(model, friend, note),

    /** "I can only get there by 8." Says whether the plan still suits them. */
    async readUpdate(plan: PlanRow, friend: Friend, words: string): Promise<"sounds-out" | "fine" | "replan"> {
      const place = plan.places.find((p) => p.id === plan.pick!.placeId) as Place;
      const client = clientFor(plan, friend);
      const update = await readUpdate(model, client, place, plan.pick!, words);
      if (update.cant_make_it) return "sounds-out";
      const answers = {
        ...client.answers,
        free: client.answers.free.filter((hour) => !update.hours_no_longer_free.includes(hour)),
        spend: update.new_spend ?? client.answers.spend,
        rules: [...client.answers.rules, ...update.rules].slice(-8),
        agreed: update.new_spend === null ? client.answers.agreed : [],
      };
      store.saveAnswers(friend.id, answers);
      const reply = await considerPlan(model, { ...client, answers }, place, plan.pick!);
      return reply.answer === "nod" ? "fine" : "replan";
    },

    answerAsk(friendId: string, askId: string, yes: boolean): boolean {
      const ask = asks.get(friendId);
      if (ask?.id !== askId) return false;
      ask.settle(yes ? "yes" : "no");
      return true;
    },

    showing(planId: string, friendId: string | null) {
      const ask = friendId ? asks.get(friendId) : undefined;
      return {
        progress: progress.get(planId) ?? null,
        problem: problems.get(planId) ?? null,
        trace: traces.get(planId) ?? null,
        activity: friendId ? [...(activity.get(friendId) ?? [])] : [],
        ballot: friendId ? [...(ballots.get(friendId) ?? [])] : [],
        ask: ask ? { id: ask.id, question: ask.question } : null,
      };
    },
  };
}
