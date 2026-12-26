import { getRequestListener } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import * as Sentry from "@sentry/node";
import { createApp } from "./app.ts";
import { openAiModel } from "./model.ts";
import { withPreview } from "./preview.ts";
import { openStore } from "./sqlite.ts";
import { realWeb } from "./web.ts";

const dev = process.argv.includes("--dev");
const wifi = process.argv.includes("--wifi");
const port = Number(process.env.PORT ?? 4600);
const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);

if (!process.env.OPENAI_API_KEY) {
  console.error("Add your OpenAI key to .env first. See .env.example.");
  process.exit(1);
}

const store = openStore(process.env.NODD_DB ?? "data/nodd.db");
const web = realWeb();
const { app, listen, viewFor } = createApp({ store, model: openAiModel(), web, demo: true });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await Promise.allSettled([web.close(), Sentry.flush(3000)]);
    process.exit(0);
  });
}

// One app, two pages: the phone app, and the four-phone page used for filming.
const pageFor = (path: string) => (path === "/demo" ? "/demo.html" : path === "/" || path.startsWith("/p/") ? "/index.html" : path);

let handle: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;
const api = getRequestListener(app.fetch);
if (dev) {
  const { createServer: createVite } = await import("vite");
  const vite = await createVite({ server: { middlewareMode: true }, appType: "mpa" });
  handle = (req, res) => {
    if (req.url!.startsWith("/api/")) return void api(req, res);
    const [path, query] = req.url!.split("?");
    req.url = pageFor(path!) + (query ? `?${query}` : "");
    vite.middlewares(req, res);
  };
} else {
  if (!existsSync("dist/index.html")) {
    console.error("Run `npm run build` first.");
    process.exit(1);
  }
  const page = readFileSync("dist/index.html", "utf8");
  for (const path of ["/", "/p/:id"])
    app.get(path, (c) => {
      const id = c.req.param("id");
      return c.html(withPreview(page, c.req.url, id && store.plan(id) ? viewFor(id, null).plan : null));
    });
  app.use("*", serveStatic({ root: "./dist", rewriteRequestPath: pageFor }));
  handle = (req, res) => void api(req, res);
}

const sockets = new WebSocketServer({ noServer: true });

function open(host: string, ready?: () => void) {
  const server = createServer(handle);
  server.on("upgrade", (req, socket, head) => {
    if (!req.url!.startsWith("/live/")) return; // Vite has its own.
    sockets.handleUpgrade(req, socket, head, (ws) => {
      // The first message says which plan and which friend. It never goes in a URL, so it can't end up in a log.
      // A phone says it again after waking up, to get the latest.
      let stop: (() => void) | null = null;
      ws.on("message", (raw) => {
        try {
          const { planId, token } = JSON.parse(String(raw)) as { planId: string; token: string | null };
          const send = () => ws.send(JSON.stringify(viewFor(planId, token)));
          send();
          stop?.();
          stop = listen(planId, send);
        } catch {
          ws.close();
        }
      });
      ws.on("close", () => stop?.());
      ws.on("error", () => ws.close());
    });
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    if (host === "::1" && error.code !== "EADDRINUSE") return; // This computer has no IPv6. That's fine.
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is already in use. Is Nodd already running?` : error);
    process.exit(1);
  });
  server.listen(port, host, ready);
}

// Browsers try both addresses for "localhost". Answering only one makes every connection wait for the other to fail.
open("::1");
open(wifi ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(`Nodd is at http://localhost:${port}  (four phones: http://localhost:${port}/demo)`);
  if (wifi) {
    const addresses = Object.values(networkInterfaces()).flat().filter((n) => n?.family === "IPv4" && !n.internal);
    for (const a of addresses) console.log(`On your Wi-Fi: http://${a!.address}:${port}`);
  }
});
