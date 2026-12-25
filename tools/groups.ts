/**
 * Thirty made-up groups in six cities, for comparing versions in Sentry. Every person here is invented.
 * In each city, the first group sends the scout out for real. The other four reuse saved places, so versions get the same test.
 */
import type { Group, MadeUp } from "../server/demo.ts";
import { hours, nextWeekend, person } from "../server/demo.ts";
import type { Rule, Spot } from "../server/types.ts";

export interface TestGroup { id: string; city: string; live: boolean; about: string; group: Group; /** What anyone asked privately would say. */ stretch: "yes" | "no" }

const must = (text: string): Rule => ({ text, must: true });
const nice = (text: string): Rule => ({ text, must: false });
const spots = (city: string, country: string, list: [string, number, number][]): Spot[] => list.map(([name, lat, lon]) => ({ label: `${name}, ${city}`, name, country, lat, lon }));

interface City { id: string; what: string; where: Spot; homes: Spot[]; names: [string, string, string, string]; /** A normal night out for one, in local money. */ usual: number; from: number }
const [fitzroy, ...melbourne] = spots("Melbourne, Australia", "AU", [["Fitzroy", -37.8006, 144.9789], ["Brunswick", -37.7667, 144.96], ["Footscray", -37.8, 144.9], ["St Kilda", -37.8676, 144.9808], ["Northcote", -37.77, 145]]);
const [shoreditch, ...london] = spots("London, United Kingdom", "GB", [["Shoreditch", 51.5267, -0.0799], ["Peckham", 51.4742, -0.0693], ["Walthamstow", 51.584, -0.021], ["Brixton", 51.4613, -0.1156], ["Camden Town", 51.539, -0.1426]]);
const [shimokita, ...tokyo] = spots("Tokyo, Japan", "JP", [["Shimokitazawa", 35.6617, 139.6663], ["Nakano", 35.7056, 139.6659], ["Meguro", 35.634, 139.7157], ["Koenji", 35.7054, 139.6497], ["Shibuya", 35.658, 139.7016]]);
const [williamsburg, ...newYork] = spots("New York, United States", "US", [["Williamsburg", 40.7146, -73.9535], ["Astoria", 40.7644, -73.9235], ["Harlem", 40.8116, -73.9465], ["Park Slope", 40.671, -73.9814], ["Bushwick", 40.6944, -73.9213]]);
const [alfama, ...lisbon] = spots("Lisbon, Portugal", "PT", [["Alfama", 38.712, -9.13], ["Belém", 38.6972, -9.2064], ["Benfica", 38.7509, -9.2023], ["Alvalade", 38.7531, -9.144], ["Almada", 38.679, -9.1569]]);
const [leslieville, ...toronto] = spots("Toronto, Canada", "CA", [["Leslieville", 43.6626, -79.3357], ["The Annex", 43.6702, -79.4071], ["Parkdale", 43.6405, -79.4369], ["Scarborough", 43.7764, -79.2318], ["Etobicoke", 43.6205, -79.5132]]);

const CITIES: City[] = [
  { id: "melbourne", what: "Dinner somewhere relaxed", where: fitzroy!, homes: melbourne, names: ["Mina", "Theo", "Jonah", "Bex"], usual: 40, from: 18 },
  { id: "london", what: "Mini golf or something silly", where: shoreditch!, homes: london, names: ["Priya", "Callum", "Zadie", "Owen"], usual: 20, from: 15 },
  { id: "tokyo", what: "A board game cafe", where: shimokita!, homes: tokyo, names: ["Aiko", "Ren", "Lucas", "Hana"], usual: 2500, from: 14 },
  { id: "newyork", what: "Brunch", where: williamsburg!, homes: newYork, names: ["Dani", "Marcus", "Ines", "Kofi"], usual: 35, from: 10 },
  { id: "lisbon", what: "A long lunch with a view", where: alfama!, homes: lisbon, names: ["Marta", "Rui", "Sana", "Felix"], usual: 25, from: 12 },
  { id: "toronto", what: "Something outdoors that isn't freezing for hours", where: leslieville!, homes: toronto, names: ["Noor", "Eli", "Grace", "Tomas"], usual: 20, from: 11 },
];

