import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Free, PhoneView, Rule, Spot } from "../../server/types.ts";
import { api, planPath, seat, ServerSaidNo, useLivePlan } from "./api.ts";
import { Face, Logo, OnlyYou, Sheet } from "./bits.tsx";
import { calendarFile, chatText } from "./share.ts";
import { DayPicker, SpendSlider, TimePainter, WhereInput } from "./inputs.tsx";

export function App() {
  const [planId, setPlanId] = useState(() => /^\/p\/([\w-]+)/.exec(location.pathname)?.[1] ?? null);
  const [justStarted, setJustStarted] = useState(false);
  if (!planId)
    return (
      <Start
        onStarted={(id) => {
          history.pushState(null, "", planPath(id) + location.search);
          // Lets the four-phone page pass the link to the other three phones, as a group chat would.
          if (window.parent !== window) window.parent.postMessage({ nodd: "link", planId: id }, location.origin);
          setJustStarted(true);
          setPlanId(id);
        }}
      />
    );
  return <Plan planId={planId} justStarted={justStarted} />;
}

function Message({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <main className="screen">
      <header><Logo /></header>
      <h1>{title}</h1>
      <p className="lead">{text}</p>
      {children}
    </main>
  );
}

/** Runs one server action at a time and keeps its error message. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsKey, setNeedsKey] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ServerSaidNo && e.needsKey) setNeedsKey(true);
    } finally {
      setBusy(false);
    }
  };
  return { busy, run, needsKey, error: error && <p className="error" role="alert">{error}</p> };
}

const daysInWords = (days: PhoneView["plan"]["days"]) => {
  const names = days.map((d) => `${d.day.slice(0, 3)} ${d.label}`);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
};

// ---------- 1. start ----------

const IDEAS = ["Dinner", "Mini golf", "A gig", "Something outdoors"];

/** Only on the public copy, where one person is paying for everybody's plans. */
function FreeNote({ free }: { free: Free }) {
  const until = new Date(Date.parse(free.until) - 24 * 60 * 60 * 1000).toLocaleDateString("en-AU", { day: "numeric", month: "long", timeZone: "UTC" });
  return (
    <div className="free">
      <p><b>Nodd is free until {until}.</b> I'm paying for the searches. {free.left} of {free.of} free plans left.</p>
      <div role="meter" aria-label="Free plans left" aria-valuemin={0} aria-valuemax={free.of} aria-valuenow={free.left}><i style={{ width: `${(free.left / free.of) * 100}%` }} /></div>
    </div>
  );
}

