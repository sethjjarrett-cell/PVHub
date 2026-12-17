import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { lightTheme } from "./scripts/lightTheme.mjs";

// base: "./" keeps asset paths relative, so the build works on GitHub Pages
// (which serves from /<repo-name>/) as well as from a plain folder.
// `--mode tools` builds PV Design Tools, which wears the light theme (src/edition.js).
export default defineConfig(({ mode }) => ({
  plugins: [...(mode === "tools" ? [lightTheme()] : []), react()],
  base: "./",
}));
