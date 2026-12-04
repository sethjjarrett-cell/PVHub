# PVhub — PVhub

Browser-based tools for utility-scale PV preliminary design: parameter capture,
a workspace picker so a single calculator can be opened without the whole workflow,
string sizing, string paralleling, pitch comparison, DC/AC/MV cable sizing,
battery sizing with an hourly dispatch simulation,
short-circuit withstand, and an automatic layout generator with terrain awareness.

It works on a phone: the tables scroll inside their own boxes, the site canvas
takes pinch-zoom and two-finger pan, and the layout inputs open as a full-screen
sheet rather than fighting the map for half a screen.

Everything runs in the browser. No server, no account, no data leaves the machine.

---

## Just want to use it?

Open **`pvhub.html`** (the single-file build) in any browser. That's it — no install.

Everything below is only needed if you want to change the code or host it online.

---

## Two sites, one codebase

- **PVhub** — https://sethjjarrett-cell.github.io/PVHub/ — the refined tools: the ground-mount
  preliminary design tool, string sizing, and DC, AC and MV cable sizing. String sizing and each
  cable tab have **Download the workings (Excel)**: every input as a named cell, every step as a
  live Excel formula beside PVhub's figure, and a check column that reads OK when Excel and PVhub
  agree. The DC cable tab can also show **the page of the standard** each value came from, with
  the row and value marked, once you load your own PDF of IEC 60364-5-52 (and IEC 60228). The
  standards are copyrighted, so PVhub does not include them; your copy stays in your browser.
- **PVhub Beta** — https://sethjjarrett-cell.github.io/PVHub/beta/ — everything, including the
  tools still being proved: roof mount and Rooftop CAD, battery, costing, the tracker, the batch
  analyser, short circuit and the fault study, the guided flow.

A calculation fixed in one is fixed in both: they are built from the same source
(`npm run build` makes both).

## The tools

| Step | Tool | What it does |
|------|------|--------------|
| 1 | Module | Datasheet parameters, live I–V and P–V curves; reads PVsyst `.PAN` files |
| 2 | Inverter | Voltage windows and ratings, power-vs-voltage envelope; reads `.OND` files |
| 3 | Frame | Mounting type, 1P–4P, frame dimensions, live frame drawing |
| 4 | String Sizing | IEC 62548 basis, full workings shown, MPPT window widget |
| 5 | Paralleling | Strings per inverter vs ILR and clipping; enter PVsyst results to compare |
| 6 | Pitch & Shading | Compare your PVsyst pitch runs side by side |
| 7 | Layout | Site boundary, terrain, automatic block layout, ranked variants |
| 8 | DC cable | String and array cable: IEC derating chain, volt drop, I²R loss |
| 9 | AC cable | Inverter-to-transformer feeder, three-phase drop with R and X |
| 10 | MV cable | Collector ring runs, cumulative current, cable schedule and BOM |
| 11 | Short circuit | Fault levels and the adiabatic withstand check, with curves |
| 12 | Yield report | Pulls ERA5 / PVGIS, states expected generation, trades pitch against cable |
| 13 | Batch analyser | Reads a PVsyst batch results CSV and recommends a tilt and pitch |
| — | Rooftop CAD | A PVcase RoofMount DXF in (or roofs drawn): heights checked, modules made flush, coplanar roofs merged, modules, strings, trays and inverters placed, every cable routed in 3D; a BOM, a schedule and a DXF back out for AutoCAD and PVcase |

Three interface modes, top right:

- **Stupid** — draw a boundary, read the answer. Sensible defaults everywhere else.
- **Simple** — the full workflow, essential inputs only.
- **Engineer** — everything.

**Rooftop CAD** has its own workspace on the landing page (and sits in the Roof group of the
preliminary tool). `ROOFTOP_CAD_BRIEF.md` is the brief it was built from. It reads and writes
the data PVcase keeps in the drawing; PVcase itself has no API to call. It writes DXF, not DWG:
open the file in AutoCAD and save it as DWG. The file you import is never changed — flush and
merge write numbered working copies — and the exported drawing is audited from the saved file
before you take it away. "Load the worked example" shows the whole chain on a synthetic site.

Use **Save project** / **Open** in the header to keep work between sessions
(a single `.json` file holding parameters, boundary, terrain and comparison runs).

---

## Importing a component

Module tab section 1C, or Inverter tab section 2C → **Upload .PAN / .OND or PDF**.

A PVsyst `.PAN` (module) or `.OND` (inverter) is the best input the tool can be given: it is
the manufacturer's own data already named and typed, so nothing is scraped and no column has
to be guessed. Every value shows the exact line it came from, and the module cross-check
(Pmax ≈ Vmp × Imp) runs on it just as it does on a PDF.

Two values are converted rather than read, and say so: PVsyst stores the Isc coefficient in
mA/°C and the Voc coefficient in mV/°C, while everything here works in %/°C.

