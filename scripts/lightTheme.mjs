/* The light, CAD-style theme for PV Design Tools (src/edition.js), applied at build time.
 *
 * The palette lives in src/ui.jsx and is chosen there by edition. But a few hundred colours are
 * written straight into components, and rewriting each as a palette reference would touch every
 * tool for a look only one edition wears. So for that edition this plugin maps each dark-theme
 * literal to its light counterpart as the source is compiled, and renames the product in the
 * text the user reads. PVhub and PVhub Beta are compiled without it and are byte-for-byte what
 * they were.
 *
 * Only colours in this table change. White (#fff) and black (#000) are left alone on purpose:
 * white is the outline round markers on the plan and the text on coloured buttons, black is the
 * mask in the tab strip's fade, and all three read correctly on a light page. A chrome element
 * that was white text on dark takes C.strong from the palette instead.
 *
 * Not applied to src/ui.jsx (its palette is already chosen by edition) or to the printable
 * report and exported files, which were always light.
 */
export const HEX = {
  // accent: orange to blue
  "#e8820c": "#1f6fb2", "#f90": "#1f6fb2", "#d9a441": "#9a6a10",
  // text on an accent or blue button
  "#181206": "#ffffff", "#06121c": "#ffffff",
  // grounds, darkest first
  "#0d0f12": "#e2e6eb", "#111": "#e2e6eb", "#14171c": "#eef1f4", "#171a1f": "#f4f6f8",
  "#171a20": "#f4f6f8", "#1a1f26": "#f6f7f9", "#1b1e24": "#ffffff", "#1c2128": "#ffffff",
  "#1f252d": "#f2f4f7", "#20262e": "#f2f4f7", "#22262e": "#eef1f4", "#22272f": "#f2f4f7",
  "#232830": "#eef1f4", "#232a34": "#e9eef5", "#2a2f38": "#e6e9ee", "#2b3039": "#e3e7ec",
  // lines and borders
  "#2c313b": "#d3d9e0", "#2c333d": "#cdd3db", "#333b46": "#c3cad3", "#3a4150": "#c0c7d0",
  "#3b4048": "#bcc3cc", "#46505e": "#a7b0bb", "#4a4f57": "#a9b0b9", "#4a5462": "#8a94a0",
  // greys used as secondary text, darkened to read on white
  "#525a66": "#848e9a", "#5a6472": "#7a8491", "#5c6572": "#788290", "#616875": "#737d8a",
  "#6b7280": "#6b7582", "#6b7480": "#6b7582", "#7b8695": "#636e7b", "#8b95a3": "#5b6674",
  "#8f98a5": "#5b6674", "#8fa6c9": "#3f5f8f", "#9aa0aa": "#56606c", "#9aa3ae": "#525d6a",
  "#9aa4af": "#525d6a", "#c3cad3": "#3d4753", "#c9ced6": "#3a4450", "#ccd4de": "#2f3945",
  "#cfd6de": "#2f3945", "#d8dade": "#4a5462", "#dde3ea": "#1c2530", "#e8eaed": "#1c2530",
  // greens
  "#59b56f": "#2a8743", "#3fb457": "#2e9a4b", "#2f9e44": "#2a8a40", "#7fd694": "#237a3a",
  "#8fd6a3": "#237a3a", "#7fc78f": "#2a8743", "#4fb06a": "#2a8743", "#2f5c39": "#b9dcc3",
  "#1e2a22": "#e6f4ea", "#1b2a1e": "#e6f4ea",
  // reds
  "#d64545": "#c23434", "#d67070": "#b53333", "#d65a5a": "#b53333", "#e08b8b": "#b53a3a",
  "#e08a8a": "#b53a3a", "#ff9d92": "#b53a3a",
  // ambers
  "#e0a63a": "#a76a06", "#e8c07a": "#966200", "#f0b070": "#965a00", "#c99b52": "#8a6420",
  "#b98a3f": "#8a6420", "#5a4a2c": "#e3cf9f", "#4d3d18": "#e8d6a8", "#2f2a1e": "#fbf3e2",
  "#2a2416": "#fbf3e2", "#262117": "#fbf3e2", "#2a2118": "#fbeee2",
  // blues
  "#3a96e0": "#1d78c1", "#3d95ea": "#2a73c9", "#7ea2d8": "#2f5f9e", "#8fc7f0": "#1f6da8",
  "#8fc4f5": "#1f6da8", "#4db2ff": "#1d78c1", "#12304d": "#dbe8f5",
  // purples
  "#a06be0": "#7543c0", "#a06edc": "#7543c0", "#bfa8ee": "#6a42b5", "#8c6fd0": "#7354c0",
  "#8a6fd6": "#7354c0",
  // ground in the section drawings
  "#33362e": "#ddd6c3", "#5d6355": "#9a9278",
};

/* rgba() whose base colour belongs to the dark theme. Status tints (green, red, amber at low
   alpha) are left: over white they come out as the pale tints they should be. */
export const RGBA = [
  ["rgba(232,130,12,", "rgba(31,111,178,"],   // the accent's tints
  ["rgba(27,30,36,", "rgba(255,255,255,"],    // panels floated over the plan
  ["rgba(23,26,32,", "rgba(255,255,255,"],
  ["rgba(0,0,0,0.6)", "rgba(20,30,45,0.16)"], // a drop shadow that is heavy on a light page
];

/* The product's name in what the user reads. Possessive first, then file names, then the rest. */
export const NAMES = [
  [/PVhub's/g, "PV Design Tools'"],
  [/_PVhub\b/g, "_PVDesignTools"],
  [/(download\s*=\s*[`"'])pvhub-/g, "$1pv-design-"],
  [/PVhub/g, "PV Design Tools"],
  [/Stupid mode/g, "Basic mode"],
];

/* Not preceded by & (an HTML entity such as &#178;) or a word character, and not followed by a
   further hex digit (so #fff does not match inside #ffffff). */
const HEX_RE = /(?<![&\w])#[0-9a-fA-F]{3,6}(?![0-9a-fA-F])/g;

export function mapColours(code) {
  let out = code.replace(HEX_RE, (m) => HEX[m.toLowerCase()] ?? m);
  for (const [a, b] of RGBA) out = out.split(a).join(b);
  return out;
}

export function rename(code) {
  for (const [re, to] of NAMES) code = code.replace(re, to);
  return code;
}

const SKIP_COLOUR = /[\\/]src[\\/](ui\.jsx|prelimReport\.js|pdfWorkerText\.js|dxfTemplate\.js)$/;
const SKIP_NAME = /[\\/]src[\\/](edition\.js|pdfWorkerText\.js)$/;

export function lightTheme() {
  return {
    name: "pv-design-tools-theme",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]src[\\/][^\\/]+\.(jsx?|mjs)$/.test(id)) return null;
      let out = code;
      if (/\.jsx$/.test(id) && !SKIP_COLOUR.test(id)) out = mapColours(out);
      if (!SKIP_NAME.test(id)) out = rename(out);
      return out === code ? null : { code: out, map: null };
    },
    transformIndexHtml(html) {
      return mapColours(html)
        .replace(/<title>[^<]*<\/title>/, "<title>PV Design Tools</title>")
        .replace(/<div class="mark">[\s\S]*?<\/div>/,
          '<div class="mark"><b>PV Design</b><span>Tools</span></div>')
        .replace("#boot .mark b{color:#fff}",
          "#boot .mark b{color:#1c2530}#boot .mark span{color:#5b6674;font-weight:500;margin-left:7px}");
    },
  };
}
