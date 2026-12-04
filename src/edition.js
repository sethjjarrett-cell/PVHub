/* Which PVhub this build is.
 *
 * One codebase builds two sites. "core" is PVhub: the preliminary design tool (ground mount),
 * string sizing and DC, AC and MV cable sizing, refined and with the calculations downloadable as
 * Excel workbooks to check by hand. "beta" is PVhub Beta: everything, including the tools still
 * being proved (rooftop CAD, battery, costing, the tracker, the fault study and the rest). Both
 * run on the same engines, so a fix to a calculation lands in both.
 *
 * Chosen at build time: `vite build` makes the core site, `vite build --mode beta` (which reads
 * .env.beta) makes Beta, and scripts/build.mjs makes both, Beta into dist/beta/.
 */
export const EDITION = import.meta.env?.VITE_EDITION === "beta" ? "beta" : "core";
export const IS_BETA = EDITION === "beta";
export const EDITION_NAME = IS_BETA ? "PVhub Beta" : "PVhub";
/* Relative, so it works from GitHub Pages' /PVHub/ subpath and from a plain folder. */
export const OTHER_EDITION = IS_BETA
  ? { name: "PVhub", href: "../", blurb: "the refined tools" }
  : { name: "PVhub Beta", href: "./beta/", blurb: "every tool, including the ones still being proved" };
