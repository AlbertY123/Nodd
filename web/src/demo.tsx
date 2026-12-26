/** For filming only: four real copies of the app, each signed in as a different made-up friend. */
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { keyFor, planPath } from "./api.ts";
import "./styles.css";

const SEATS = ["mina", "theo", "jonah", "bex"];
const WIDTH = 390;
const HEIGHT = 800;

function Demo() {
  // `run` forces fresh phones even when the address hasn't changed.
  const [run, setRun] = useState(0);
  const [planId, setPlanId] = useState<string | null>(null);
  const [prepared, setPrepared] = useState(false);
  const [scale, setScale] = useState(1);
  const [problem, setProblem] = useState<string | null>(null);
  const row = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const fit = () => setScale(Math.min((innerWidth - 120) / (4 * (WIDTH + 24)), (innerHeight - 120) / (HEIGHT + 24), 1));
    const hear = (e: MessageEvent) => {
      if (e.origin === location.origin && e.data?.nodd === "link") setPlanId(e.data.planId);
    };
    fit();
    addEventListener("resize", fit);
    addEventListener("message", hear);
    return () => {
      removeEventListener("resize", fit);
      removeEventListener("message", hear);
    };
  }, []);

  const fresh = () => {
    setPlanId(null);
    setPrepared(false);
    setRun((r) => r + 1);
  };
  const skipTo = async (group: "ready" | "stuck") => {
    const response = await fetch("/api/demo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ group }) });
    if (!response.ok) return setProblem(((await response.json()) as { error: string }).error);
    setProblem(null);
    const made = (await response.json()) as { planId: string; phones: { seat: string; token: string }[] };
    for (const phone of made.phones) localStorage.setItem(keyFor(made.planId, phone.seat), phone.token);
    setPlanId(made.planId);
    setPrepared(true);
    setRun((r) => r + 1);
  };

  return (
    <>
      <div className="phones" ref={row}>
        {SEATS.map((seat, i) => {
          // Phone one starts the plan itself, so its address only matters when we skip ahead.
          const src = i === 0 && !prepared ? `/?seat=${seat}` : planId ? `${planPath(planId)}?seat=${seat}` : null;
          return (
            <figure key={seat} style={{ width: (WIDTH + 24) * scale }}>
              <div className="phone" style={{ height: (HEIGHT + 24) * scale }}>
                {src
                  ? <iframe key={`${run}-${src}`} title={`${seat}'s phone`} src={src} allow="clipboard-write" style={{ width: WIDTH, height: HEIGHT, transform: `scale(${scale})`, margin: 12 * scale }} />
                  : <p>Waiting for Mina's link</p>}
              </div>
              <figcaption>{seat[0]!.toUpperCase() + seat.slice(1)}</figcaption>
            </figure>
          );
        })}
      </div>
      <nav>
        <button onClick={fresh}>Start again</button>
        <button onClick={() => skipTo("ready")}>Skip to everyone answered</button>
        <button onClick={() => skipTo("stuck")}>A group with no plan</button>
        {problem && <p role="alert">{problem}</p>}
      </nav>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
