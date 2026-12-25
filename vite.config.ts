import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true, rollupOptions: { input: { app: "web/index.html", demo: "web/demo.html" } } },
});
