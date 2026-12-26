```
                       888          888
                       888         888
                       888         888
88888b.   .d88b.   .d88888    .d88888
888 "88b d88""88b d88" 888   d88" 888
888  888 888  888 888  888  888  888
888  888 Y88..88P Y88b 888  Y88b 888
888  888  "Y88P"   "Y88888  "Y88888
```

**Nodd gets a group of friends to agree on a plan.** Everyone answers a few questions in private on their own phone. Then a few AI agents find one real place and time that works for all of them, without telling the group who's broke or who can't stand spicy food.

![Four phones showing the same dinner plan. The top half of each ticket is identical and the coloured half is different on every phone](docs/four-phones.png)

*Everyone gets the same plan. The coloured half only shows on your own phone.*

I built it for the [DEV x Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02). I thought it was finished, then the traces showed me five problems I'd missed. They're [listed below](#what-the-traces-showed), and you can also [see everything I changed](https://github.com/AlbertY123/Nodd/compare/v0.5.0...v1.2.1).

## Try it

You need [Node 24](https://nodejs.org) or newer, Google Chrome and an OpenAI API key.

```sh
git clone https://github.com/AlbertY123/Nodd.git
cd Nodd
npm install
cp .env.example .env      # put your OpenAI key in here
npm run build
npm run demo
```

Open http://localhost:4600/demo and you'll see four phones side by side, one for each of four made-up friends. Press **Skip to everyone answered**, then **Find our plan** on the first phone. The friends are made up, but the places it finds are real.

One search uses about 1 cent of GPT-6 Luna. Web searches are extra, unless you add a free [Tavily](https://tavily.com) key.

| Command | What it does |
|---|---|
| `npm run demo` | For made-up people only. Prompts and answers go to Sentry, so you can read them in the traces |
| `npm start` | For real people. Names, notes, prompts and answers stay out of Sentry |
| `npm run wifi` | Same as `npm start`, but other phones on your Wi-Fi can join |
| `npm test` | 32 tests. They don't need a key or the internet |
| `npm run groups` | Runs 30 made-up groups, to compare one version with another in Sentry. Add `-- fresh` for the 12 groups I used below. It stops itself at $1 of model use |

Sentry is optional. If you leave its two DSNs out of `.env`, nothing gets sent.

## How it works

1. **The scout** searches the web and picks up to ten places.
2. **The readers** open those places' websites, one reader per place, all at the same time. They save the opening hours, prices and things like vegetarian food or step-free access. The first six to finish go to a vote.
3. **Everyone's own agent** votes on each place in secret: yes, no, or "I'd have to check with my person".
4. **The planner** takes the places nobody said no to and suggests one, with a time. If someone's agent isn't sure, that person gets a private question on their phone. The plan only goes ahead when every agent has said yes.

If nothing works for everyone, Nodd says so. It never books, pays for or messages anything.

![Four phones during the vote. Each one lists the same six places, with only its own agent's votes and reasons](docs/secret-vote.png)

*Each phone only shows how its own agent voted.*

| Agent | What it's given | What it isn't given |
|---|---|---|
| Scout | What the group wants, where, and which days | Anything someone said in private |
| Reader | The same, plus one place's website | Anything someone said in private |
| Your agent | Your answers | Anyone else's answers |
| Planner | The places that are left, and how many agents said yes, nearly or no | Who said it, or why |

Models don't always do what the prompt tells them, so the important rules are ordinary code:

- If your agent says yes to something over your budget, the code changes its vote.
- The planner can't announce a plan until every agent has said yes to that exact place and time.
- The planner can't give up while there's still a place it hasn't tried.
- A place can't be saved unless its website was opened first.
- Agents can't open anything that isn't on the public internet.

There's no agent framework. An agent is a loop of about 60 lines in [`server/model.ts`](server/model.ts): call the model, run the tools it asks for, send back the results, repeat.

## How it's traced

One search is one trace, from the tap on "Find our plan" to the plan showing up on all four phones. This is a real one, with 278 spans. I've left out the database queries and web requests:

```
Tap: Find our plan                               24.45 s   browser
└─ POST /api/plans/:id/find                                server
   └─ Make a plan                                24.38 s
      ├─ invoke_agent Scout                      10.54 s
      ├─ invoke_agent Reader                     12.06 s   ten of these, side by side
      │  ├─ execute_tool open_page                6.26 s
      │  ├─ chat gpt-6-luna                       1.45 s
      │  └─ execute_tool save_place               4.34 s
      ├─ Secret vote on 6 places                  2.14 s
      │  ├─ invoke_agent Mina's agent             1.36 s
      │  ├─ invoke_agent Theo's agent             2.11 s
      │  ├─ invoke_agent Jonah's agent            1.97 s
      │  └─ invoke_agent Bex's agent              1.45 s
      ├─ invoke_agent Planner                     2.65 s
      │  ├─ execute_tool ask_everyone             1.39 s
      │  └─ execute_tool announce_plan
      └─ Answer shown on a phone                           browser, one for each phone
```

![The same search in Sentry's agent view. The scout runs first, then ten readers side by side, then four agents vote, then the planner](docs/one-search-in-sentry.png)

Sentry's OpenAI integration records the model calls. The agent and tool spans are mine, in [`server/trace.ts`](server/trace.ts), and use Sentry's `gen_ai` names so they show up in its agent views. The phones get the plan over a WebSocket, so the server sends the trace headers with it and each phone carries on the same trace.

I also save a few things Sentry can't know by itself:

| Attribute | What it tells me |
|---|---|
| `nodd.outcome` | Whether the group got a plan. A search that finds nothing doesn't crash, so it wouldn't show up as an error |
| `nodd.a_plan_looked_possible` | Whether any place fitted everyone's hours and budget. If this is true and there was no plan, something's probably wrong |
| `nodd.limits_broken` | How many budgets or free times the final plan breaks. It should always be 0 |
| `nodd.wrong_nod` | An agent said yes to something its person can't do |
| `nodd.private_searches` | How many web searches mentioned something a friend had only told their agent |
| `nodd.quiet_asks` | How many private questions people got |

## What the traces showed

I made up 12 groups of four in 12 cities and ran them on 0.5.0, the version I thought was finished, and again on 1.1.0.

| All 12 groups | 0.5.0 | 1.1.0 |
|---|---|---|
| Typical search (p50) | 59.7 s | **22.7 s** |
| Slow search (p95) | 98 s | **71 s** |
| Input tokens | 2.72M | **0.72M** |
| Input tokens per model call | 7.4K | **2.2K** |

These are the five problems:

| Problem | What I changed | Before → after |
|---|---|---|
| The scout used 93% of the input tokens. Every page it opened stayed in its context and got sent again on every call | Each place gets its own reader with an empty context ([`scout.ts`](server/agents/scout.ts)) | 2.72M → 0.72M input tokens |
| The planner kept picking places the server had already crossed off, because nobody told it | It gets the same list as the server ([`planner.ts`](server/agents/planner.ts)) | 15.8% of calls failed → 0% |
| Up to ten agents kept trying a website that had already blocked one of them | They share the first answer, and stop if it's a no ([`plan.ts`](server/plan.ts)) | 39 requests → 2 |
| A reader saved a bar when it couldn't open the bar's website | The website is opened before the model is called. If that fails, the reader stops ([`scout.ts`](server/agents/scout.ts)) | 13 of 72 places unread → 0 |
| The model misspelled place IDs. One had a Cyrillic "і" in it | The tool's schema lists the only IDs it can use ([`planner.ts`](server/agents/planner.ts)) | 12 of 232 IDs wrong → 0 |

The website and ID numbers come from other test runs, because that's where I found those two. The time and tokens for each group are in [`data/runs`](data/runs).

## Where things are

```
server/
  agents/        the scout and readers, each friend's agent, and the planner
  plan.ts        one search from start to finish
  check.ts       the rules that don't use a model
  model.ts       the agent loop
  trace.ts       agent, tool and database spans
  web.ts         web search, and opening pages safely
web/             the phone app, and the page with four phones
tools/           the made-up test groups
test/            tests, with a scripted model instead of a real one
```

It's TypeScript the whole way through: Node, Hono and SQLite on the server, React on the phones.

## What it can't do yet

- It doesn't always find a plan. 0.5.0 found one for 8 of the 12 groups, and later versions found between 8 and 11.
- Some searches are still slow. The slowest in my last full run was 98 seconds.
- Prices and opening hours come from the web and can be wrong. **Where this comes from** on each plan shows which ones are estimates. Check before you go.
- Travel times are estimated from distance.
- It runs on one computer. I haven't set it up for hosting.

Places are looked up with [Photon](https://photon.komoot.io), using data from [OpenStreetMap](https://www.openstreetmap.org/copyright).

The code is under the [MIT licence](LICENSE).
