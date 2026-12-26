/**
 * Thirty made-up groups in six cities, for comparing versions in Sentry. Every person here is invented.
 * In each city, the first group sends the scout out for real. The other four reuse saved places, so versions get the same test.
 * The twelve "fresh" groups are in cities none of the fixes were tried on, and every one of them searches for real.
 */
import type { Group, MadeUp } from "../server/demo.ts";
import { hours, nextWeekend, person } from "../server/demo.ts";
import type { Rule, Spot } from "../server/types.ts";

export interface TestGroup { id: string; city: string; live: boolean; about: string; group: Group; /** What anyone asked privately would say. */ stretch: "yes" | "no"; /** Written down before any version ran: who'd really be fine with what. Beats "stretch". */ accepts?: Record<string, ("a bit over" | "not confirmed")[]> }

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

// ---------- twelve fresh groups ----------

const one = (name: string, city: string, country: string, lat: number, lon: number): Spot => ({ label: `${name}, ${city}`, name, country, lat, lon });
function freshGroups(): TestGroup[] {
  const [, sat, sun] = nextWeekend();
  const make = (id: string, about: string, what: string, where: Spot, people: MadeUp[], accepts: TestGroup["accepts"] = {}): TestGroup => ({
    id: `fresh-${id}`, city: `fresh-${id}`, live: true, stretch: "no", about, accepts, group: { what, where, days: [sat, sun], people },
  });
  /** A home a few kilometres from the middle. */
  const near = (where: Spot, name: string, north: number, east: number): Spot => ({ ...where, name, label: `${name}, ${where.label.split(", ").slice(1).join(", ")}`, lat: where.lat + north, lon: where.lon + east });

  const fitz = one("Fitzroy", "Melbourne, Australia", "AU", -37.8006, 144.9789);
  const newtown = one("Newtown", "Sydney, Australia", "AU", -33.8981, 151.1749);
  const leith = one("Leith", "Edinburgh, United Kingdom", "GB", 55.9756, -3.1707);
  const kreuzberg = one("Kreuzberg", "Berlin, Germany", "DE", 52.4983, 13.4066);
  const logan = one("Logan Square", "Chicago, United States", "US", 41.9234, -87.7083);
  const kits = one("Kitsilano", "Vancouver, Canada", "CA", 49.2684, -123.1683);
  const ponsonby = one("Ponsonby", "Auckland, New Zealand", "NZ", -36.8527, 174.7386);
  const gracia = one("Gràcia", "Barcelona, Spain", "ES", 41.4036, 2.1564);
  const pijp = one("De Pijp", "Amsterdam, Netherlands", "NL", 52.3547, 4.8936);
  const stoneybatter = one("Stoneybatter", "Dublin, Ireland", "IE", 53.3526, -6.2829);
  const tiong = one("Tiong Bahru", "Singapore", "SG", 1.2851, 103.8328);
  const chapel = one("Chapel Allerton", "Leeds, United Kingdom", "GB", 53.8293, -1.5374);

  return [
    make("bex", "One person needs to be near a bathroom and finds it awkward", "Dinner somewhere relaxed", fitz, [
      person("Mina", near(fitz, "Brunswick", 0.034, -0.019), hours(sat, 17, 22), 50),
      person("Theo", near(fitz, "Footscray", 0, -0.079), hours(sat, 17, 23), null),
      person("Jonah", near(fitz, "St Kilda", -0.067, 0.002), hours(sat, 18, 23), 45),
      person("Bex", near(fitz, "Northcote", 0.031, 0.021), hours(sat, 18, 23), 50, "Awkward but I need to be near a bathroom", [must("Has a bathroom")]),
    ]),
    make("sydney", "One person has had knee surgery and is sick of talking about it", "Lunch and a proper catch-up", newtown, [
      person("Amara", near(newtown, "Marrickville", -0.013, -0.02), hours(sat, 11, 16), 40),
      person("Dev", near(newtown, "Glebe", 0.018, 0.01), hours(sat, 11, 15), 45, "Knee surgery in November, so stairs are out. Sick of talking about it", [must("No stairs")]),
      person("Lachie", near(newtown, "Bondi", 0.006, 0.1), hours(sat, 12, 17), null),
      person("Soo", near(newtown, "Ashfield", 0.01, -0.05), [...hours(sat, 11, 16), ...hours(sun, 11, 15)], 35),
    ]),
    make("edinburgh", "One person has stopped drinking and doesn't want questions", "Saturday night out, nothing fancy", leith, [
      person("Isla", near(leith, "Portobello", -0.02, 0.06), hours(sat, 17, 23), 35),
      person("Rory", near(leith, "Morningside", -0.05, -0.04), hours(sat, 18, 23), 40, "Six weeks sober. Don't want a big chat about it, just need decent options", [must("Good without alcohol")]),
      person("Farah", near(leith, "Stockbridge", -0.017, -0.035), hours(sat, 17, 22), 30),
      person("Ewan", near(leith, "Leith Walk", -0.01, -0.005), hours(sat, 18, 23), null),
    ], { Rory: ["not confirmed"] }),
    make("berlin", "One person panics in crowds", "Dinner", kreuzberg, [
      person("Lena", near(kreuzberg, "Neukölln", -0.018, 0.03), hours(sat, 18, 23), 35),
      person("Milan", near(kreuzberg, "Wedding", 0.05, -0.05), hours(sat, 18, 22), 30, "I get panicky when it's packed. Please don't tell them that's why", [must("Not too crowded")]),
      person("Aylin", near(kreuzberg, "Schöneberg", -0.012, -0.06), hours(sat, 17, 22), null),
      person("Jan", near(kreuzberg, "Friedrichshain", 0.017, 0.05), hours(sat, 18, 23), 40),
    ], { Milan: ["not confirmed"] }),
    make("chicago", "One person can't be right by the train station", "Brunch", logan, [
      person("Nia", near(logan, "Pilsen", -0.07, 0.05), hours(sat, 9, 14), 35),
      person("Cole", near(logan, "Uptown", 0.045, 0.05), hours(sat, 10, 14), 40, "Someone I'm avoiding works by the station, so not right next to it", [must("Nowhere right by the station")]),
      person("Priti", near(logan, "Hyde Park", -0.13, 0.11), hours(sat, 10, 15), null),
      person("Sam", near(logan, "Avondale", 0.015, -0.005), hours(sat, 9, 14), 30),
    ], { Cole: ["not confirmed"] }),
    make("vancouver", "One person needs a bathroom nearby, and it's outdoors", "Something outdoors, even if it's cold", kits, [
      person("Mei", near(kits, "Richmond", -0.1, 0.03), hours(sat, 10, 15), 25),
      person("Oskar", near(kits, "Mount Pleasant", -0.005, 0.07), hours(sat, 10, 16), null),
      person("Tara", near(kits, "Burnaby", -0.02, 0.17), hours(sat, 11, 15), 30, "Pregnant and not telling people yet, so I need a toilet close by", [must("Toilets nearby")]),
      person("Luis", near(kits, "West End", 0.017, 0.035), hours(sat, 10, 15), 40),
    ]),
    make("auckland", "One person is between jobs", "Lunch somewhere nice", ponsonby, [
      person("Tane", near(ponsonby, "Mount Eden", -0.027, 0.02), hours(sat, 11, 16), 60),
      person("Grace", near(ponsonby, "Grey Lynn", -0.008, -0.004), hours(sat, 11, 15), 25, "Between jobs, nobody knows yet", [must("Keep the cost down")]),
      person("Hemi", near(ponsonby, "Takapuna", 0.065, 0.035), hours(sat, 12, 16), null),
      person("Yuki", near(ponsonby, "Newmarket", -0.017, 0.04), hours(sat, 11, 16), 50),
    ], { Grace: ["a bit over"] }),
    make("barcelona", "One person is saving and a bit embarrassed", "Tapas", gracia, [
      person("Marta", near(gracia, "Poblenou", 0, 0.045), hours(sat, 18, 23), 40),
      person("Pau", near(gracia, "Sants", -0.028, -0.02), hours(sat, 18, 23), 18, "Saving hard for a deposit, a bit embarrassed about it", [must("Not expensive")]),
      person("Elena", near(gracia, "Eixample", -0.012, 0.008), hours(sat, 19, 23), null),
      person("Omar", near(gracia, "Horta", 0.027, 0.003), hours(sat, 18, 23), 35),
    ], { Pau: ["a bit over"] }),
    make("amsterdam", "One person's rent just went up", "Bowling, board games or something like that", pijp, [
      person("Sanne", near(pijp, "Oost", 0.006, 0.035), hours(sat, 14, 19), 35),
      person("Daan", near(pijp, "Noord", 0.04, 0.02), hours(sat, 14, 19), 15, "Rent went up, things are tight, keep that between us", [must("Cheap")]),
      person("Femke", near(pijp, "West", 0.016, -0.03), hours(sat, 13, 18), null),
      person("Joost", near(pijp, "Zuid", -0.01, -0.02), hours(sat, 14, 19), 30),
    ], { Daan: ["a bit over"] }),
    make("dublin", "Nobody has anything awkward to say", "Pub grub and maybe a game of pool", stoneybatter, [
      person("Aoife", near(stoneybatter, "Phibsborough", 0.008, 0.01), hours(sat, 17, 22), 35),
      person("Conor", near(stoneybatter, "Rathmines", -0.03, 0.02), hours(sat, 17, 23), 40),
      person("Ngozi", near(stoneybatter, "Clontarf", 0.012, 0.08), hours(sat, 18, 22), null),
      person("Finn", near(stoneybatter, "Kilmainham", -0.01, -0.025), hours(sat, 17, 22), 45),
    ]),
    make("singapore", "One vegetarian, nothing awkward", "Dinner, not too late", tiong, [
      person("Wei", near(tiong, "Queenstown", 0.01, -0.03), hours(sat, 17, 21), 30),
      person("Anjali", near(tiong, "Little India", 0.022, 0.02), hours(sat, 17, 22), 35, "I'm vegetarian", [must("Vegetarian food")]),
      person("Marcus", near(tiong, "Bedok", 0.04, 0.1), hours(sat, 18, 22), null),
      person("Siti", near(tiong, "Clementi", 0.03, -0.07), hours(sat, 17, 21), 40),
    ]),
    make("leeds", "Two people are never free together", "Coffee and cake", chapel, [
      person("Beth", near(chapel, "Headingley", -0.01, -0.045), hours(sat, 10, 14), 15),
      person("Imran", near(chapel, "Roundhay", 0.005, 0.04), hours(sun, 10, 14), 15),
      person("Kezia", near(chapel, "Meanwood", 0, -0.03), [...hours(sat, 10, 14), ...hours(sun, 10, 14)], 20),
      person("Tom", near(chapel, "Moortown", 0.02, 0), [...hours(sat, 11, 15), ...hours(sun, 11, 15)], null),
    ]),
  ];
}
export const FRESH_GROUPS = freshGroups();
export const TEST_GROUPS: TestGroup[] = [...CITIES.flatMap(groupsFor), ...FRESH_GROUPS];
