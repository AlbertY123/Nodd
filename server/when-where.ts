import type { Currency, Pick, Place, Spot, Ticket } from "./types.ts";

// ---------- days and hours ----------

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const FIRST_HOUR = 8;
export const LAST_HOUR = 23;

const utc = (date: string) => new Date(`${date}T00:00:00Z`);
export const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(utc(value).getTime());
export const dayName = (date: string) => DAYS[utc(date).getUTCDay()]!;
export const dayLabel = (date: string) => `${utc(date).getUTCDate()} ${MONTHS[utc(date).getUTCMonth()]}`;
export function shiftDays(date: string, by: number): string {
  const d = utc(date);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

export const minutesOf = (clock: string) => {
  const [h, m] = clock.split(":").map(Number);
  return h! * 60 + (m ?? 0);
};
export const isClock = (value: unknown): value is string => typeof value === "string" && /^([01]\d|2[0-4]):[0-5]\d$/.test(value);
export function clockLabel(clock: string): string {
  const total = minutesOf(clock) % (24 * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0 && m === 0) return "midnight";
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${h >= 12 ? "pm" : "am"}`;
}

/** ["2027-01-09T18", "2027-01-09T19"] becomes "Saturday 9 Jan: 6pm to 8pm". */
export function freeInWords(free: string[]): string {
  const byDate = new Map<string, number[]>();
  for (const cell of [...free].sort()) {
    const [date, hour] = cell.split("T");
    byDate.set(date!, [...(byDate.get(date!) ?? []), Number(hour)]);
  }
  return [...byDate]
    .map(([date, hours]) => {
      const spans: [number, number][] = [];
      for (const h of hours) {
        const last = spans.at(-1);
        if (last && last[1] === h) last[1] = h + 1;
        else spans.push([h, h + 1]);
      }
      return `${dayName(date)} ${dayLabel(date)} (${date}): ${spans.map(([a, b]) => `${clockLabel(`${a}:00`)} to ${clockLabel(`${b}:00`)}`).join(", ")}`;
    })
    .join("\n");
}

export function isFreeFor(free: string[], pick: Pick, minutes: number): boolean {
  const start = minutesOf(pick.start);
  for (let hour = Math.floor(start / 60); hour * 60 < start + minutes && hour <= LAST_HOUR; hour++) {
    if (!free.includes(`${pick.date}T${String(hour).padStart(2, "0")}`)) return false;
  }
  return true;
}

export type OpenState = "open" | "closed" | "unknown";
export function openState(place: Place, pick: Pick): OpenState {
  const hours = place.hours[pick.date];
  if (!hours) return "unknown";
  if (hours === "closed") return "closed";
  const [opens, closes] = hours.map(minutesOf) as [number, number];
  const closing = closes <= opens ? closes + 24 * 60 : closes;
  const start = minutesOf(pick.start);
  return start >= opens && start + Math.min(place.stayMinutes, 60) <= closing ? "open" : "closed";
}

// ---------- places on the map ----------

/** Photon is a free search over OpenStreetMap. https://photon.komoot.io */
/** When the map last turned us away. It refuses some shared servers, Cloudflare's included, so there's no point asking again straight away. */
const refused = new WeakMap<typeof fetch, number>();
const TRY_AGAIN_AFTER = 10 * 60_000;

/** Finds suburbs and cities, or one address near somewhere. If the map won't answer, a list of the world's place names does. */
export async function findSpots(query: string, near?: Spot, wholeAreasOnly = true, get: typeof fetch = fetch, country?: string): Promise<Spot[]> {
  if (Date.now() - (refused.get(get) ?? -Infinity) > TRY_AGAIN_AFTER) {
    try {
      return await photon(query, near, wholeAreasOnly, get);
    } catch {
      refused.set(get, Date.now());
    }
  }
  if (wholeAreasOnly || !near) return placeNames(query, get, country);
  // The list has suburbs but not streets, so use the suburb in the address. That's close enough to estimate a trip.
  const parts = query.split(",").map((part) => part.replace(/\b(\w*\d\w*|[A-Z]{2,3})\b/g, "").trim()).filter((part) => part.length > 2);
  for (const part of parts.reverse().slice(0, 3)) {
    const [closest] = (await placeNames(part, get)).map((spot) => ({ spot, away: kmBetween([spot.lat, spot.lon], [near.lat, near.lon]) })).filter((x) => x.away < 40).sort((a, b) => a.away - b.away);
    if (closest) return [closest.spot];
  }
  return [];
}

interface PlaceName { id: number; name: string; latitude: number; longitude: number; population?: number; country?: string; country_code?: string; admin1?: string; admin2?: string }
async function placeNames(query: string, get: typeof fetch, country?: string): Promise<Spot[]> {
  const ask = async (only?: string): Promise<PlaceName[]> => {
    const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
    url.searchParams.set("name", query);
    url.searchParams.set("count", "20");
    url.searchParams.set("language", "en");
    if (only) url.searchParams.set("countryCode", only);
    const response = await get(url, { headers: { "user-agent": "Nodd" }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`Place names failed (${response.status})`);
    return ((await response.json()) as { results?: PlaceName[] }).results ?? [];
  };
  // Asked twice, because the 20 best-known Richmonds in the world don't include the one in Melbourne.
  const both = await Promise.all([ask(), ...(country && /^[A-Z]{2}$/.test(country) ? [ask(country)] : [])]);
  const results = [...new Map(both.flat().map((r) => [r.id, r])).values()];
  // Bigger places first. The exact name counts for more, and so does your own country. Paris is still Paris.
  const size = (r: PlaceName) => (r.population ?? 1000) * (country && r.country_code === country ? 50 : 1) * (r.name.toLowerCase() === query.trim().toLowerCase() ? 5 : 1);
  const seen = new Set<string>();
  return results.sort((a, b) => size(b) - size(a)).flatMap((r) => {
    const label = (...bits: (string | undefined)[]) => bits.filter((x, i, all) => x && all.indexOf(x) === i).join(", ");
    const short = label(r.name, r.admin1, r.country);
    const name = seen.has(short) ? label(r.name, r.admin2, r.admin1, r.country) : short;
    if (seen.has(name)) return [];
    seen.add(name);
    return [{ label: name, name: r.name, country: r.country_code ?? "", lat: r.latitude, lon: r.longitude }];
  }).slice(0, 5);
}

async function photon(query: string, near: Spot | undefined, wholeAreasOnly: boolean, get: typeof fetch, retry = true): Promise<Spot[]> {
  const url = new URL("https://photon.komoot.io/api/");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "5");
  url.searchParams.set("lang", "en");
  if (wholeAreasOnly) for (const layer of ["city", "district", "locality"]) url.searchParams.append("layer", layer);
  if (near) {
    url.searchParams.set("lat", String(near.lat));
    url.searchParams.set("lon", String(near.lon));
  }
  const response = await get(url, { headers: { "user-agent": "Nodd" }, signal: AbortSignal.timeout(5000) });
  if (retry && (response.status === 429 || response.status === 503)) {
    await new Promise((done) => setTimeout(done, 1200));
    return photon(query, near, wholeAreasOnly, get, false);
  }
  if (!response.ok) throw new Error(`Place lookup failed (${response.status})`);
  const data = (await response.json()) as { features: { properties: Record<string, string>; geometry: { coordinates: [number, number] } }[] };
  const seen = new Set<string>();
  return data.features.flatMap(({ properties: p, geometry }) => {
    const name = p.name ?? p.street ?? query;
    const label = [name, p.city, p.state === p.city ? undefined : p.state, p.country].filter((x, i, all) => x && all.indexOf(x) === i).slice(0, 4).join(", ");
    if (seen.has(label)) return [];
    seen.add(label);
    return [{ label, name, country: p.countrycode ?? "", lat: geometry.coordinates[1], lon: geometry.coordinates[0] }];
  });
}

export function kmBetween(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const x = (b[1] - a[1]) * rad * Math.cos(((a[0] + b[0]) / 2) * rad);
  const y = (b[0] - a[0]) * rad;
  return Math.sqrt(x * x + y * y) * 6371;
}

/** A rough door-to-door guess from straight-line distance. Always labelled as an estimate. */
export function tripMinutes(from: Spot, place: Place): number | null {
  if (!place.at) return null;
  const km = kmBetween([from.lat, from.lon], place.at);
  const guess = km < 1.2 ? 5 + km * 13 : km < 40 ? 12 + km * 3.2 : 50 + km * 1.1;
  return Math.max(5, Math.round(guess / 5) * 5);
}

// ---------- money ----------

const money = (code: string, symbol: string, step = 5, max = 150): Currency => ({ code, symbol, step, max });
const EURO = money("EUR", "€");
const CURRENCIES: Record<string, Currency> = {
  AU: money("AUD", "$"), US: money("USD", "$"), CA: money("CAD", "$"), NZ: money("NZD", "$"), SG: money("SGD", "$"), GB: money("GBP", "£"),
  JP: money("JPY", "¥", 500, 15000), KR: money("KRW", "₩", 5000, 150000), CN: money("CNY", "¥", 25, 750), HK: money("HKD", "HK$", 50, 1200), TW: money("TWD", "NT$", 100, 4000),
  IN: money("INR", "₹", 100, 5000), ID: money("IDR", "Rp", 25000, 1000000), TH: money("THB", "฿", 100, 4000), MY: money("MYR", "RM", 10, 400), PH: money("PHP", "₱", 100, 5000), VN: money("VND", "₫", 50000, 2000000),
  AE: money("AED", "AED ", 20, 600), ZA: money("ZAR", "R", 50, 1500), BR: money("BRL", "R$", 20, 600), MX: money("MXN", "MX$", 50, 2000), CH: money("CHF", "CHF "), SE: money("SEK", "kr ", 50, 1500), NO: money("NOK", "kr ", 50, 1500), DK: money("DKK", "kr ", 50, 1000), PL: money("PLN", "zł ", 20, 500), CZ: money("CZK", "Kč ", 100, 3000), TR: money("TRY", "₺", 100, 5000),
};
for (const country of ["AT", "BE", "HR", "CY", "EE", "FI", "FR", "DE", "GR", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PT", "SK", "SI", "ES"]) CURRENCIES[country] = EURO;
export const currencyFor = (country: string): Currency => CURRENCIES[country.toUpperCase()] ?? money("USD", "US$");
export const inMoney = (amount: number, c: Currency) => `${c.symbol}${amount.toLocaleString("en-AU")}`;

// ---------- the ticket ----------

const TAGS = { website: "From their site", search: "From a web search", guess: "Estimated" } as const;

export function ticketFor(place: Place, pick: Pick, currency: Currency): Ticket {
  const hours = place.hours[pick.date];
  return {
    placeId: place.id,
    date: pick.date,
    start: pick.start,
    minutes: place.stayMinutes,
    when: `${dayName(pick.date)} ${dayLabel(pick.date)}`,
    time: clockLabel(pick.start),
    name: place.name,
    what: place.what,
    address: place.address,
    price: place.each === 0 ? "Free" : `About ${inMoney(place.each, currency)} each`,
    site: place.site,
    siteName: new URL(place.site).hostname.replace(/^www\./, ""),
    facts: [
      { label: "Price", tag: TAGS[place.priceFrom], text: place.basis },
      hours && hours !== "closed"
        ? { label: "Hours", tag: TAGS[place.hoursFrom], text: `Open ${clockLabel(hours[0])} to ${clockLabel(hours[1])} that day. Holidays can differ.` }
        : { label: "Hours", tag: "Not confirmed", text: "We couldn't find their hours for that day. Give them a call." },
      { label: "Trip times", tag: "Estimated", text: "Worked out from distance, not a timetable." },
    ],
  };
}
