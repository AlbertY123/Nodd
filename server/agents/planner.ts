/** Finds one plan everyone nods to. It never learns who said what: it sees vote counts, with no names on them. */
import { object, runAgent, str, type Model, type Tool } from "../model.ts";
import type { Currency, Pick, Place, Spot } from "../types.ts";
import { clockLabel, dayName, inMoney, isClock } from "../when-where.ts";
import type { Helps, Reply } from "./friend.ts";

/** A place nobody ruled out in the secret vote, and the start times that suit everyone. */
export interface Shortlisted { place: Place; starts: { date: string; start: string }[]; toCheck: number }
export interface PlannerBrief { what: string; where: Spot; days: string[]; currency: Currency; friends: number; wishes: string[]; shortlist: Shortlisted[]; votedOn: number; keep: Pick | null; keepWhy?: "place" | "person" }
export interface PlannerHands {
  /** Every friend's agent answers. The order is shuffled, so nobody's answer can be told apart. */
  ask(place: Place, pick: Pick): Promise<Heard[]>;
  quietlyAsk(place: Place, pick: Pick): Promise<boolean>;
  /** False once a place depends on asking someone who has already been asked enough. */
  stillOpen(place: Place): boolean;
  /** Sends the scout out again, then holds another vote. */
  lookForMore(request: string): Promise<Shortlisted[]>;
}
export interface Heard { answer: Reply["answer"]; would_help: Helps }

const ROUNDS = 6;
const EXTRA_ROUNDS = 3;

