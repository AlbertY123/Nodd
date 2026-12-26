/** Loaded before everything else (node --import) so Sentry can watch the OpenAI library and the web server. */
import * as Sentry from "@sentry/node";
import { sentryOptions } from "./sentry-options.ts";

Sentry.init(sentryOptions);
