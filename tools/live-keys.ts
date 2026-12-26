/** Sends the keys for the public copy to Cloudflare, which stores them where they can't be read back. Prints their names and nothing else. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

// Read from the files themselves. A key set elsewhere on this computer would otherwise quietly win.
const read = (file: string) => parseEnv(readFileSync(file, "utf8"));
const everyday = read(".env");
const live = read(".env.live");

if (!live.OPENAI_API_KEY) {
  console.error("Paste the public copy's own OpenAI key into .env.live first.");
  process.exit(1);
}
if (live.OPENAI_API_KEY === everyday.OPENAI_API_KEY) {
  console.error("That's your everyday OpenAI key. The public copy needs its own, with its own limit.");
  process.exit(1);
}
// The public copy only talks to Sentry if its addresses are put in .env.live on purpose, so real people's plans aren't traced by accident.
const wanted = { OPENAI_API_KEY: live.OPENAI_API_KEY, TAVILY_API_KEY: live.TAVILY_API_KEY || everyday.TAVILY_API_KEY, SENTRY_DSN: live.SENTRY_DSN, SENTRY_BROWSER_DSN: live.SENTRY_BROWSER_DSN };
const keys = Object.fromEntries(Object.entries(wanted).filter(([, value]) => value));

const { status } = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "secret", "bulk"], { input: JSON.stringify(keys), stdio: ["pipe", "inherit", "inherit"] });
console.log(status === 0 ? `Sent: ${Object.keys(keys).join(", ")}` : "Cloudflare didn't take them. The message above says why.");
process.exit(status ?? 1);
