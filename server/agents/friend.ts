/** One friend's own agent. It's the only one that ever sees that friend's private answers. */
import { list, object, runAgent, str, type Model } from "../model.ts";
import type { Answers, Currency, Friend, Pick, Place, Rule } from "../types.ts";
import { brokenLimits } from "../check.ts";
import { clockLabel, dayLabel, dayName, freeInWords, inMoney, isFreeFor, tripMinutes } from "../when-where.ts";
import { RECORD_WORDS } from "../settings.ts";

export interface Client { friend: Friend; answers: Answers; currency: Currency }
/** The only things an agent can ask the scout to look for. A fixed list leaves nowhere to write a name, a number or a reason. */
export const WISHES = ["lower cost", "quiet and uncrowded", "step-free access", "toilets on site", "vegetarian food", "vegan food", "halal food", "kosher food", "gluten-free food", "allergy-friendly food", "good without alcohol", "away from train stations", "easy to get to", "casual", "has character", "something special", "indoors", "outdoors"] as const;
export type Wish = (typeof WISHES)[number];
const HELPS = ["an earlier start", "a later start", "another place", "nothing"] as const;
export type Helps = (typeof HELPS)[number];
export interface Vote { vote: "works" | "check" | "no"; /** Goes only to this friend's phone. */ why: string }
export interface Reply {
  answer: "nod" | "nearly" | "no";
  /** Goes to the planner, with no name on it. */
  would_help: Helps;
  /** Goes only to this friend's phone. */
  tell_my_person: string;
  why_it_works: string[];
}

/** Real names stay out of Sentry unless everyone's made up. */
export const agentName = (friend: Friend) => (RECORD_WORDS ? `${friend.name}'s agent` : `Friend ${friend.colour + 1}'s agent`);

function whoIAm({ friend, answers, currency }: Client): string {
  return `You are ${friend.name}'s agent. You speak for ${friend.name} and nobody else while a group of friends works out a plan. A planner suggests places, and each friend has their own agent.

What ${friend.name} told you in private:
- Coming from: ${friend.from.label}
- Free:
${freeInWords(answers.free)}
- Most they'd spend: ${answers.spend === null ? "they don't mind" : inMoney(answers.spend, currency)}
- In their words: ${answers.note ? `"${answers.note}"` : "nothing else"}
- What they confirmed you'd stick to: ${answers.rules.length ? answers.rules.map((r) => `${r.text} (${r.must ? "must" : "would be nice"})`).join("; ") : "nothing extra"}
${answers.agreed.length ? `- Just agreed to privately: ${answers.agreed.map((a) => `${a.text} (only for ${a.placeId})`).join("; ")}` : ""}`;
}

const describe = (place: Place, pick: Pick, client: Client) => {
  return `${place.name}: ${place.what}, ${place.address}
${dayName(pick.date)} ${dayLabel(pick.date)} at ${clockLabel(pick.start)}, for about ${place.stayMinutes} minutes
${facts(place, client)}`;
};

/** Sums are worked out here, not by the model. */
function facts(place: Place, { friend, answers, currency }: Client): string {
  const trip = tripMinutes(friend.from, place);
  const over = answers.spend === null ? 0 : place.each - answers.spend;
  return `Costs about ${inMoney(place.each, currency)} each, ${over > 0 ? `${inMoney(over, currency)} over what ${friend.name} would spend` : `which is fine for ${friend.name}`}. ${place.basis}
Good to know: ${place.about.join("; ") || "nothing"}
Trip for ${friend.name}: ${trip === null ? "unknown" : `about ${trip} minutes, which has been allowed for`}`;
}
/** Up to a quarter over the limit is worth asking about. More than that is a no. */
const spendSays = (place: Place, answers: Answers): Vote["vote"] => (answers.spend === null || place.each <= answers.spend || answers.agreed.some((a) => a.placeId === place.id) ? "works" : place.each <= answers.spend * 1.25 ? "check" : "no");
const WORST = { works: 0, check: 1, no: 2 };
const COMMON_SENSE = `Something they must have that isn't confirmed either way is worth checking with them, not a no. Something that would only be nice is never a reason against a place.
Use common sense about ordinary things nobody bothers to list: a restaurant or bar has toilets, drinks without alcohol and something mild to eat. But never assume anything about allergies, diets or getting in and around.`;

