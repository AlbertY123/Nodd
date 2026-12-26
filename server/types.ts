export type Status = "asking" | "working" | "on" | "none";

export interface Spot { label: string; name: string; country: string; lat: number; lon: number }

export interface Currency { code: string; symbol: string; step: number; max: number }

export interface Rule { text: string; must: boolean }

/** What one friend privately told Nodd. Never leaves the server except to that friend and their own agent. */
export interface Answers {
  /** Hours they're free, as "2027-01-09T18" for 6pm to 7pm that day. */
  free: string[];
  /** Most they'd spend, in the plan's currency. null means they don't mind. */
  spend: number | null;
  /** In their own words. */
  note: string;
  /** What their agent took from the note, confirmed by them. */
  rules: Rule[];
  /** Small stretches they privately agreed to, tied to one place. */
  agreed: { placeId: string; text: string }[];
}

export type From = "website" | "search" | "guess";

export type Known = "yes" | "no" | "not stated";
/** The same questions for every place, whoever is coming. Nobody has to ask for one, so nobody gives themselves away by asking. */
export interface Checklist { toilets: Known; step_free: Known; vegetarian: Known; vegan: Known; gluten_free: Known; halal: Known; good_without_alcohol: Known; quiet: Known; indoors: Known }

/** A real place the scout found on the web. */
export interface Place {
  id: string;
  name: string;
  what: string;
  address: string;
  site: string;
  at: [number, number] | null;
  /** Rough cost for one person. */
  each: number;
  basis: string;
  priceFrom: From;
  /** By date. "closed" means shut that day. A missing date means we couldn't find out. */
  hours: Record<string, [string, string] | "closed">;
  hoursFrom: From;
  stayMinutes: number;
  about: string[];
  /** Whether it sells food or drink, which settles a few things nobody bothers to put on a website. */
  serves: boolean;
  checklist: Checklist;
}

export interface Pick { placeId: string; date: string; start: string }

/** The half of the ticket everyone sees. */
export interface Ticket {
  placeId: string;
  date: string;
  start: string;
  minutes: number;
  when: string;
  time: string;
  name: string;
  what: string;
  address: string;
  price: string;
  site: string;
  siteName: string;
  facts: { label: string; tag: string; text: string }[];
}

export interface Change { text: string; placeChanged: boolean; timeChanged: boolean }

export interface Friend {
  id: string;
  planId: string;
  name: string;
  from: Spot;
  colour: number;
  starter: boolean;
  answered: boolean;
  out: boolean;
}

/** Everything one phone is allowed to know. */
export interface PhoneView {
  plan: {
    id: string;
    what: string;
    where: string;
    days: { date: string; day: string; label: string }[];
    currency: Currency;
    status: Status;
    friends: { name: string; colour: number; answered: boolean; out: boolean; starter: boolean }[];
    /** Public progress. Only ever about places, never about people. */
    progress: { stage: "looking" | "voting" | "settling"; places: { name: string; site: string; read: boolean; done: boolean }[] } | null;
    ticket: Ticket | null;
    change: Change | null;
    tooFew: boolean;
    problem: string | null;
    /** Nobody is paying for this plan any more, so the starter is asked for their own OpenAI key. */
    needsKey: boolean;
  };
  me: {
    name: string;
    colour: number;
    starter: boolean;
    answered: boolean;
    out: boolean;
    answers: Answers | null;
    why: string[];
    /** What this friend's own agent has been doing for them. */
    activity: string[];
    /** How this friend's own agent voted. Nobody else can see it. */
    ballot: { place: string; vote: "works" | "check" | "no"; why: string }[];
    ask: { id: string; question: string } | null;
  } | null;
  /** Lets each phone add "plan shown" to the same Sentry trace. */
  trace: { sentryTrace: string; baggage: string } | null;
}

/** What the public copy is still giving away. */
export interface Free { left: number; of: number; until: string }