function KeyInput({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  return (
    <div className="own-key">
      <label htmlFor="own-key">Your OpenAI key</label>
      <input id="own-key" type="password" value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="sk-..." autoComplete="off" spellCheck={false} maxLength={300} />
      <p className="quiet">A plan costs about 10 cents. <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">Make a key</a> just for this and give it a small limit. It's only used for this plan, and deleted with it.</p>
    </div>
  );
}

function Start({ onStarted }: { onStarted: (planId: string) => void }) {
  const [what, setWhat] = useState("");
  const [where, setWhere] = useState<Spot | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const [free, setFree] = useState<Free | null>(null);
  const [key, setKey] = useState("");
  const { busy, run, error, needsKey } = useAction();
  useEffect(() => void api.free().then(setFree, () => {}), []);
  const askForKey = needsKey || free?.left === 0;
  return (
    <main className="screen">
      <header><Logo /></header>
      <h1>Get the group chat to agree.</h1>
      <p className="lead">Everyone says what works for them in private. Nodd finds one real plan you can all make.</p>
      <div>
        <label htmlFor="what">What are you up for?</label>
        <input id="what" value={what} onChange={(e) => setWhat(e.target.value)} maxLength={120} placeholder="Ramen, bowling, a picnic..." autoComplete="off" />
        <div className="ideas">{IDEAS.map((idea) => <button key={idea} type="button" onClick={() => setWhat(idea)}>{idea}</button>)}</div>
      </div>
      <WhereInput label="Around where?" placeholder="Any suburb or city" value={where} onChange={setWhere} />
      <div>
        <p className="label">Which days could work? <span className="quiet">Up to four</span></p>
        <DayPicker value={days} onChange={setDays} />
      </div>
      {askForKey && !needsKey && <p className="lead">The free plans have run out. You can still use Nodd with your own OpenAI key.</p>}
      {askForKey && <KeyInput value={key} onChange={setKey} />}
      <footer>
        {error}
        <button className="main" disabled={what.trim().length < 2 || !where || !days.length || busy || (free?.left === 0 && !key)} onClick={() => run(async () => onStarted((await api.create(what, where!, days, askForKey ? key : "")).planId))}>
          Start a plan
        </button>
        {free && free.left > 0 && <FreeNote free={free} />}
      </footer>
    </main>
  );
}

// ---------- one plan ----------

function Plan({ planId, justStarted }: { planId: string; justStarted: boolean }) {
  const [version, setVersion] = useState(0);
  const [shared, setShared] = useState(!justStarted);
  const { view, missing } = useLivePlan(planId, version);

  if (missing) return <Message title="We can't find that plan." text="Check the link in your group chat." />;
  if (!view) return <main className="screen" />;
  const { plan, me } = view;

  if (!shared) return <Share planId={planId} view={view} onDone={() => setShared(true)} />;
  if (!me) {
    if (plan.status !== "asking") return <Message title="This one's sorted." text="The plan was made before you joined." />;
    return <Join planId={planId} view={view} onJoined={() => setVersion((v) => v + 1)} />;
  }
  if (me.out) return <Message title="You're out of this one." text="We've told the others, and Nodd is sorting the plan without you." />;
  if (plan.status === "working") return <Working planId={planId} view={view} />;
  if (plan.status === "on") return <Ticket planId={planId} view={view} />;
  if (plan.status === "none") return <NoPlan planId={planId} view={view} />;
  if (!me.answered) return <Questions key={plan.days[0]!.date} planId={planId} view={view} />;
  return <Waiting planId={planId} view={view} />;
}

function CopyLink({ planId, about }: { planId: string; about: string }) {
  const link = location.origin + planPath(planId);
  // Opens the phone's own share menu. Closing it without picking anyone isn't an error.
  const share = () => navigator.share({ title: "Nodd", text: `${about}? Say what works for you:`, url: link }).catch(() => {});
  return (
    <>
      <div className="copy">
        <span id="share-link">{link.replace(/^https?:\/\//, "")}</span>
        <CopyButton text={link} label="Copy" />
      </div>
      {!seat && "share" in navigator && <button className="second" onClick={share}>Share the link</button>}
    </>
  );
}
function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = async () => {
    setCopied(await navigator.clipboard.writeText(text).then(() => "yes" as const, () => "no" as const));
    setTimeout(() => setCopied(null), 2500);
  };
  return <button className={className} onClick={copy}>{copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : label}</button>;
}

function Share({ planId, view, onDone }: { planId: string; view: PhoneView; onDone: () => void }) {
  return (
    <main className="screen">
      <header><Logo /></header>
      <h1>Drop this in the group chat.</h1>
      <p className="lead">{view.plan.what}, around {view.plan.where}. Your friends open the link. There's nothing to install.</p>
      <CopyLink planId={planId} about={`${view.plan.what}, around ${view.plan.where}`} />
      <footer><button className="main" onClick={onDone}>Now answer yours</button></footer>
    </main>
  );
}

// ---------- 2. join ----------

function Join({ planId, view, onJoined }: { planId: string; view: PhoneView; onJoined: () => void }) {
  const [name, setName] = useState(seat ? seat[0]!.toUpperCase() + seat.slice(1) : "");
  const [from, setFrom] = useState<Spot | null>(null);
  const { busy, run, error } = useAction();
  const starter = view.plan.friends.find((f) => f.starter)?.name;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!from) return;
    run(async () => {
      await api.join(planId, name, from);
      onJoined();
    });
  };
  return (
    <main className="screen">
      <header><Logo /></header>
      <form onSubmit={submit}>
        <h1>{view.plan.what}, around {view.plan.where}.</h1>
        <p className="lead">{starter ? `${starter} started this for ${daysInWords(view.plan.days)}. ` : ""}Say what works for you. Nobody else sees your answers.</p>
        <label>Your first name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={20} autoComplete="given-name" /></label>
        <WhereInput label="Where you're coming from" placeholder="Your suburb" value={from} onChange={setFrom} />
        <footer>
          {error}
          <button className="main" disabled={!name.trim() || !from || busy}>I'm in</button>
        </footer>
      </form>
    </main>
  );
}

// ---------- 3. your side of it ----------