One value is deliberately not trusted. An `.OND` states the MPPT *tracking* range; PVhub
sizes strings on the full-power lower bound from the P-V curve, which is a different and
higher number. The tracking bound is filled in at low confidence with a note to overwrite it.

Datasheet PDFs still work, for components with no PVsyst file.

## PVsyst batch results

Yield & Summary tab → **Batch analyser** → drop in a batch results CSV.

PVsyst holds capacity fixed, so a wider pitch always gains energy and the curve never turns
over on yield alone. The useful question is the other way round: a shallow tilt is usually
the cheapest structure, so how tight a pitch still keeps that tilt within an acceptable
penalty of the best case? That is what the tool answers, on the penalty chart.

It reads the file as PVsyst writes it: Windows-1252, semicolon delimited, a three-row
header, and a decimal comma on some locales. The header is found by content rather than by
row number, and the swept parameters and output variables are read from the file rather
than assumed, so it works on any project's batch export.

Results carry numerical noise, so anything within a tolerance of the best case is reported
as a tie rather than a winner. If the best case sits on the edge of the sweep it says the
optimum is not bracketed and suggests the next three steps, rather than presenting the edge
as an answer.

## Importing a site

Layout tab, section 01 → **Import KMZ / KML / DXF / XYZ / CSV**.

- **KMZ / KML** straight from Google Earth. A drawn polygon becomes the boundary; a pin with
  no extent sets the site coordinates instead, which is what drives the temperature pull,
  the TMY and the yield model. Coordinates are projected to metres about the site's own
  latitude, and the import says so.
- **DXF** (ASCII, not DWG — in AutoCAD/Civil 3D use `SAVEAS` → DXF).
  One file can carry both: closed polylines are offered as boundary options,
  and POINT / 3DFACE entities are read as terrain.
- **XYZ / CSV** — one `x, y, z` per line, metres.

Gradient limits (hard and soft, along-axis and cross-axis) are set in the
Layout tab once terrain is loaded. Frames breaching a hard limit are rejected;
frames between soft and hard place with a graded penalty that feeds the
variant scores.

---

## Developing

Requires [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install     # once
npm run dev     # local dev server, hot reload
npm run build   # production build into dist/
```

Most application code lives in `src/App.jsx`. The cable and short-circuit tools
are in `src/CableTools.jsx`, the reference-table display layer in
`src/CableRefTables.jsx`, the IEC data and sizing logic in `src/cableData.js`,
and the UI atoms both sides share are in `src/ui.jsx`.

---

## Hosting it online

**Option A — GitHub Pages (automatic).**
Push this repo to GitHub, then in the repo go to
*Settings → Pages → Source* and choose **GitHub Actions**.
The included workflow builds and publishes on every push to `main`;
the URL appears under *Actions* when the first run finishes.

**Option B — drag and drop.**
Run `npm run build`, then drag the `dist` folder onto
[app.netlify.com/drop](https://app.netlify.com/drop) for an instant public link.

**Option C — no build at all.**
Upload `pvhub.html` anywhere that serves files. It is entirely self-contained.

---

## Putting this on GitHub the first time

From a terminal in this folder:

```bash
git init
git add .
git commit -m "PVhub design tools"
git branch -M main
git remote add origin https://github.com/<your-username>/pvhub.git
git push -u origin main
```

Create the empty `pvhub` repository on github.com first (no README, no
`.gitignore` — this folder supplies both).

If you have the [GitHub CLI](https://cli.github.com) installed, it does the
repo creation and the push in one:

```bash
gh auth login
gh repo create pvhub --public --source=. --push
```

---

## Caveats worth knowing

- Clipping percentages on the Paralleling tab are a **parametric estimate for
  comparison only**. Enter real PVsyst figures in the adjacent column and use
  those to decide.
- The Pitch & Shading tab does not simulate. It compares PVsyst runs you enter.
- On the Yield report, the absolute yield is PVGIS's validated model and the differences
  between pitches are ours. The differences are the trustworthy half — swap the irradiance
  dataset and every pitch moves together. Treat the absolute as a figure to start a
  conversation, never as a bankable one.
- Layout cable lengths are straight-line estimates for ranking variants, not a
  cable schedule. The MV tab produces a real schedule, but from route distances
  you enter — it does not read them from the layout.
- MV cable ratings above 400 mm² are **extrapolated, not IEC data**: IEC 60502-2
  Table B.3 stops there. Those rows are flagged in the table and should be
  replaced with a manufacturer rating before anything is ordered.
- The short-circuit check is adiabatic. IEC 60949 permits a non-adiabatic credit
  for screens and long durations which is not claimed here, so screen results are
  on the safe side.
- Free global DEM data (~30 m posting) is fine for deciding which ground to
  avoid; it is not accurate enough for per-tracker slope compliance.
- Frames are axis-aligned to true north–south (or east–west for fixed tilt).
  Following a boundary is done by staggering frame ends, never by rotating
  frames, so tracking geometry and yield are preserved.
