/* Which site this build is.
 *
 * One codebase builds three sites. "core" is PVhub: the preliminary design tool (ground mount),
 * string sizing and DC, AC and MV cable sizing, refined and with the calculations downloadable as
 * Excel workbooks to check by hand. "beta" is PVhub Beta: everything, including the tools still
 * being proved (rooftop CAD, battery, costing, the tracker, the fault study and the rest).
 * "tools" is PV Design Tools: the same refined set as PVhub under a plain name and a light,
 * CAD-style look, published from its own repository with no link to the other two. All three run
 * on the same engines, so a fix to a calculation lands in every one.
 *
 * Chosen at build time: `vite build` makes PVhub, `vite build --mode beta` (.env.beta) makes
 * Beta, `vite build --mode tools` (.env.tools) makes PV Design Tools. scripts/build.mjs makes the
 * first two, Beta into dist/beta/; `npm run build:tools` makes the third into dist-tools/.
 */
const E = import.meta.env?.VITE_EDITION;
export const EDITION = E === "beta" ? "beta" : E === "tools" ? "tools" : "core";
export const IS_BETA = EDITION === "beta";
export const IS_TOOLS = EDITION === "tools";
export const EDITION_NAME = IS_BETA ? "PVhub Beta" : IS_TOOLS ? "PV Design Tools" : "PVhub";
/* "light" is mapped through scripts/lightTheme.mjs at build time as well as read by ui.jsx. */
export const THEME = IS_TOOLS ? "light" : "dark";
/* Relative, so it works from GitHub Pages' /PVHub/ subpath and from a plain folder. PV Design
   Tools links to neither of the others. */
export const OTHER_EDITION = IS_TOOLS ? null : IS_BETA
  ? { name: "PVhub", href: "../", blurb: "the refined tools" }
  : { name: "PVhub Beta", href: "./beta/", blurb: "every tool, including the ones still being proved" };