function Questions({ planId, view }: { planId: string; view: PhoneView }) {
  const before = view.me!.answers;
  const { days, currency } = view.plan;
  const [step, setStep] = useState<"free" | "limits" | "check">("free");
  const [free, setFree] = useState<string[]>(() => (before?.free ?? []).filter((h) => days.some((d) => h.startsWith(d.date))));
  const [spend, setSpend] = useState<number | null>(before ? before.spend : Math.round((currency.max * 0.3) / currency.step) * currency.step);
  const [note, setNote] = useState(before?.note ?? "");
  const [rules, setRules] = useState<Rule[]>([]);
  const { busy, run, error } = useAction();

  const send = () => run(async () => {
    const result = await api.answer(planId, { free, spend, note });
    setRules(result.rules);
    if (result.check) setStep("check");
  });
  return (
    <main className={`screen private c${view.me!.colour}`}>
      <header><OnlyYou /></header>

      {step === "free" && (
        <>
          <h1>When are you free?</h1>
          <p className="lead">Drag over the hours that work.</p>
          <TimePainter days={days} value={free} onChange={setFree} />
          <footer><button className="main" disabled={!free.length} onClick={() => setStep("limits")}>Next</button></footer>
        </>
      )}

      {step === "limits" && (
        <>
          <h1>What works for you?</h1>
          <SpendSlider currency={currency} value={spend} onChange={setSpend} />
          <div>
            <label htmlFor="note">Anything else?</label>
            <textarea id="note" rows={4} maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} placeholder="No seafood, home by 10, and my ex lives in Carlton so not there" />
            <p className="quiet">Say it how you'd say it. The others never see this.</p>
          </div>
          <footer>
            {error}
            <button className="main" disabled={busy} onClick={send}>{busy ? "Reading that..." : note.trim() ? "Next" : "Done"}</button>
            <button className="plain" onClick={() => setStep("free")}>Back</button>
          </footer>
        </>
      )}

      {step === "check" && (
        <>
          <h1>{rules.length ? "Got it. We'll stick to this." : "Got it. Nothing extra to stick to."}</h1>
          <p className="lead">{rules.length ? "Tap to change how firm each one is." : "If we've missed something, go back and say it another way."}</p>
          <ul className="rules">
            {rules.map((r, i) => (
              <li key={r.text}>
                <button className="rule" aria-pressed={r.must} onClick={() => setRules(rules.map((x, j) => (j === i ? { ...x, must: !x.must } : x)))}>
                  <b>{r.text}</b><span>{r.must ? "A must" : "If possible"}</span>
                </button>
                <button className="drop" aria-label={`Remove: ${r.text}`} onClick={() => setRules(rules.filter((_, j) => j !== i))}>×</button>
              </li>
            ))}
          </ul>
          <footer>
            {error}
            <button className="main" disabled={busy} onClick={() => run(() => api.confirm(planId, rules))}>That's right</button>
            <button className="plain" onClick={() => setStep("limits")}>Back</button>
          </footer>
        </>
      )}
    </main>
  );
}

/** The free plans ran out part way through. Everyone's answers are still there, so one key is all it needs. */
function AddKey({ planId, starter }: { planId: string; starter: string | null }) {
  const [key, setKey] = useState("");
  const { busy, run, error } = useAction();
  if (starter) return <p className="quiet">The free searches have run out. {starter} can add their own OpenAI key to finish this plan. Everyone's answers are saved.</p>;
  return (
    <>
      <p>The free searches have run out. Everyone's answers are saved, and your own OpenAI key will finish this plan.</p>
      <KeyInput value={key} onChange={setKey} />
      {error}
      <button className="main" disabled={!key || busy} onClick={() => run(() => api.useKey(planId, key))}>{busy ? "Checking..." : "Use this key"}</button>
    </>
  );
}

// ---------- 4. waiting and working ----------

function Waiting({ planId, view }: { planId: string; view: PhoneView }) {
  const { busy, run, error } = useAction();
  const friends = view.plan.friends.filter((f) => !f.out);
  const answered = friends.filter((f) => f.answered).length;
  const everyone = answered === friends.length && friends.length > 1;
  const starter = friends.find((f) => f.starter)?.name ?? "Whoever sent the link";
  return (
    <main className="screen">
      <header><Logo /></header>
      <h1>{friends.length === 1 ? "You're first in." : everyone ? "Everyone's answered." : `${answered} of ${friends.length} have answered.`}</h1>
      <ul className="people">
        {friends.map((f) => (
          <li key={f.colour}><Face colour={f.colour} awake={f.answered} /><b>{f.name}</b><span>{f.answered ? "Done" : "Still answering"}</span></li>
        ))}
      </ul>
      <footer>
        {view.plan.problem && !view.plan.needsKey && <p className="error" role="alert">{view.plan.problem}</p>}
        {error}
        {view.plan.needsKey ? (
          <AddKey planId={planId} starter={view.me!.starter ? null : starter} />
        ) : view.me!.starter ? (
          <>
            <p className="quiet">{everyone ? "Is that the whole group? Then you're ready." : "Still missing someone? Send the link again."}</p>
            <CopyLink planId={planId} about={`${view.plan.what}, around ${view.plan.where}`} />
            <button className="main" disabled={!everyone || busy} onClick={() => run(() => api.find(planId))}>Find our plan</button>
          </>
        ) : (
          <p className="quiet">{everyone ? `${starter} can start the search now.` : `${starter} starts the search once everyone's in.`} Keep this page open.</p>
        )}
      </footer>
    </main>
  );
}

