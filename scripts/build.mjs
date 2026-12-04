/* Builds both editions: PVhub into dist/, PVhub Beta into dist/beta/. See src/edition.js. */
import { build } from "vite";
await build({ mode: "production" });
await build({ mode: "beta", build: { outDir: "dist/beta", emptyOutDir: true } });
console.log("Built PVhub (dist/) and PVhub Beta (dist/beta/).");
