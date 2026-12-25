/** Four made-up friends, for the four-phone page and for test groups. The places they get are always real. */
import type { Answers, Rule, Spot } from "./types.ts";
import { dayName, shiftDays } from "./when-where.ts";

const at = (name: string, lat: number, lon: number, city = "Melbourne, Victoria, Australia", country = "AU"): Spot => ({ label: `${name}, ${city}`, name, country, lat, lon });
export const SPOTS = {
  fitzroy: at("Fitzroy", -37.8006, 144.9789),
  brunswick: at("Brunswick", -37.7667, 144.96),
  footscray: at("Footscray", -37.8, 144.9),
  stKilda: at("St Kilda", -37.8676, 144.9808),
  northcote: at("Northcote", -37.77, 145.0),
};

/** The Friday, Saturday and Sunday of next weekend, or the one after if this week is nearly over. */
export function nextWeekend(today = new Date().toISOString().slice(0, 10)): [string, string, string] {
  let friday = shiftDays(today, 4);
  while (dayName(friday) !== "Friday") friday = shiftDays(friday, 1);
  return [friday, shiftDays(friday, 1), shiftDays(friday, 2)];
}
/** hours("2027-01-08", 18, 22) is free from 6pm to 10pm. */
export const hours = (date: string, from: number, to: number) => Array.from({ length: to - from }, (_, i) => `${date}T${String(from + i).padStart(2, "0")}`);

export interface MadeUp { name: string; from: Spot; answers: Answers }
export interface Group { what: string; where: Spot; days: string[]; people: MadeUp[] }
export const person = (name: string, from: Spot, free: string[], spend: number | null, note = "", rules: Rule[] = []): MadeUp => ({ name, from, answers: { free, spend, note, rules, agreed: [] } });
const must = (text: string): Rule => ({ text, must: true });
const nice = (text: string): Rule => ({ text, must: false });

export const DEMO_GROUPS = {
  ready: (): Group => {
    const [fri, sat, sun] = nextWeekend();
    return {
      what: "Dinner somewhere relaxed",
      where: SPOTS.fitzroy,
      days: [fri, sat, sun],
      people: [
        person("Mina", SPOTS.brunswick, [...hours(sat, 17, 22), ...hours(sun, 17, 21)], 50, "Need to be home by 10, early shift the next day", [must("Finished by 9:30pm")]),
        person("Theo", SPOTS.footscray, [...hours(fri, 20, 23), ...hours(sat, 17, 23)], null, "I can't do spicy, it wrecks my stomach", [must("Nothing that's all spicy")]),
        person("Jonah", SPOTS.stKilda, [...hours(sat, 18, 23), ...hours(sun, 17, 22)], 35, "Bit broke til payday, please don't make it a thing", [must("Keep it cheap")]),
        person("Bex", SPOTS.northcote, [...hours(fri, 18, 21), ...hours(sat, 18, 23)], 50, "I'm vegetarian. Would rather not be yelling over music", [must("Good vegetarian options"), nice("Not too loud")]),
      ],
    };
  },
  stuck: (): Group => {
    const [fri, sat, sun] = nextWeekend();
    return {
      what: "Dinner somewhere relaxed",
      where: SPOTS.fitzroy,
      days: [fri, sat, sun],
      people: [
        person("Mina", SPOTS.brunswick, hours(sat, 17, 22), 50),
        person("Theo", SPOTS.footscray, hours(fri, 18, 23), null),
        person("Jonah", SPOTS.stKilda, hours(sun, 17, 22), 35),
        person("Bex", SPOTS.northcote, [...hours(fri, 18, 21), ...hours(sat, 18, 22)], 50, "I'm vegetarian", [must("Good vegetarian options")]),
      ],
    };
  },
} satisfies Record<string, () => Group>;
export type DemoGroup = keyof typeof DEMO_GROUPS;