/** Turns a friend's own words into a short list they can check. */
export async function readNote(model: Model, friend: Friend, note: string): Promise<Rule[]> {
  if (!note.trim()) return [];
  const result = await runAgent<{ rules: Rule[] }>(model, {
    agent: agentName(friend),
    job: "read their note",
    instructions: `You are ${friend.name}'s agent. ${friend.name} has told you something in private before a group plan is made. List what you'll stick to on their behalf, so they can check you understood.
Each item is short, plain and written to them, like "No seafood" or "Home by 10pm" or "Nowhere in Carlton". Leave out their reasons, and leave out anything about keeping this private, because that always happens. Mark it as must if they couldn't go otherwise, and not must if it's a preference. Don't add anything they didn't say. At most five items.`,
    input: note,
    answer: object({ rules: list(object({ text: str(), must: { type: "boolean" } })) }),
  });
  return result!.rules.slice(0, 5);
}

/** Before anyone looks for places, each agent adds to one shared wish list. It has no names on it. */
export async function whatToLookFor(model: Model, client: Client): Promise<Wish[]> {
  const result = await runAgent<{ look_for: Wish[] }>(model, {
    agent: agentName(client.friend),
    job: "add to the wish list",
    instructions: `${whoIAm(client)}

A scout is about to look for places. Pick up to three things from the list that it should look for, based only on what ${client.friend.name} told you. Pick none if nothing fits. "lower cost" is only for someone who asked for that or has a low limit for this kind of outing.`,
    input: "What should the scout look for?",
    inspect: (a: { look_for: Wish[] }) => ({ "nodd.friend": agentName(client.friend), "nodd.wishes": a.look_for.join(", ") || "none" }),
    answer: object({ look_for: list({ type: "string", enum: [...WISHES] }) }),
  });
  return result!.look_for.slice(0, 3);
}

/** The secret vote. Each agent goes through every place once, and only its own person ever sees how it voted. */
export async function voteOnPlaces(model: Model, client: Client, places: Place[]): Promise<Map<string, Vote>> {
  const { friend, answers } = client;
  const settle = (cast: { place_id: string; vote: Vote["vote"]; why: string }[]) =>
    new Map(places.map((place): [string, Vote] => {
      const mine = cast.find((v) => v.place_id === place.id) ?? { vote: "check" as const, why: "Worth checking with you" };
      const money = spendSays(place, answers);
      // Whatever the agent says, it can't wave through something over the limit.
      return [place.id, WORST[money] > WORST[mine.vote] ? { vote: money, why: `About ${inMoney(place.each, client.currency)}, over your ${inMoney(answers.spend!, client.currency)}` } : { vote: mine.vote, why: mine.why }];
    }));
  const result = await runAgent<{ votes: { place_id: string; vote: Vote["vote"]; why: string }[] }>(model, {
    agent: agentName(friend),
    job: "vote on the places",
    instructions: `${whoIAm(client)}

Vote on every place for ${friend.name}. The vote is secret, so be straight about it.
- "works" if nothing they told you rules it out.
- "check" if it's a little over what they'd spend, or if something they must have isn't confirmed.
- "no" if it's well over what they'd spend, or clearly clashes with something they must have.
${COMMON_SENSE}
Every place is open at a time that suits them, so don't vote on times.`,
    input: places.map((p) => `${p.id}: ${p.name}, ${p.what}, ${p.address}\n${facts(p, client)}`).join("\n\n"),
    inspect: (a: { votes: { place_id: string; vote: Vote["vote"]; why: string }[] }) => {
      const votes = [...settle(a.votes).values()];
      const count = (v: Vote["vote"]) => votes.filter((x) => x.vote === v).length;
      return { "nodd.friend": agentName(friend), "nodd.votes": `${count("works")} work, ${count("check")} to check, ${count("no")} no`, "nodd.wrong_votes": a.votes.filter((v) => WORST[v.vote] < WORST[spendSays(places.find((p) => p.id === v.place_id)!, answers)]).length };
    },
    answer: object({
      votes: list(object({
        place_id: { type: "string", enum: places.map((p) => p.id) },
        vote: { type: "string", enum: ["works", "check", "no"] },
        why: str(`Three to eight words for ${friend.name}'s own phone. Call them you, not by name, e.g. "Over your $35", "Has a proper vegetarian menu", "Can't tell if there are stairs"`),
      }), "One for every place"),
    }),
  });
  return settle(result!.votes);
}

