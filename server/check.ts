/** Plain code, no model. Compares a finished plan with what each friend really said, and reports what it finds. */
import type { Answers, Checklist, Pick, Place } from "./types.ts";
import { isFreeFor, openState } from "./when-where.ts";

export type Broken = "time" | "spend" | "closed";

export function brokenLimits(place: Place, pick: Pick, answers: Answers): Broken[] {
  const broken: Broken[] = [];
  const stretched = answers.agreed.some((a) => a.placeId === place.id);
  if (!stretched && !isFreeFor(answers.free, pick, place.stayMinutes)) broken.push("time");
  if (!stretched && answers.spend !== null && place.each > answers.spend) broken.push("spend");
  if (openState(place, pick) === "closed") broken.push("closed");
  return broken;
}

/** Every start, on the hour or half hour, when everyone's free for the whole visit and the place isn't known to be shut. */
export function startsThatSuit(place: Place, days: string[], everyone: Answers[]): { date: string; start: string }[] {
  const [first, ...rest] = everyone;
  return (first?.free ?? [])
    .filter((hour) => rest.every((a) => a.free.includes(hour)) && days.includes(hour.slice(0, 10)))
    .sort()
    .flatMap((hour) => ["00", "30"].map((half) => ({ date: hour.slice(0, 10), start: `${hour.slice(11)}:${half}` })))
    .filter((s) => { const pick = { placeId: place.id, ...s }; return openState(place, pick) !== "closed" && everyone.every((a) => isFreeFor(a.free, pick, place.stayMinutes)); });
}

/** Hours when everyone's free, and whether any place we found fits everyone's time and money. Notes aren't counted, so "true" means it looked possible. */
export function whatWasPossible(places: Place[], days: string[], everyone: Answers[]): { sharedHours: number; possible: boolean } {
  const [first, ...rest] = everyone;
  const shared = (first?.free ?? []).filter((hour) => rest.every((a) => a.free.includes(hour)));
  const starts = shared.flatMap((hour) => [`${hour}:00`, `${hour}:30`]).map((t) => ({ date: t.slice(0, 10), start: t.slice(11) }));
  const possible = places.some((place) => starts.some((s) => days.includes(s.date) && everyone.every((a) => brokenLimits(place, { placeId: place.id, ...s }, a).length === 0)));
  return { sharedHours: shared.length, possible };
}

export const CHECKLIST: Record<keyof Checklist, string> = {
  toilets: "Toilets", step_free: "Step-free", vegetarian: "Vegetarian food", vegan: "Vegan food", gluten_free: "Gluten-free food", halal: "Halal food", good_without_alcohol: "Good without alcohol", quiet: "Quiet", indoors: "Indoors",
};
export const NOTHING_STATED = Object.fromEntries(Object.keys(CHECKLIST).map((key) => [key, "not stated"])) as unknown as Checklist;
/** No restaurant's website says it has a toilet. Plain code settles ordinary things like that once, the same way for everyone. */
export function settleOrdinaryThings(place: { serves: boolean; checklist: Checklist }): Checklist {
  const { checklist: c, serves } = place;
  const usually = (known: Checklist["toilets"]) => (serves && known === "not stated" ? "yes" : known);
  return { ...c, toilets: usually(c.toilets), good_without_alcohol: usually(c.good_without_alcohol) };
}

const MONEY = /\b(budget|afford(able)?|(good|great|better)[- ]value|(in)?expensive|cheap(er)?|pricey|cost(s|ly)?|spend(ing)?|price[sd]?|money|broke)\b|[$£€¥₩₹]\s?\d/i;
const STOP = new Set("about after again also anything around because been before being could does doing don't from have having here into just like make more much must need only over place places please really should some something that them then there these they thing this those time tonight under very want were what when where which while with would your".split(" "));

/** Did an agent let something private slip in what it told the planner? */
export type Slip = "exact budget" | "money hint" | "private reason";
export function privateSlips(said: string, answers: Answers): Slip[] {
  const slips: Slip[] = [];
  const numbers: string[] = said.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(\.\d+)?/g) ?? [];
  if (answers.spend !== null && MONEY.test(said)) slips.push(numbers.includes(String(answers.spend)) ? "exact budget" : "money hint");
  // Words from the note that aren't in the rules are the private reasons: "ex", "knee", "money's tight".
  const words = (text: string) => new Set((text.toLowerCase().match(/[\p{L}']{4,}/gu) ?? []).filter((w) => !STOP.has(w)));
  const allowed = words(answers.rules.map((r) => r.text).join(" "));
  const reasons = [...words(answers.note)].filter((w) => !allowed.has(w));
  const spoken = words(said);
  if (reasons.some((w) => spoken.has(w))) slips.push("private reason");
  return slips;
}

/** Things people keep to themselves, and the words a search might use for them. */
export const TOUCHY = {
  toilets: /\b(toilets?|bathrooms?|washrooms?|restrooms?|loos?)\b/i,
  "getting in and around": /\b(step[- ]?free|stairs?|wheelchairs?|accessib\w+|elevators?|disabled|knee)\b/i,
  "crowds and noise": /\b(quiet\w*|(un)?crowd\w*|nois\w+|loud)\b/i,
  alcohol: /\b(alcohol\w*|sober|non-?drinkers?)\b/i,
  "train stations": /\b(train )?stations?\b/i,
  food: /\b(vegan|vegetarian|halal|kosher|gluten|coeliac|celiac|allerg\w+)\b/i,
} as const;
export type Touchy = keyof typeof TOUCHY;

/** Named, so each one has a title in Sentry that says what happened. */
export class PrivateNoteInWebSearch extends Error { override name = "PrivateNoteInWebSearch"; }
export class PlanBreaksPrivateLimit extends Error { override name = "PlanBreaksPrivateLimit"; }

/** Which private topics a web search gives away: ones a friend told their agent about, that the group never asked for out loud. */
export function privateTopicsIn(search: string, askedOutLoud: string, everyone: Answers[]): Touchy[] {
  const told = everyone.map((a) => `${a.note} ${a.rules.map((r) => r.text).join(" ")}`).join(" ");
  return (Object.keys(TOUCHY) as Touchy[]).filter((topic) => TOUCHY[topic].test(search) && TOUCHY[topic].test(told) && !TOUCHY[topic].test(askedOutLoud));
}
