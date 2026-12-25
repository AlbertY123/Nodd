import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
/** Before and after versions are told apart in Sentry by this. */
export const RELEASE = `nodd@${version}`;
export const SENTRY_ENVIRONMENT = process.env.NODD_ENVIRONMENT ?? "demo";
/** Only turn on when every person in the app is made up. Off means Sentry gets no names, notes or messages. */
export const RECORD_WORDS = process.env.NODD_MADE_UP_PEOPLE === "1";
export const MODEL = process.env.NODD_MODEL ?? "gpt-6-luna";
