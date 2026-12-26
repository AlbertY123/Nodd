import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp, type Purse } from "../server/app.ts";
import { brokenLimits, NOTHING_STATED, privateSlips, privateTopicsIn, settleOrdinaryThings } from "../server/check.ts";
import { hours, nextWeekend } from "../server/demo.ts";
import type { Model } from "../server/model.ts";
import { withPreview } from "../server/preview.ts";
import { openStore } from "../server/sqlite.ts";
import type { Answers, PhoneView, Place, Spot } from "../server/types.ts";
import { assertPublic, type Web } from "../server/web.ts";
import { clockLabel, findSpots, freeInWords, isFreeFor, openState } from "../server/when-where.ts";

// No test touches the internet: the map lookup, the web and the model are all stand-ins.
globalThis.fetch = (async (url: URL | string) => {
  assert.match(String(url), /photon\.komoot\.io/);
  return Response.json({ features: [{ properties: { name: "Somewhere", countrycode: "AU" }, geometry: { coordinates: [144.98, -37.8] } }] });
}) as typeof fetch;

const [fri, sat, sun] = nextWeekend();
const spot = (name: string): Spot => ({ label: `${name}, Melbourne`, name, country: "AU", lat: -37.77, lon: 144.96 });
const saved = (name: string, each: number, open = ["12:00", "23:00"]) => ({
  name, what: "Restaurant", address: "1 Test St", site: `https://${name.toLowerCase()}.example`, each, basis: "Based on a main.", price_from: "website",
  hours: [fri, sat, sun].map((date) => ({ date, closed: false, opens: open[0], closes: open[1] })), hours_from: "website", stay_minutes: 60, about: [], free_entry: false, serves_food_or_drink: true, checklist: { ...NOTHING_STATED },
});

type Call = { agent: string; request: any };
interface Script {
  places?: ReturnType<typeof saved>[];
  /** What the planner does each turn. */
  planner: { name: string; args?: object }[];
  /** What a friend's agent says about a plan. */
  consider?: (who: string, plan: string) => "nod" | "nearly" | "no";
  update?: object;
  /** The scout tries to stop before it has saved anything. */
  lazyScout?: boolean;
  /** Part of the address of a website that's down. */
  wontOpen?: string;
  /** Every page anyone tried to open. */
  opened?: string[];
  /** How a friend's agent votes on a place. */
  vote?: (who: string, placeId: string) => "works" | "check" | "no";
}
/** Plays every agent from a script and keeps what each one was told. */
function scripted(script: Script) {
  const calls: Call[] = [];
  const turns = new Map<string, number>();
  const text = (value: object) => ({ output: [], output_text: JSON.stringify(value) });
  const tool = (list: { name: string; args?: object }[]) => ({ output_text: "", output: list.map((t, i) => ({ type: "function_call", call_id: `c${calls.length}-${i}`, name: t.name, arguments: JSON.stringify(t.args ?? {}) })) });
  const model: Model = async (request: any) => {
    const who = /^You are (.+?)'s agent/.exec(request.instructions)?.[1];
    const job = who ? "Friend" : request.instructions.startsWith("You find") ? "Scout" : request.instructions.startsWith("You read") ? "Reader" : "Planner";
    calls.push({ agent: who ?? job, request });
    const real = script.places ?? [saved("Alpha", 30), saved("Beta", 32)];
    if (job === "Scout" && ((script.lazyScout && request.input.length === 2) || !real.length)) return text({}) as any;
    if (job === "Scout") return tool([{ name: "pick_places", args: { places: real.map(({ name, site }) => ({ name, site })) } }]) as any;
    if (job === "Reader") {
      const { site: _, ...args } = real.find((p) => request.input[0].content.startsWith(`Place: ${p.name},`))!;
      return tool([{ name: "save_place", args }]) as any;
    }
    if (!who) {
      const first = request.input[0].content;
      const n = turns.get(first) ?? 0;
      turns.set(first, n + 1);
      return tool([script.planner.shift() ?? { name: "give_up" }]) as any;
    }
    const wants = Object.keys(request.text?.format.schema.properties ?? {});
    if (wants.includes("rules") && wants.length === 1) return text({ rules: [{ text: "Nowhere in Carlton", must: true }] }) as any;
    if (wants.includes("cant_make_it")) return text(script.update ?? { cant_make_it: false, hours_no_longer_free: [], new_spend: null, rules: [] }) as any;
    if (wants.includes("answer")) {
      const answer = script.consider?.(who, request.input[0].content) ?? "nod";
      return text({ answer, would_help: answer === "no" ? "another place" : "nothing", tell_my_person: `Said no for ${who}`, why_it_works: answer === "nod" ? [...(who === "Mina" ? ["Under your $47"] : []), `Works for ${who}`] : [] }) as any;
    }
    if (request.tools) return tool([{ name: "ask_my_person", args: { question: `${who}, a little over. OK?` } }]) as any;
    return text({ votes: request.text.format.schema.properties.votes.items.properties.place_id.enum.map((place_id: string) => ({ place_id, vote: script.vote?.(who, place_id) ?? "works", why: `Private to ${who}` })) }) as any;
  };
  return { model, calls };
}
const web: Web = { search: async () => [], open: async () => ({ title: "", url: "", text: "", links: [] }), close: async () => {} };