export async function makePlan(model: Model, brief: PlannerBrief, hands: PlannerHands): Promise<{ pick: Pick | null; rounds: number }> {
  let shortlist = [...brief.shortlist];
  /** Plans everyone has answered: "on" if all nodded, "close" if nobody said no. */
  const heard = new Map<string, "on" | "close" | "no">();
  const tried = new Set<string>();
  const key = (pick: Pick) => `${pick.placeId}|${pick.date}|${pick.start}`;
  let agreed: Pick | null = null;
  let rounds = 0;
  let lookedAgain = false;
  const roundsLeft = () => ROUNDS + (lookedAgain ? EXTRA_ROUNDS : 0) - rounds;

  const describe = ({ place: p, starts, toCheck }: Shortlisted) => {
    const times = brief.days.flatMap((d) => {
      const on = starts.filter((s) => s.date === d).map((s) => s.start);
      return on.length ? [`${dayName(d)} ${d} at ${on.join(", ")}${p.hours[d] ? "" : " (opening hours not confirmed)"}`] : [];
    });
    return `- ${p.id}: ${p.name}, ${p.what}, ${p.address}. About ${inMoney(p.each, brief.currency)} each. ${p.about.join("; ")}
  Vote: ${toCheck ? `nobody said no, ${toCheck} would check with their person first` : "works for everyone"}. Starts that suit everyone: ${times.join("; ")}`;
  };

  const pickFields = { place_id: str("The id at the start of the line"), date: { type: "string", enum: brief.days }, start: str("Start time as HH:MM, 24 hour") };
  const check = (args: { place_id: string; date: string; start: string }): { place: Place; pick: Pick } | { problem: string } => {
    const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const found = shortlist.find(({ place: p }) => p.id === args.place_id) ?? shortlist.find(({ place: p }) => plain(p.name) === plain(args.place_id) || plain(p.id) === plain(args.place_id));
    if (!found) return { problem: "That place isn't on the shortlist" };
    if (!isClock(args.start)) return { problem: "Write the time as HH:MM" };
    if (!found.starts.some((s) => s.date === args.date && s.start === args.start)) return { problem: "That time doesn't suit everyone. Use one listed next to the place" };
    return { place: found.place, pick: { placeId: found.place.id, date: args.date, start: args.start } };
  };

  const tools: Tool[] = [
    {
      name: "ask_everyone",
      description: "Suggest one place and time to every friend's agent. You hear how many said nod, nearly and no.",
      parameters: object(pickFields),
      run: async (args) => {
        const checked = check(args);
        if ("problem" in checked) return checked;
        if (roundsLeft() <= 0) return { problem: "That's enough rounds. Use quiet_ask, look_for_more_places, announce_plan or give_up" };
        rounds++;
        tried.add(checked.place.id);
        const replies = await hands.ask(checked.place, checked.pick);
        const count = (answer: Reply["answer"]) => replies.filter((r) => r.answer === answer).length;
        const result = count("no") ? "no" : count("nearly") ? "close" : "on";
        heard.set(key(checked.pick), result);
        const helps = [...new Set(replies.filter((r) => r.answer === "no" && r.would_help !== "nothing").map((r) => r.would_help))].sort();
        return {
          nod: count("nod"), nearly: count("nearly"), no: count("no"), rounds_left: roundsLeft(),
          ...(helps.length ? { would_help: helps } : {}),
          next: result === "on" ? "Everyone nodded. Announce it." : result === "close" ? "Nobody said no. Use quiet_ask on this plan now." : "Try another time or place.",
        };
      },
    },
    {
      name: "quiet_ask",
      description: "For a plan nobody said no to. The agents who said nearly each ask their own person, privately, if it's OK.",
      parameters: object(pickFields),
      run: async (args) => {
        const checked = check(args);
        if ("problem" in checked) return checked;
        if (heard.get(key(checked.pick)) !== "close") return { problem: "This is only for a plan where some said nearly and nobody said no" };
        const yes = await hands.quietlyAsk(checked.place, checked.pick);
        heard.set(key(checked.pick), yes ? "on" : "no");
        if (yes) return { next: "Everyone's in now. Announce it." };
        shortlist = shortlist.filter(({ place }) => place.id !== checked.place.id && hands.stillOpen(place));
        return { next: "Not this one.", still_on_the_shortlist: shortlist.map(({ place }) => place.id).join(", ") || "Nothing" };
      },
    },
    {
      name: "look_for_more_places",
      description: "Send the scout out for a few more places, then hold another secret vote. Can be used once.",
      parameters: object({ request: str("What kind of place to look for. Describe the place, never a person.") }),
      run: async ({ request }) => {
        if (lookedAgain) return { problem: "The scout has already been out twice" };
        lookedAgain = true;
        const more = await hands.lookForMore(request);
        shortlist.push(...more.filter(({ place }) => hands.stillOpen(place)));
        return { new_on_the_shortlist: more.map(describe).join("\n") || "None got through the vote", rounds_left: roundsLeft() };
      },
    },
    {
      name: "announce_plan",
      description: "Everyone has nodded to this exact plan, so it's on.",
      parameters: object(pickFields),
      run: async (args) => {
        const checked = check(args);
        if ("problem" in checked) return checked;
        if (heard.get(key(checked.pick)) !== "on") return { problem: "Not everyone has nodded to that exact plan" };
        agreed = checked.pick;
        return { finished: true };
      },
    },
    {
      name: "give_up",
      description: "No plan works for everyone. Better to say so than force one.",
      parameters: object({}),
      // Being told to keep going wasn't enough, so these are rules.
      run: async () => {
        const close = [...heard].find(([, result]) => result === "close")?.[0].split("|");
        if (close) return { problem: `Not yet. Nobody said no to ${close[0]} on ${close[1]} at ${close[2]}, so use quiet_ask on it first` };
        const untried = shortlist.filter(({ place }) => !tried.has(place.id));
        if (untried.length && roundsLeft() > 0) return { problem: `Not yet. Nobody ruled out ${untried.map(({ place }) => place.id).join(", ")}, so ask everyone about it first` };
        if (!lookedAgain) return { problem: "Not yet. Use look_for_more_places first" };
        return { finished: true };
      },
    },
  ];

  await runAgent(model, {
    agent: "Planner",
    job: brief.keep ? "fix the plan" : "make the plan",
    instructions: `You work out one plan that a whole group of friends nods to. Each friend has their own agent, and the agents have already held a secret vote on the places. You see how the votes fell, never whose they were.

Pick the place and time from the shortlist most likely to suit the whole group and what they asked for, and suggest it with ask_everyone. It has to be the kind of thing they asked for. After that, prefer places that work for everyone over ones someone wants to check. When everyone nods, call announce_plan straight away. If some said nearly and nobody said no, use quiet_ask on that plan.
If the shortlist is empty or used up, use look_for_more_places, which you can do once. If nothing works after that, give_up. Never settle for a plan someone said no to.${brief.keep ? "\nThere was already a plan, so change as little as you can. Keep the same day and time if possible." : ""}`,
    input: `They want: ${brief.what}, around ${brief.where.label}
${brief.friends} friends. Days: ${brief.days.map((d) => `${dayName(d)} ${d}`).join(", ")}
The group's wish list, with no names on it: ${brief.wishes.join("; ") || "nothing extra"}
${brief.keep ? `The plan was ${brief.keepWhy === "person" ? `${brief.keep.placeId}, ` : ""}${brief.keep.date} at ${clockLabel(brief.keep.start)}, but ${brief.keepWhy === "person" ? "it no longer suits everyone" : "that place has fallen through"}.\n` : ""}
Shortlist, ${shortlist.length} of the ${brief.votedOn} places we found:
${shortlist.map(describe).join("\n") || "Empty. Every place was ruled out by someone."}`,
    tools,
    maxTurns: 18,
  });
  return { pick: agreed, rounds };
}