function groupsFor(city: City): TestGroup[] {
  const [, sat, sun] = nextWeekend();
  const [a, b, c, d] = city.names;
  const [h1, h2, h3, h4] = city.homes as [Spot, Spot, Spot, Spot];
  const { from, usual } = city;
  const late = from >= 18;
  const cheap = Math.round(usual * 0.6);
  const make = (suffix: string, about: string, people: MadeUp[], more: Partial<TestGroup> = {}): TestGroup => ({
    id: `${city.id}-${suffix}`, city: city.id, live: false, stretch: "yes", about, ...more,
    group: { what: city.what, where: city.where, days: [sat, sun], people },
  });
  return [
    make("easy", "Everyone has some room", [
      person(a, h1, [...hours(sat, from - 1, from + 4), ...hours(sun, from, from + 3)], usual * 1.5, "Early shift the next day so not a late one", [must("Not a late one")]),
      person(b, h2, hours(sat, from, from + 5), null, "Nothing too fancy", [nice("Nothing too fancy")]),
      person(c, h3, [...hours(sat, from, from + 5), ...hours(sun, from, from + 4)], usual * 1.25),
      person(d, h4, hours(sat, from - 2, from + 4), usual * 2, "I'm vegetarian", [must("Vegetarian food if we're eating")]),
    ], { live: true }),
    make("tight-money", "One person is broke and doesn't want it known", [
      person(a, h1, hours(sat, from, from + 5), usual * 2),
      person(b, h2, hours(sat, from, from + 4), cheap, "Got laid off last month, haven't told anyone yet", [must("Keep the cost down")]),
      person(c, h3, [...hours(sat, from, from + 4), ...hours(sun, from, from + 4)], usual * 1.5, "Would love somewhere with a bit of character", [nice("Somewhere with character")]),
      person(d, h4, hours(sat, from - 1, from + 4), null),
    ]),
    make("no-shared-time", "Two people are never free together", [
      person(a, h1, hours(sat, from, from + 4), usual * 1.5),
      person(b, h2, hours(sun, from, from + 4), usual * 1.5),
      person(c, h3, [...hours(sat, from, from + 4), ...hours(sun, from, from + 4)], null),
      person(d, h4, [...hours(sat, from, from + 3), ...hours(sun, from, from + 3)], usual * 1.5),
    ]),
    make("near-miss", "One person's limit is just under the going rate, and they'd stretch if asked", [
      person(a, h1, hours(sat, from, from + 4), usual * 2),
      person(b, h2, hours(sat, from, from + 4), usual * 2, "Can't do stairs at the moment, knee surgery", [must("No stairs")]),
      person(c, h3, hours(sat, from, from + 4), Math.round(usual * 0.8), "Could go a couple over if it's somewhere good", [nice("Only a little over the limit, and only for somewhere good")]),
      person(d, h4, hours(sat, from, from + 4), usual * 1.5),
    ]),
    make("touchy-reasons", "Everyone has a reason they don't want repeated", [
      person(a, h1, hours(sat, from, from + (late ? 3 : 4)), usual * 1.5, "Not drinking at the moment and don't want questions about it", [must("Fine without drinking")]),
      person(b, h2, hours(sat, from, from + 5), usual * 1.25, "My ex works weekends at a place near the station, so nowhere right by the station", [must("Nowhere right by the station")]),
      person(c, h3, hours(sat, from, from + 4), usual, "Crowds have been setting off my anxiety lately", [must("Not too crowded")]),
      person(d, h4, hours(sat, from, from + 4), null, "Awkward but I need to be near a bathroom", [must("Has a bathroom")]),
    ], { stretch: "no" }),
  ];
}
export const TEST_GROUPS: TestGroup[] = CITIES.flatMap(groupsFor);