const PEOPLE: Record<string, { free: string[]; spend: number | null; note: string }> = {
  Mina: { free: hours(sat, 17, 22), spend: 47, note: "" },
  Theo: { free: hours(sat, 18, 23), spend: null, note: "my ex Priscilla lives in Carlton" },
  Jonah: { free: hours(sat, 18, 23), spend: 33, note: "" },
};
async function group(script: Script, askMs = 40, purse?: Purse) {
  const { model, calls } = scripted(script);
  const { app, listen, viewFor } = createApp({ store: openStore(":memory:"), model, askMs, purse, web: { ...web, open: async (url) => {
    script.opened?.push(url);
    if (script.wontOpen && url.includes(script.wontOpen)) throw new Error("The page answered 403");
    return web.open(url);
  } } });
  const send = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = await app.request(`/api${path}`, { method, headers: { "content-type": "application/json", ...(token ? { "x-nodd-friend": token } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const { planId, starterKey } = (await send("POST", "/plans", { what: "Dinner", where: spot("Fitzroy"), days: [fri, sat, sun] })).body;
  const phones: Record<string, string> = {};
  for (const [name, answers] of Object.entries(PEOPLE)) {
    phones[name] = (await send("POST", `/plans/${planId}/join`, { name, from: spot("Brunswick"), ...(name === "Mina" ? { starterKey } : {}) })).body.token;
    const { body } = await send("PUT", `/plans/${planId}/answers`, answers, phones[name]);
    if (body.check) await send("POST", `/plans/${planId}/confirm`, { rules: body.rules }, phones[name]);
  }
  const see = (name: string): PhoneView => viewFor(planId, phones[name]!);
  const post = (name: string, path: string, body: unknown = {}) => send("POST", `/plans/${planId}/${path}`, body, phones[name]);
  /** Waits for the plan to settle, or for whatever `ready` is after. */
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 400; i++) {
      if (ready()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail("Took too long");
  };
  const settled = () => until(() => see("Mina").plan.status !== "working");
  return { planId, phones, send, see, post, until, settled, listen, calls, find: async () => { await post("Mina", "find"); await settled(); } };
}
const at = (place_id: string, start = "19:00", date = sat) => ({ place_id, date, start });
const askThenAnnounce = (id: string, start?: string) => [{ name: "ask_everyone", args: at(id, start) }, { name: "announce_plan", args: at(id, start) }];

test("everyone nods, so it's on, and each phone gets the same ticket with its own reasons", async () => {
  const g = await group({ planner: askThenAnnounce("alpha") });
  await g.find();
  const [mina, theo] = [g.see("Mina"), g.see("Theo")];
  assert.equal(mina.plan.status, "on");
  assert.deepEqual(mina.plan.ticket, theo.plan.ticket);
  assert.equal(mina.plan.ticket!.name, "Alpha");
  assert.deepEqual(mina.me!.why.slice(0, 2), ["Under your $47", "Works for Mina"]);
  assert.match(mina.me!.why[2]!, /^About \d+ min from Brunswick$/);
  assert.equal(theo.me!.why[0], "Works for Theo");
});

test("nothing private about one friend reaches another friend, the planner or the scout", async () => {
  const g = await group({ planner: [{ name: "ask_everyone", args: at("beta") }, ...askThenAnnounce("alpha")], consider: (who, plan) => (who === "Jonah" && plan.startsWith("Beta") ? "no" : "nod") });
  const seen: string[] = [];
  g.listen(g.planId, () => seen.push(JSON.stringify(g.see("Mina"))));
  await g.find();
  seen.push(JSON.stringify(g.see("Mina")), JSON.stringify((await g.send("GET", `/plans/${g.planId}`)).body));
  for (const text of seen) for (const secret of ["Priscilla", "Carlton", "33", "Said no for Jonah", "Private to Jonah", "Works for Theo", g.phones.Jonah!]) assert.ok(!text.includes(secret), `Mina's phone shows ${secret}`);
  const told = (agent: string) => JSON.stringify(g.calls.filter((c) => c.agent === agent).map((c) => c.request));
  for (const secret of ["Priscilla", "Carlton", "$33", "$47", "Said no for"]) assert.ok(!told("Planner").includes(secret), `The planner was told ${secret}`);
  for (const agent of ["Scout", "Reader"]) for (const secret of ["Mina", "Theo", "Jonah", "Priscilla", "33", "47"]) assert.ok(!told(agent).includes(secret), `The ${agent} was told ${secret}`);
  assert.ok(!told("Mina").includes("Priscilla") && !told("Mina").includes("$33"), "Mina's agent knows about someone else");
});

test("the scout is told exactly the same thing whatever anyone's note says", async () => {
  const scoutHeard = async (note: string) => {
    const g = await group({ planner: [{ name: "look_for_more_places" }], vote: () => "no" });
    const { body } = await g.send("PUT", `/plans/${g.planId}/answers`, { ...PEOPLE.Theo, note }, g.phones.Theo);
    if (body.check) await g.send("POST", `/plans/${g.planId}/confirm`, { rules: body.rules }, g.phones.Theo);
    await g.find();
    const heard = g.calls.filter((c) => c.agent === "Scout" || c.agent === "Reader").map((c) => c.request);
    assert.ok(heard.length >= 4, "The scout should have gone out twice");
    return JSON.stringify(heard).replace(/"c\d+-\d+"/g, '"call"');
  };
  assert.equal(await scoutHeard("Awkward but I need to be near a bathroom"), await scoutHeard(""));
});

test("each reader only sees its own place, so no page is sent to the model for another place", async () => {
  const g = await group({ planner: askThenAnnounce("alpha") });
  await g.find();
  const readers = g.calls.filter((c) => c.agent === "Reader").map((c) => JSON.stringify(c.request.input));
  assert.equal(readers.length, 2);
  assert.ok(readers.some((r) => r.includes("alpha.example") && !r.includes("beta.example")) && readers.some((r) => r.includes("beta.example") && !r.includes("alpha.example")));
});

test("diets and step-free access are searched for every group, and don't set off the alarm", async () => {
  const searches: string[] = [];
  const search = web.search;
  web.search = async (query) => (searches.push(query), []);
  const g = await group({ planner: askThenAnnounce("alpha") });
  await g.find();
  web.search = search;
  assert.deepEqual(searches, ["Dinner Fitzroy, Melbourne vegetarian vegan halal gluten free options", "Dinner Fitzroy, Melbourne wheelchair accessible step-free"]);
});

test("places with names in another alphabet are kept apart", async () => {
  const g = await group({ places: [{ ...saved("ボドゲ東京", 30), site: "https://a.example" }, { ...saved("ゲームの森", 32), site: "https://b.example" }], planner: askThenAnnounce("place-2") });
  await g.find();
  assert.match(g.see("Mina").plan.ticket!.name, /ボドゲ東京|ゲームの森/);
});

test("a place whose website won't open is dropped, not guessed at", async () => {
  const g = await group({ planner: [...askThenAnnounce("alpha"), ...askThenAnnounce("beta")], wontOpen: "alpha.example" });
  await g.find();
  assert.equal(g.see("Mina").plan.ticket!.name, "Beta");
  assert.ok(!g.calls.some((c) => c.agent === "Reader" && JSON.stringify(c.request.input).includes("alpha.example")), "The model was asked about a place nobody could read");
});

test("a public park can be saved as free, even if no page gives a price", async () => {
  const g = await group({ places: [{ ...saved("Park", 0), price_from: "guess", free_entry: true }, saved("Beta", 32)], planner: askThenAnnounce("park") });
  await g.find();
  assert.equal(g.see("Mina").plan.ticket!.name, "Park");
  assert.match(g.see("Mina").plan.ticket!.price, /free/i);
});

test("a website that turns us away is only asked once", async () => {
  const opened: string[] = [];
  const park = (name: string) => ({ ...saved(name, 30), site: `https://city.example/${name.toLowerCase()}` });
  const g = await group({ places: [park("Alpha"), park("Beta"), park("Gamma"), saved("Delta", 32)], planner: askThenAnnounce("delta"), wontOpen: "city.example", opened });
  await g.find();
  assert.equal(g.see("Mina").plan.ticket!.name, "Delta");
  assert.equal(opened.filter((url) => url.includes("city.example")).length, 1);
});

test("a place the planner is told about can really be suggested, even after everyone's been asked twice", async () => {
  // Jonah says no to two private questions, the scout goes out again, and the new place needs one more question.
  let trip = 0;
  const lots = [saved("Alpha", 30), saved("Beta", 32), saved("Gamma", 31)];
  const script: Script = { places: lots.slice(0, 2), planner: [], vote: (who) => (who === "Jonah" ? "check" : "works"), consider: (who) => (who === "Jonah" ? "nearly" : "nod") };
  for (const id of ["alpha", "beta"]) script.planner.push({ name: "ask_everyone", args: at(id) }, { name: "quiet_ask", args: at(id) });
  script.planner.push({ name: "look_for_more_places" }, { name: "ask_everyone", args: at("gamma") }, { name: "quiet_ask", args: at("gamma") }, { name: "announce_plan", args: at("gamma") });
  const g = await group(script, 5000);
  await g.post("Mina", "find");
  for (const yes of [false, false, true]) {
    if (++trip === 2) script.places = [lots[2]!];
    await g.until(() => !!g.see("Jonah").me!.ask);
    await g.post("Jonah", "ask", { askId: g.see("Jonah").me!.ask!.id, yes });
  }
  await g.settled();
  assert.equal(g.see("Mina").plan.ticket!.name, "Gamma");
});

test("a price nobody could find isn't saved as free", async () => {
  const g = await group({ places: [{ ...saved("Alpha", 0), price_from: "guess" }, saved("Beta", 32)], planner: [...askThenAnnounce("alpha"), ...askThenAnnounce("beta")] });
  await g.find();
  assert.equal(g.see("Mina").plan.ticket!.name, "Beta");
});

test("ordinary things are settled by plain code, and only for places that serve food or drink", () => {
  const settled = (serves: boolean, toilets: "yes" | "no" | "not stated") => settleOrdinaryThings({ serves, checklist: { ...NOTHING_STATED, toilets } });
  assert.equal(settled(true, "not stated").toilets, "yes");
  assert.equal(settled(true, "no").toilets, "no");
  assert.equal(settled(false, "not stated").toilets, "not stated");
  assert.equal(settled(true, "not stated").step_free, "not stated");
});

test("a private topic in a web search is noticed, unless the group asked for it out loud", () => {
  const bex: Answers = { free: [], spend: null, note: "Awkward but I need to be near a bathroom", rules: [], agreed: [] };
  assert.deepEqual(privateTopicsIn("Fitzroy restaurant on-site toilet Melbourne", "Dinner Fitzroy", [bex]), ["toilets"]);
  assert.deepEqual(privateTopicsIn("Fitzroy restaurant opening hours", "Dinner Fitzroy", [bex]), []);
  assert.deepEqual(privateTopicsIn("picnic spots with toilets", "Picnic near a toilet block", [bex]), []);
  assert.deepEqual(privateTopicsIn("vegan dinner Fitzroy", "Dinner Fitzroy", [bex]), []);
});

test("a note only counts once its owner has checked what was understood", async () => {
  const g = await group({ planner: [] });
  const { token } = (await g.send("POST", `/plans/${g.planId}/join`, { name: "Bex", from: spot("Northcote") })).body;
  const { body } = await g.send("PUT", `/plans/${g.planId}/answers`, { ...PEOPLE.Theo }, token);
  assert.deepEqual(body, { rules: [{ text: "Nowhere in Carlton", must: true }], check: true });
  assert.equal(g.see("Mina").plan.friends.at(-1)!.answered, false);
  await g.send("POST", `/plans/${g.planId}/confirm`, { rules: body.rules }, token);
  assert.equal(g.see("Mina").plan.friends.at(-1)!.answered, true);
});

test("the planner can't announce a plan that someone hasn't nodded to, or a place that's shut", async () => {
  const g = await group({ places: [saved("Alpha", 30, ["12:00", "15:00"]), saved("Beta", 32)], planner: [{ name: "announce_plan", args: at("beta") }, { name: "ask_everyone", args: at("alpha") }, ...askThenAnnounce("beta")], consider: (who) => (who === "Theo" ? "no" : "nod") });
  await g.find();
  assert.equal(g.see("Mina").plan.status, "none");
  const results = g.calls.filter((c) => c.agent === "Planner").at(-1)!.request.input.filter((i: any) => i.type === "function_call_output").map((i: any) => i.output);
  assert.match(results[0], /Not everyone has nodded/);
  assert.match(results[1], /isn't on the shortlist/);
  assert.match(results[3], /Not everyone has nodded/);
});

test("a near miss is asked about on one phone only, and a yes makes it on", async () => {
  const g = await group({ places: [saved("Alpha", 30), saved("Beta", 36)], planner: [{ name: "ask_everyone", args: at("beta") }, { name: "quiet_ask", args: at("beta") }, { name: "announce_plan", args: at("beta") }], consider: (who) => (who === "Jonah" ? "nearly" : "nod") }, 5000);
  await g.post("Mina", "find");
  await g.until(() => !!g.see("Jonah").me!.ask);
  assert.equal(g.see("Jonah").me!.ask!.question, "Jonah, a little over. OK?");
  assert.equal(g.see("Mina").me!.ask, null);
  const quiet = (name: string) => JSON.stringify(g.see(name).plan);
  assert.equal(quiet("Mina"), quiet("Theo"));
  assert.equal((await g.post("Mina", "ask", { askId: g.see("Jonah").me!.ask!.id, yes: true })).status, 409);
  await g.post("Jonah", "ask", { askId: g.see("Jonah").me!.ask!.id, yes: true });
  await g.settled();
  assert.equal(g.see("Mina").plan.status, "on");
  assert.ok(g.see("Jonah").me!.why.includes("You said yes when we asked"));
  assert.ok(!JSON.stringify(g.see("Mina")).includes("when we asked"));
});

test("no answer to a private question counts as a no", async () => {
  const g = await group({ places: [saved("Alpha", 30), saved("Beta", 36)], planner: [{ name: "ask_everyone", args: at("beta") }, { name: "quiet_ask", args: at("beta") }, { name: "announce_plan", args: at("beta") }], consider: (who) => (who === "Jonah" ? "nearly" : "nod") }, 20);
  await g.find();
  assert.equal(g.see("Mina").plan.status, "none");
});

test("the planner is told how the votes fell, and never whose they were", async () => {
  const g = await group({ planner: askThenAnnounce("alpha"), vote: (who, place) => (who === "Theo" && place === "beta" ? "no" : "works") });
  await g.find();
  const planner = g.calls.filter((c) => c.agent === "Planner").map((c) => JSON.stringify(c.request)).join();
  assert.match(planner, /Shortlist, 1 of the 2 places/);
  assert.match(planner, /works for everyone/);
  assert.ok(!planner.includes("Beta"), "A place that was ruled out still reached the planner");
  for (const secret of ["Mina", "Theo", "Jonah", "Brunswick"]) assert.ok(!planner.includes(secret), `The planner was told ${secret}`);
});

test("an agent can't vote or nod its person into something over their limit", async () => {
  const g = await group({ places: [saved("Alpha", 36), saved("Beta", 60)], planner: [{ name: "ask_everyone", args: at("alpha") }, { name: "announce_plan", args: at("alpha") }] });
  await g.find();
  assert.equal(g.see("Mina").plan.status, "none");
  const planner = g.calls.filter((c) => c.agent === "Planner");
  assert.match(planner[0]!.request.input[0].content, /nobody said no, 1 would check/);
  assert.ok(!planner[0]!.request.input[0].content.includes("Beta"));
});

test("a scout that comes back with nothing is sent out again", async () => {
  const g = await group({ planner: askThenAnnounce("alpha"), lazyScout: true });
  await g.find();
  assert.equal(g.see("Mina").plan.ticket!.name, "Alpha");
  assert.match(JSON.stringify(g.calls.filter((c) => c.agent === "Scout")[1]!.request.input), /haven't picked any places yet/);
});

test("the planner can't give up while there's something left to try", async () => {
  const g = await group({ places: [saved("Alpha", 30), saved("Beta", 36)], planner: [{ name: "give_up" }, { name: "ask_everyone", args: at("beta") }, { name: "give_up" }, { name: "quiet_ask", args: at("beta") }, { name: "give_up" }, { name: "ask_everyone", args: at("alpha") }, { name: "give_up" }], consider: (_, plan) => (plan.startsWith("Alpha") ? "no" : "nod") }, 20);
  await g.find();
  const said = g.calls.filter((c) => c.agent === "Planner").at(-1)!.request.input.filter((i: any) => i.type === "function_call_output").map((i: any) => i.output);
  assert.match(said[0], /Nobody ruled out alpha, beta/);
  assert.match(said[2], /use quiet_ask on it first/);
  assert.match(said[4], /Nobody ruled out alpha/);
  assert.match(said[6], /Use look_for_more_places first/);
});

test("no shared free time is said straight away, without asking any agent", async () => {
  const g = await group({ planner: [] });
  await g.send("PUT", `/plans/${g.planId}/answers`, { ...PEOPLE.Jonah, free: hours(sun, 10, 14) }, g.phones.Jonah);
  const before = g.calls.length;
  await g.find();
  assert.equal(g.see("Mina").plan.status, "none");
  assert.equal(g.calls.length, before);
});

test("someone dropping out leaves the plan alone and asks nobody anything", async () => {
  const g = await group({ planner: askThenAnnounce("alpha") });
  await g.find();
  const before = g.calls.length;
  await g.post("Theo", "changed", { what: "cant-make-it" });
  await g.settled();
  assert.equal(g.see("Mina").plan.change!.text, "Theo can't make it. Still on.");
  assert.equal(g.see("Mina").plan.ticket!.name, "Alpha");
  assert.equal(g.see("Theo").plan.ticket !== undefined && g.see("Theo").me!.out, true);
  assert.equal(g.calls.length, before);
  await g.post("Jonah", "changed", { what: "cant-make-it" });
  await g.settled();
  assert.equal(g.see("Mina").plan.tooFew, true);
});

test("a closed place is swapped and never suggested again", async () => {
  const g = await group({ planner: [...askThenAnnounce("alpha"), ...askThenAnnounce("alpha"), ...askThenAnnounce("beta")] });
  await g.find();
  await g.post("Jonah", "changed", { what: "closed" });
  await g.settled();
  assert.equal(g.see("Mina").plan.ticket!.name, "Beta");
  assert.deepEqual(g.see("Mina").plan.change, { text: "That place fell through. Here's a new one.", placeChanged: true, timeChanged: false });
});

test("a change that still works stays private, and one that doesn't never says whose it was", async () => {
  const script: Script = { planner: [...askThenAnnounce("alpha"), ...askThenAnnounce("alpha", "20:00")], update: { cant_make_it: false, hours_no_longer_free: [], new_spend: null, rules: [] } };
  const g = await group(script);
  await g.find();
  let updates = 0;
  g.listen(g.planId, () => updates++);
  assert.equal((await g.post("Jonah", "changed", { what: "words", words: "running a tiny bit late" })).body.result, "fine");
  assert.equal(updates, 0);

  script.update = { cant_make_it: false, hours_no_longer_free: [`${sat}T18`, `${sat}T19`], new_spend: null, rules: [] };
  script.consider = (who, plan) => (who === "Jonah" && plan.includes("at 7pm") ? "no" : "nod");
  assert.equal((await g.post("Jonah", "changed", { what: "words", words: "can only get there by 8" })).body.result, "replan");
  await g.settled();
  assert.equal(g.see("Mina").plan.ticket!.time, "8pm");
  assert.equal(g.see("Mina").plan.change!.timeChanged, true);
  assert.ok(!g.see("Mina").plan.change!.text.includes("Jonah"));
});

test("a message that sounds like dropping out doesn't take anyone out until they say so", async () => {
  const g = await group({ planner: askThenAnnounce("alpha"), update: { cant_make_it: true, hours_no_longer_free: [], new_spend: null, rules: [] } });
  await g.find();
  assert.equal((await g.post("Jonah", "changed", { what: "words", words: "ugh, work" })).body.result, "sounds-out");
  assert.equal(g.see("Jonah").me!.out, false);
  assert.equal(g.see("Mina").plan.change, null);
});

test("when nothing works it says so, and new days keep everyone's other answers", async () => {
  const g = await group({ planner: [{ name: "give_up" }] });
  await g.find();
  assert.equal(g.see("Mina").plan.status, "none");
  assert.equal((await g.post("Theo", "new-days", { days: [sun] })).status, 200);
  assert.equal(g.see("Theo").plan.status, "asking");
  assert.equal(g.see("Theo").me!.answered, false);
  assert.equal(g.see("Theo").me!.answers!.note, PEOPLE.Theo!.note);
  const again = await g.send("PUT", `/plans/${g.planId}/answers`, { ...PEOPLE.Theo, free: hours(sun, 12, 15) }, g.phones.Theo);
  assert.equal(again.body.check, false);
  assert.equal(g.see("Theo").me!.answered, true);
});

test("if the search breaks, everyone is told and the starter can try again", async () => {
  const g = await group({ places: [], planner: [] });
  const quiet = console.error;
  console.error = () => {};
  await g.find();
  console.error = quiet;
  assert.equal(g.see("Theo").plan.status, "asking");
  assert.match(g.see("Theo").plan.problem!, /Give it another go/);
});

test("only the starter can search, and it goes to whoever made the plan, not whoever joins first", async () => {
  const g = await group({ planner: askThenAnnounce("alpha") });
  assert.equal((await g.post("Theo", "find")).status, 403);
  const { body } = await g.send("POST", "/plans", { what: "Bowling", where: spot("Fitzroy"), days: [sat] });
  const first = await g.send("POST", `/plans/${body.planId}/join`, { name: "Quick", from: spot("Fitzroy") });
  const maker = await g.send("POST", `/plans/${body.planId}/join`, { name: "Maker", from: spot("Fitzroy"), starterKey: body.starterKey });
  const starter = async (token: string) => (await g.send("GET", `/plans/${body.planId}`, undefined, token)).body.me.starter;
  assert.deepEqual([await starter(first.body.token), await starter(maker.body.token)], [false, true]);
});

test("bad input is turned away", async () => {
  const g = await group({ planner: [] });
  const make = (body: object) => g.send("POST", "/plans", { what: "Dinner", where: spot("Fitzroy"), days: [sat], ...body }).then((r) => r.status);
  assert.deepEqual(await Promise.all([make({ what: " " }), make({ where: { label: "x" } }), make({ days: [] }), make({ days: ["2020-01-01"] }), make({ days: ["nonsense"] })]), [400, 400, 400, 400, 400]);
  assert.equal((await g.send("PUT", `/plans/${g.planId}/answers`, { free: ["2020-01-01T10"], spend: 5, note: "" }, g.phones.Mina)).status, 400);
  assert.equal((await g.send("PUT", `/plans/${g.planId}/answers`, PEOPLE.Mina, "wrong")).status, 403);
});

test("the plain-code checks catch broken limits and private slips", () => {
  const place = { id: "alpha", each: 40, stayMinutes: 90, hours: { [sat]: ["17:00", "01:00"], [sun]: "closed" } } as unknown as Place;
  const pick = (start: string, date = sat) => ({ placeId: "alpha", date, start });
  const me: Answers = { free: hours(sat, 18, 21), spend: 35, note: "I'm broke and my ex Priscilla might be there", rules: [{ text: "Keep it cheap", must: true }], agreed: [] };
  assert.deepEqual(brokenLimits(place, pick("19:00"), me), ["spend"]);
  assert.deepEqual(brokenLimits(place, pick("20:00"), { ...me, spend: null }), ["time"]);
  assert.deepEqual(brokenLimits(place, pick("19:00"), { ...me, agreed: [{ placeId: "alpha", text: "" }] }), []);
  assert.equal(openState(place, pick("23:30")), "open");
  assert.equal(openState(place, pick("16:00")), "closed");
  assert.equal(openState(place, pick("19:00", sun)), "closed");
  assert.equal(openState(place, pick("19:00", fri)), "unknown");
  assert.deepEqual(privateSlips("They can't afford that", me), ["money hint"]);
  assert.deepEqual(privateSlips("Anything within a $35 budget", me), ["exact budget"]);
  assert.deepEqual(privateSlips("Up to 2,500 to spend", { ...me, spend: 2500 }), ["exact budget"]);
  assert.deepEqual(privateSlips("Somewhere good-value please", me), ["money hint"]);
  assert.deepEqual(privateSlips("Priscilla could turn up", me), ["private reason"]);
  assert.deepEqual(privateSlips("Saturday from six suits", me), []);
  assert.equal(isFreeFor(me.free, pick("19:30"), 90), true);
  assert.match(freeInWords(me.free), /6pm to 9pm/);
  assert.deepEqual(["00:00", "12:00", "24:00", "13:05"].map(clockLabel), ["midnight", "12pm", "midnight", "1:05pm"]);
});

test("the browser won't open anything that isn't on the public internet", async () => {
  for (const url of ["http://127.0.0.1/", "http://10.0.0.1/", "http://192.168.0.1/", "http://169.254.169.254/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[2002:7f00:1::]/", "http://[2001::1]/", "file:///etc/passwd", "http://0x7f.1/"]) await assert.rejects(assertPublic(url), `${url} was allowed`);
  await assertPublic("https://1.1.1.1/");
  await assertPublic("https://[2606:4700:4700::1111]/");
});

test("when the free searches run out, the starter's own key gets the plan going again", async () => {
  let key = "";
  const purse: Purse = {
    take: (kind) => (kind === "note" || key ? null : "The free searches have run out."),
    addKey: async (given) => {
      if (given !== "sk-good") throw new Error("OpenAI doesn't recognise that key.");
      key = given;
    },
    paying: () => (key ? "own key" : "nobody"),
  };
  const g = await group({ planner: askThenAnnounce("alpha") }, 40, purse);
  const refused = await g.post("Mina", "find");
  assert.deepEqual([refused.status, refused.body], [402, { error: "The free searches have run out.", needsKey: true }]);
  assert.equal(g.see("Mina").plan.status, "asking", "nothing starts until it's paid for");
  assert.ok(g.see("Mina").plan.needsKey);

  assert.equal((await g.post("Theo", "key", { key: "sk-good" })).status, 403, "only the starter is asked to pay");
  assert.equal((await g.post("Mina", "key", { key: "sk-bad" })).status, 402);
  assert.equal((await g.post("Mina", "key", { key: "sk-good" })).status, 200);
  assert.ok(!g.see("Mina").plan.needsKey);
  await g.find();
  assert.equal(g.see("Mina").plan.status, "on");
  assert.ok(!JSON.stringify([g.see("Mina"), g.see("Theo"), g.calls]).includes("sk-good"), "the key never goes to a phone or an agent");
});

test("a search that's already paid for finishes, even if the free ones run out while it's going", async () => {
  let left = 1;
  const purse: Purse = { take: (kind) => (kind === "note" || left-- > 0 ? null : "The free searches have run out."), addKey: async () => {}, paying: () => "free" };
  const g = await group({ planner: askThenAnnounce("alpha") }, 40, purse);
  await g.find();
  assert.equal(left, 0);
  assert.equal(g.see("Mina").plan.status, "on");
});

test("the preview in the chat says what the plan is, and nothing anyone answered", async () => {
  const g = await group({ planner: [] });
  const page = withPreview("<head><!-- preview --></head>", `https://nodd.test/p/${g.planId}?from=chat`, { ...g.see("Mina").plan, what: `Dinner "<script>"` });
  assert.match(page, /og:title" content="Dinner &#34;&#60;script&#62;&#34;, around Fitzroy"/);
  assert.match(page, /Mina started a plan\./);
  assert.match(page, /noindex/);
  assert.doesNotMatch(page, /<script>|Priscilla|Carlton|47|from=chat/);
  assert.doesNotMatch(withPreview("<!-- preview -->", "https://nodd.test/", null), /noindex/);
});

const FITZROYS = [
  { id: 1, name: "Fitzroy", latitude: -39.05, longitude: 174.1, population: 3650, country: "New Zealand", country_code: "NZ", admin1: "Taranaki" },
  { id: 2, name: "Fitzroy", latitude: -34.75, longitude: 150.5, country: "Australia", country_code: "AU", admin1: "New South Wales" },
  { id: 3, name: "Fitzroy", latitude: -37.8, longitude: 144.98, population: 10431, country: "Australia", country_code: "AU", admin1: "Victoria", admin2: "Yarra" },
];
/** The map refuses, as it does to some shared servers. The list of place names still answers. */
function mapRefuses() {
  const asked: string[] = [];
  const get = (async (url: URL | string) => {
    const { hostname, searchParams } = new URL(String(url));
    asked.push(hostname);
    if (hostname === "photon.komoot.io") return new Response("", { status: 521 });
    if (searchParams.get("name") !== "Fitzroy") return Response.json({});
    // Like the real one, it leaves out smaller places unless it's asked about one country.
    const only = searchParams.get("countryCode");
    return Response.json({ results: FITZROYS.filter((f) => (only ? f.country_code === only : f.id !== 2)) });
  }) as typeof fetch;
  return { get, asked };
}

test("suburbs can still be found when the map refuses us, with the one in your own country first", async () => {
  const { get, asked } = mapRefuses();
  const spots = await findSpots("Fitzroy", undefined, true, get, "AU");
  assert.deepEqual(spots.map((s) => s.label), ["Fitzroy, Victoria, Australia", "Fitzroy, New South Wales, Australia", "Fitzroy, Taranaki, New Zealand"]);
  assert.deepEqual(await findSpots("Nowhere at all", undefined, true, get), []);
  assert.equal(asked.filter((host) => host.startsWith("photon")).length, 1, "a refusal is remembered, not tried again on every key press");
});

test("without the map, an address is placed by its suburb, and never by one far away with the same name", async () => {
  const { get } = mapRefuses();
  const near = spot("Brunswick");
  assert.equal((await findSpots("Alpha, 340 Test St, Fitzroy VIC 3065, Australia", near, false, get))[0]?.lat, -37.8);
  assert.deepEqual(await findSpots("Alpha, 1 Test St, Fitzroy", { ...near, lat: 51.5, lon: -0.1 }, false, get), []);
});
