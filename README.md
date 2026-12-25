# Nodd

Nodd turns a dead group chat into a plan everyone can actually make.

Each friend privately says when they're free, what they can spend and anything else that matters, in their own words. Their own agent works out one real plan with the others, without telling the group who's broke or who's being difficult.

Made for the DEV x Sentry Agent Tracing Challenge.

## Run it

You need [Node 24](https://nodejs.org) or later, Google Chrome, and an OpenAI API key.

```
npm install
cp .env.example .env     # then paste your key into .env
npm run build
npm start                # http://localhost:4600
```

- `npm run demo` is for made-up people only. It lets Sentry keep the agents' words, so the traces can be read. The page at `/demo` shows four phones side by side.
- `npm run wifi` lets other phones on your Wi-Fi open it.
- `npm test` runs the tests. They don't use the internet or your keys.
- `npm run groups` runs 30 made-up groups in six cities, for comparing versions in Sentry. It uses your OpenAI key and stops itself at $1 of model use.

A Tavily key makes the web search faster but is optional. Sentry is optional too: without its two addresses in `.env`, nothing is sent.

## How it works

1. Each friend's agent adds to one wish list, picked from a fixed list ("step-free access", "vegetarian food"). It has no names on it.
2. The scout finds real places with that list in hand.
3. The agents hold a secret vote on every place. Only places nobody ruled out go any further.
4. The planner picks one place and time, and every agent has to nod to it. If someone only just misses out, their agent asks them privately first.

| Agent | Knows | Does |
|---|---|---|
| One agent per friend | Only that friend's private answers. | Votes, nods, and asks its own person when it isn't sure. |
| Scout | What the group wants, where, which days and the wish list. Nothing about who wants what. | Searches the web and reads places' own websites for hours and prices. |
| Planner | How many voted each way. Never who. | Suggests a place and time, listens, and tries again. |

Plain code keeps the promises: an agent can't wave through something over its person's limit, a plan is only on when every agent has nodded to that exact place and time, and the planner can't give up while there's something left to try. If nothing works, Nodd says so.

Nodd never books, pays for or messages anything.

## What Sentry sees

One trace runs from the tap on "Find our plan" to the answer appearing on the phones. It covers every agent, model call, tool call, web request and database query in between.

Some fields are Nodd's own:

| Field | Meaning |
|---|---|
| `nodd.outcome` | How it ended |
| `nodd.rounds` | How many suggestions it took |
| `nodd.result` | How the secret vote fell, place by place, with no names |
| `nodd.private_slips` | How many private things reached the planner that it could pin on someone |
| `nodd.exact_budgets_leaked` | How many of those gave away someone's exact limit |
| `nodd.limits_broken` | Private limits the final plan breaks, worked out by plain code |
| `nodd.wrong_nod` | An agent said yes to something its person can't do. Plain code turns it into a question |
| `nodd.read_with` | Whether a page needed a real browser or could be read straight away |
| `nodd.a_plan_looked_possible` | Some place and time fitted everyone's hours and money |

With real people, names, notes and messages are left out of Sentry. Keys are never sent.

## What's real and what isn't

- Places come from the web. Prices and hours say whether they came from the place's own site, from a web search, or are an estimate. Check before you go.
- Trip times are estimated from distance.
- Place lookup uses [Photon](https://photon.komoot.io), with data from [OpenStreetMap](https://www.openstreetmap.org/copyright).
- The people in the demo and the test groups are made up.
