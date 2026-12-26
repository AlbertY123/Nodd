import { useEffect, useState } from "react";
import type { Free, PhoneView, Rule, Spot } from "../../server/types.ts";
import { endTap, traceShown, traceTap } from "./sentry.ts";

/** The four-phone page gives each copy of the app its own seat, so four friends can share one browser. */
export const seat = new URLSearchParams(location.search).get("seat");
export const keyFor = (planId: string, who: string | null) => `nodd:${planId}:${who ?? "me"}`;
export const planPath = (planId: string) => `/p/${planId}`;

const token = (planId: string) => localStorage.getItem(keyFor(planId, seat));

/** `needsKey` means the free plans have run out, and their own OpenAI key would fix it. */
export class ServerSaidNo extends Error {
  needsKey: boolean;
  constructor(message: string, needsKey: boolean) {
    super(message);
    this.needsKey = needsKey;
  }
}

async function call<T>(method: string, path: string, planId?: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const mine = planId ? token(planId) : null;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { ...(body ? { "content-type": "application/json" } : {}), ...(mine ? { "x-nodd-friend": mine } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new Error("No connection. Check your internet and try again.");
  }
  const data = await response.json();
  if (!response.ok) throw new ServerSaidNo(data.error ?? "Something went wrong. Try again.", data.needsKey === true);
  return data as T;
}

export const api = {
  where: (query: string, signal: AbortSignal) => call<{ spots: Spot[] }>("POST", "/where", undefined, { query }, signal),
  free: () => call<Free | null>("GET", "/free"),
  useKey: (planId: string, key: string) => call("POST", `/plans/${planId}/key`, planId, { key }),
  async create(what: string, where: Spot, days: string[], key: string) {
    const made = await call<{ planId: string; starterKey: string }>("POST", "/plans", undefined, { what, where, days, ...(key ? { key } : {}) });
    localStorage.setItem(`${keyFor(made.planId, seat)}:starter`, made.starterKey);
    return made;
  },
  async join(planId: string, name: string, from: Spot) {
    const made = await call<{ token: string }>("POST", `/plans/${planId}/join`, planId, {
      name,
      from,
      starterKey: localStorage.getItem(`${keyFor(planId, seat)}:starter`) ?? undefined,
    });
    localStorage.setItem(keyFor(planId, seat), made.token);
  },
  answer: (planId: string, answers: { free: string[]; spend: number | null; note: string }) => call<{ rules: Rule[]; check: boolean }>("PUT", `/plans/${planId}/answers`, planId, answers),
  confirm: (planId: string, rules: Rule[]) => call("POST", `/plans/${planId}/confirm`, planId, { rules }),
  find: (planId: string) => traceTap(planId, "Find our plan", () => call("POST", `/plans/${planId}/find`, planId, {})),
  ask: (planId: string, askId: string, yes: boolean) => call("POST", `/plans/${planId}/ask`, planId, { askId, yes }),
  async changed(planId: string, what: "cant-make-it" | "closed" | "words", words?: string) {
    const { result } = await traceTap(planId, "Something's changed", () => call<{ result: "out" | "sounds-out" | "fine" | "replan" }>("POST", `/plans/${planId}/changed`, planId, { what, words }));
    if (result === "fine" || result === "sounds-out") endTap();
    return result;
  },
  newDays: (planId: string, days: string[]) => call("POST", `/plans/${planId}/new-days`, planId, { days }),
};

/** Keeps this phone in step with the group. `version` changes after joining, to sign in as that friend. */
export function useLivePlan(planId: string, version: number) {
  const [view, setView] = useState<PhoneView | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout>;
    let stopped = false;
    let heard = false;
    let failures = 0;
    const hello = () => socket!.send(JSON.stringify({ planId, token: token(planId) }));
    const connect = () => {
      socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/live/${planId}`);
      socket.onopen = hello;
      socket.onmessage = (event) => {
        heard = true;
        failures = 0;
        setView(JSON.parse(event.data));
      };
      socket.onclose = () => {
        if (stopped) return;
        failures += 1;
        if (!heard && failures >= 3) return setMissing(true);
        retry = setTimeout(connect, Math.min(500 * failures, 4000));
      };
    };
    // A locked phone can lose its connection without noticing. Ask again whenever someone comes back to the page.
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      if (socket?.readyState === WebSocket.OPEN) hello();
      else if (socket?.readyState !== WebSocket.CONNECTING) {
        clearTimeout(retry);
        connect();
      }
    };
    document.addEventListener("visibilitychange", wake);
    connect();
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", wake);
      clearTimeout(retry);
      socket?.close();
    };
  }, [planId, version]);

  useEffect(() => {
    if (view) traceShown(view);
  }, [view]);

  return { view, missing };
}