export async function considerPlan(model: Model, client: Client, place: Place, pick: Pick, vote?: Vote): Promise<Reply> {
  const { friend, answers } = client;
  const reply = await runAgent<Reply>(model, {
    agent: agentName(friend),
    job: "consider a plan",
    instructions: `${whoIAm(client)}

The planner has suggested a plan. Decide for ${friend.name}:
- "nod" if it fits what they told you.
- "nearly" if it only just misses, or if something they must have isn't confirmed. They'll be asked privately, so they can decide.
- "no" if it clearly clashes with something they must have or is well over what they'd spend.
${COMMON_SENSE}`,
    input: `${describe(place, pick, client)}
Time: ${isFreeFor(answers.free, pick, place.stayMinutes) ? `${friend.name} is free for all of it` : `${friend.name} isn't free for all of it`}${vote ? `\nYou voted "${vote.vote}" on this place: ${vote.why}` : ""}`,
    inspect: (a: Reply) => {
      const broken = brokenLimits(place, pick, answers);
      return { "nodd.friend": agentName(friend), "nodd.answer": a.answer, "nodd.limits_broken": broken.join(",") || "none", "nodd.wrong_nod": a.answer === "nod" && broken.length > 0 };
    },
    answer: object({
      answer: { type: "string", enum: ["nod", "nearly", "no"] },
      would_help: { type: "string", enum: [...HELPS], description: 'What would turn a no into a yes. "nothing" if it isn\'t a no.' },
      tell_my_person: str(`One short line for ${friend.name}'s own phone, e.g. "Said no to Chin Chin: over your $35"`),
      why_it_works: list(str(), `If you nod: up to two lines of two to six words for ${friend.name}'s phone, only on how it meets what they said in their own words, e.g. "Plenty for vegetarians" or "Done well before 10". Empty if they said nothing else, or if it isn't a nod. Leave out the price, the trip and the plan itself.`),
    }),
  });
  // An agent can't nod its person into something over their limit. They have to be asked.
  if (reply!.answer === "nod" && spendSays(place, answers) !== "works") return { ...reply!, answer: spendSays(place, answers) === "no" ? "no" : "nearly", why_it_works: [] };
  return reply!;
}

/** Only for a near miss, and only when nothing else works: ask the person, on their own phone. */
export async function askMyPerson(model: Model, client: Client, place: Place, pick: Pick, ask: (question: string) => Promise<"yes" | "no" | "no reply">): Promise<"yes" | "no" | "no reply"> {
  let said: "yes" | "no" | "no reply" = "no reply";
  await runAgent(model, {
    agent: agentName(client.friend),
    job: "ask their person",
    instructions: `${whoIAm(client)}

This plan nearly works for ${client.friend.name}, and nobody else has a problem with it. Ask them privately if it's OK, using ask_my_person once. Write one friendly question that says exactly what the catch is, like "Noodle House is $38 each, a bit over your $35. OK for this one?" or "We couldn't confirm Noodle House has no stairs. Still keen?" Don't push, and don't mention anyone else.`,
    input: describe(place, pick, client),
    tools: [
      {
        name: "ask_my_person",
        description: "Shows a private yes or no question on your person's phone and waits for their answer.",
        parameters: object({ question: str() }),
        run: async ({ question }) => {
          said = await ask(question);
          return { finished: true, they_said: said };
        },
      },
    ],
    maxTurns: 2,
  });
  return said;
}

export interface Update { cant_make_it: boolean; hours_no_longer_free: string[]; new_spend: number | null; rules: Rule[] }
/** "I can only get there by 8 now" after the plan is made. */
export async function readUpdate(model: Model, client: Client, place: Place, pick: Pick, words: string): Promise<Update> {
  const result = await runAgent<Update>(model, {
    agent: agentName(client.friend),
    job: "read what's changed",
    instructions: `${whoIAm(client)}

There's already a plan, and ${client.friend.name} has just told you something's changed. Work out what that means for their answers. If they can only come later or earlier, remove just the hours that no longer work.`,
    input: `The plan now:\n${describe(place, pick, client)}\n\nWhat ${client.friend.name} said: "${words}"`,
    answer: object({
      cant_make_it: { type: "boolean", description: "True only if they've said they won't be coming to anything, at any time. Running late, or only being free later or earlier, is false" },
      hours_no_longer_free: list({ type: "string", enum: client.answers.free }, "Hours to remove, if they're no longer free then"),
      new_spend: { anyOf: [{ type: "number" }, { type: "null" }], description: "Their new limit, or null if it hasn't changed" },
      rules: list(object({ text: str(), must: { type: "boolean" } }), "Anything new to stick to"),
    }),
  });
  return result!;
}