const siteName = (url: string) => new URL(url).hostname.replace(/^www\./, "");

/** This friend's own agent's votes. Every phone's is different, and no phone shows anyone else's. */
function Ballot({ votes }: { votes: NonNullable<PhoneView["me"]>["ballot"] }) {
  return (
    <ul className="ballot">
      {votes.map((b) => (
        <li key={b.place} className={b.vote}>
          <i role="img" aria-label={{ works: "Yes", check: "Would ask you first", no: "No" }[b.vote]}>{{ works: "✓", check: "?", no: "✕" }[b.vote]}</i>
          <b>{b.place}</b>
          <span>{b.why}</span>
        </li>
      ))}
    </ul>
  );
}

/** The top half is the same on every phone and mustn't hint at who is holding things up. The coloured half is this friend's own. */
function Working({ planId, view }: { planId: string; view: PhoneView }) {
  const { busy, run, error } = useAction();
  const { progress, friends } = view.plan;
  const { ask, activity, ballot } = view.me!;
  const stage = progress?.stage ?? "looking";

  if (ask)
    return (
      <main className={`screen private ask c${view.me!.colour}`}>
        <header><OnlyYou /></header>
        <h1 role="alert">{ask.question}</h1>
        <p className="lead">Either answer is fine. The others won't know we asked.</p>
        <footer>
          {error}
          <button className="main" disabled={busy} onClick={() => run(() => api.ask(planId, ask.id, true))}>Yeah, that's fine</button>
          <button className="second" disabled={busy} onClick={() => run(() => api.ask(planId, ask.id, false))}>No, keep looking</button>
        </footer>
      </main>
    );
  return (
    <main className="screen working">
      <header><Logo /></header>
      <div className="nodding">{friends.filter((f) => !f.out).map((f) => <Face key={f.colour} colour={f.colour} />)}</div>
      <h1 role="status">{stage === "looking" ? `Looking around ${view.plan.where}` : stage === "voting" ? "Everyone's agent is voting" : "Settling on one for everyone"}</h1>
      <p className="lead">{stage === "looking" ? "Reading real places' own websites for hours and prices." : stage === "voting" ? "Each one checks every place against what its friend said." : "Only places nobody ruled out are left. Nobody sees who voted for what."}</p>
      {stage === "looking" && !!progress?.places.length && (
        <ul className="places">
          {progress.places.map((p) => (
            <li key={p.site} className={p.done ? "done" : p.read ? "read" : "reading"}>
              <b>{p.name}</b>
              <span>{p.done ? `Shortlisted from ${siteName(p.site)}` : p.read ? `Read ${siteName(p.site)}` : `Reading ${siteName(p.site)}`}</span>
            </li>
          ))}
        </ul>
      )}
      {ballot.length > 0 && (
        <section className={`mine c${view.me!.colour}`}>
          <OnlyYou />
          <h2>How your agent voted</h2>
          <Ballot votes={ballot} />
          {activity.length > 0 && <p>{activity.at(-1)}</p>}
        </section>
      )}
    </main>
  );
}

// ---------- 5. the plan ----------

