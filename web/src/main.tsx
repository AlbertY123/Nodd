import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { startSentry } from "./sentry.ts";
import "./styles.css";

startSentry().catch(() => {}); // The app works fine without it.
createRoot(document.getElementById("root")!).render(<App />);
