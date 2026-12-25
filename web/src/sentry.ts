import * as Sentry from "@sentry/react";
import type { PhoneView } from "../../server/types.ts";

/** Loads in the background, so a slow or blocked Sentry never holds up the app. */
export async function startSentry() {
  const { dsn, release, environment } = (await (await fetch("/api/config")).json()) as { dsn: string | null; release: string; environment: string };
  if (!dsn) return;
  Sentry.init({
    dsn,
    release,
    environment,
    integrations: [Sentry.browserTracingIntegration({ instrumentPageLoad: false, instrumentNavigation: false })],
    tracesSampleRate: 1,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: { request: false, response: false }, httpBodies: [], urlQueryParams: false },
  });
}

let waiting: { planId: string; span: Sentry.Span } | null = null;

/** The trace starts at the tap, and this first span stays open until the answer is on the screen. */
export function traceTap<T>(planId: string, name: string, work: () => Promise<T>): Promise<T> {
  return Sentry.startNewTrace(() => {
    const span = Sentry.startInactiveSpan({ name: `Tap: ${name}`, op: "ui.action.click", parentSpan: null });
    waiting = { planId, span };
    return Sentry.withActiveSpan(span, work).catch((error) => {
      span.setStatus({ code: 2, message: "internal_error" });
      span.end();
      waiting = null;
      throw error;
    });
  });
}

let lastShown = "";
/** Called after each update is drawn. Adds this phone's "plan shown" to the group's trace. */
export function traceShown(view: PhoneView) {
  const { status } = view.plan;
  if (status === "working" || !view.trace) return;
  const key = view.trace.sentryTrace;
  if (lastShown !== key) {
    lastShown = key;
    Sentry.continueTrace({ sentryTrace: view.trace.sentryTrace, baggage: view.trace.baggage }, () =>
      Sentry.startSpan({ name: "Answer shown on a phone", op: "ui.render", attributes: { "nodd.outcome": status, "nodd.phone": view.me ? view.me.colour + 1 : 0 } }, () => {}),
    );
  }
  if (waiting?.planId === view.plan.id) {
    waiting.span.setAttribute("nodd.outcome", status);
    waiting.span.end();
    waiting = null;
  }
}
/** For a tap that changes nothing for the group, so no new answer will arrive. */
export function endTap() {
  waiting?.span.end();
  waiting = null;
}