function Ticket({ planId, view }: { planId: string; view: PhoneView }) {
  const [sheet, setSheet] = useState<"changed" | "facts" | "votes" | null>(null);
  const [said, setSaid] = useState("");
  const [fine, setFine] = useState(false);
  const [soundsOut, setSoundsOut] = useState(false);
  const { busy, run, error } = useAction();
  const { ticket, change } = view.plan;
  if (!ticket) return null;
  const tell = (what: "cant-make-it" | "closed" | "words", words?: string) => run(async () => {
    const result = await api.changed(planId, what, words);
    if (result === "sounds-out") return setSoundsOut(true); // Never takes someone out on a guess.
    setFine(result === "fine");
    setSaid("");
    setSheet(null);
  });
  return (
    <main className="screen plan">
      <header><Logo /></header>
      {view.plan.problem && <p className="error" role="alert">{view.plan.problem}</p>}
      {fine ? <p className="change" role="status">That still works with this plan. We haven't bothered the others.</p> : change && <p className="change" role="status">{change.text}</p>}
      <article className={`ticket c${view.me!.colour}`}>
        <section className="shared">
          <p className="its-on">It's on.</p>
          <p className="when">{ticket.when}, {ticket.time}{change?.timeChanged && <em>New time</em>}</p>
          <h1>{ticket.name}</h1>
          <p>{ticket.what}. {ticket.address}{change?.placeChanged && <em>New place</em>}</p>
          <p className="each">{ticket.price}</p>
          <p><a href={ticket.site} target="_blank" rel="noreferrer">{ticket.siteName}</a></p>
        </section>
        <section className="stub">
          <OnlyYou />
          <ul>{view.me!.why.map((n) => <li key={n}>{n}</li>)}</ul>
          {view.me!.ballot.length > 0 && <button className="look" onClick={() => setSheet("votes")}>See how your agent voted</button>}
        </section>
      </article>
      <footer>
        <div className="pair">
          <a className="second" href={calendarFile(ticket)} download="nodd-plan.ics">Add to calendar</a>
          <CopyButton className="second" text={chatText(ticket)} label="Copy for the chat" />
        </div>
        <button className="plain" onClick={() => setSheet("changed")}>Something's changed</button>
        <button className="plain" onClick={() => setSheet("facts")}>Where this comes from</button>
      </footer>
      {sheet === "changed" && (
        <Sheet title="What's changed?" onClose={() => setSheet(null)}>
          <label>
            <span className="only-you">Tell Nodd. The others won't see this.</span>
            <textarea rows={2} maxLength={300} value={said} onChange={(e) => { setSaid(e.target.value); setSoundsOut(false); }} placeholder="Can only get there by 8 now" />
          </label>
          {soundsOut && <p role="alert"><b>Sounds like you can't come at all.</b> If that's right, tap "I can't make it". Nothing's changed yet.</p>}
          <button className="main" disabled={busy || !said.trim()} onClick={() => tell("words", said)}>{busy ? "Checking..." : "See if it still works"}</button>
          <div className="pair">
            <button className="second" disabled={busy} onClick={() => tell("cant-make-it")}>I can't make it</button>
            <button className="second" disabled={busy} onClick={() => tell("closed")}>It's closed</button>
          </div>
          {error}
        </Sheet>
      )}
      {sheet === "votes" && (
        <Sheet title="How your agent voted" onClose={() => setSheet(null)}>
          <p className="only-you">Only you see this. The others can't see how it voted, and neither can the planner.</p>
          <Ballot votes={view.me!.ballot} />
        </Sheet>
      )}
      {sheet === "facts" && (
        <Sheet title="Where this comes from" onClose={() => setSheet(null)}>
          <dl>
            {ticket.facts.map((f) => <div key={f.label}><dt>{f.label} <span className="tag">{f.tag}</span></dt><dd>{f.text}</dd></div>)}
          </dl>
          <p>From <a href={ticket.site} target="_blank" rel="noreferrer">{ticket.siteName}</a>. Nodd hasn't booked anything.</p>
        </Sheet>
      )}
    </main>
  );
}

function NoPlan({ planId, view }: { planId: string; view: PhoneView }) {
  const [days, setDays] = useState<string[]>([]);
  const { busy, run, error } = useAction();
  if (view.plan.tooFew) return <Message title="Just you left." text="Everyone else has dropped out, so there's no plan this time." />;
  return (
    <main className="screen">
      <header><Logo /></header>
      <h1>Nothing works for everyone on those days.</h1>
      <p className="lead">We'd rather say so than pick something that doesn't suit someone. Try some other days?</p>
      <DayPicker value={days} onChange={setDays} />
      {view.me!.ballot.length > 0 && (
        <section className={`mine c${view.me!.colour}`}>
          <OnlyYou />
          <h2>How your agent voted</h2>
          <Ballot votes={view.me!.ballot} />
        </section>
      )}
      <footer>
        {error}
        <button className="main" disabled={busy || !days.length} onClick={() => run(() => api.newDays(planId, days))}>Ask everyone again</button>
      </footer>
    </main>
  );
}
