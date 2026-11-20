# Rooftop CAD: build brief

A brief for building a rooftop design workspace in PVhub: a CAD-style tool that takes a
roof (or a PVcase RoofMount DXF), lets you set and check roof heights and slopes, merge
roofs, place modules, strings, cable trays, walkways and inverters, generate every DC and
AC cable along its real route, and produce a BOM and a DXF that opens cleanly in AutoCAD
and goes back into PVcase.

Everything in it was learned the hard way on a real 600 kWp, three-inverter mall rooftop
designed in PVcase RoofMount and finished in AutoCAD LT through DXF. Read `CLAUDE.md`
first: its house rules (one state tree, pure modules plus a thin tab, tests in
`tests/*.test.mjs`, no prices, every number explained, ASCII exports) all apply here.

Do not put any client drawing, name or coordinate into this repository. It publishes to
GitHub Pages. Build fixtures synthetically (see Phase 0).

Worked Python prototypes of the main operations (roof merge, flush fix, draping, cable
routing, audit) are in `tools/dxf-reference/`, with a README mapping each to the sections
below. They are project-specific examples: read them for the method, build the general
version in `src/`.

---

## 1. What "use PVcase functions" can and cannot mean

PVcase has no public API, so this tool cannot call PVcase. What it can do, and what makes
it useful alongside PVcase:

- **Read and write the data PVcase keeps in the drawing**, so a file can go
  PVcase -> PVhub -> AutoCAD -> PVcase without breaking. Section 4 documents that data.
- **Reproduce the RoofMount operations people actually need** (roof heights, slopes,
  merging, module fill, flush checks) with PVhub's own geometry, and do the parts PVcase
  is weak at (tray routing, per-string cable take-off, audits, BOM).

DWG cannot be written in the browser (no free writer; a LibreDWG build failed). Work in
DXF (AutoCAD 2018 format, AC1032, binary or ASCII). The user opens the DXF in AutoCAD and
SAVEAS DWG. Say so in the interface.

---

## 2. Architecture in PVhub

Follow the existing pattern: pure modules with no React, one tab component, tests.

| New file | Role |
|---|---|
| `src/dxfDoc.js` | A **round-trip DXF document**: parse every section and tag, keep what it does not understand, edit in place, add entities with fresh handles, write back. Not a replacement for `dxf.js` (R12 writer, keep it for simple exports) or `dxfRead.js`. |
| `src/dxfIntegrity.js` | The reference checker (section 5.1). Runs before every save. |
| `src/pvcaseRoof.js` | Read and write PVcase roofs, heights, slopes, offsets, meshes, groups, modules (section 4). Merge and flush-fix live here. |
| `src/roofModel.js` | Roof planes, height lookup at any point, draping lines onto roofs, level changes, parapets. Extends `roofGeom.js`; reuse `fitPlane`, `heightsFromPitch`, `offsetPolygon`, `polysCross`, `bestFill`. |
| `src/rooftopRoutes.js` | Tray network, door-head entries, per-string DC routing, AC routing, lengths. Reuse the graph ideas in `siteConstraints.js` (`routeTree`) and trench counting in `layoutDxf.js` (`analyseTrenches`). |
| `src/rooftopStrings.js` | MPPT allocation and zig-zag stringing, using `stringSizing.js` for the voltage checks. |
| `src/rooftopBom.js` | Quantities only, following `bom.js` (no prices, `asciify`, stated exclusions). |
| `src/RooftopCad.jsx` | The workspace: 2D CAD canvas, 3D view, panels. |
| `tests/rooftop*.test.mjs` | One per module, dependency-free like the rest. |

Register a workspace in `WORKSPACES` and add it to a group in `LANDING_GROUPS` (`src/App.jsx`),
or it is unreachable. The existing `RoofDesigner.jsx` (one roof, plan view, R12 export) stays;
the new workspace is the multi-roof, PVcase-aware tool. Lift anything shared into
`roofGeom.js` or `ui.jsx` rather than importing across tabs.

3D: there is no 3D library in the repo yet. Add `three` (pin an exact version) with
`OrbitControls`, as a dynamic import so the rest of PVhub does not pay for it.

---

## 3. Data model

Work in a **local building frame**. Site coordinates are UTM (6 to 7 digit numbers):
subtract a local origin once on import and keep it for export (see `geoExport.js`, which
already does this for layouts). Most buildings sit a degree or two off grid north; store
that rotation and design in building axes (u along the building, v across it), converting
only at the edges. Snapping, ortho and labels all use the building axes.

```
Project   { origin:{E,N}, gridRotationDeg, levels:{ground, ...}, assumptions:[...] }
Roof      { id, outline:[{x,y}], plane:{a,b,c} | edgeHeights:[...], pitchDeg, azimuthDeg,
            pvcase:{roofId, groupName, meshHandles, ...}|null, offsets:[{edge, dist}] }
Parapet   { line:[...], thickness, heightAboveRoof, status:'assumed'|'surveyed' }
Zone      { kind:'allowed'|'restriction'|'flashing'|'plant', poly, buffer }
Module    { id, roofId, corners3d, normal, orientation, pvcase:{id, areaId, generationId} }
String    { id, inverter, mppt, moduleIds:[ordered], label }
Inverter  { id, model, footprint, wallFace, clearance:{between, ends, top, bottom, front} }
Room      { id, outline, floorZ, doorHeadZ, doors:[...] }        // rooms may be at ground!
Tray      { id, inverter, kind:'DC'|'AC', width, centreline:[{x,y}], tier }
Walkway   { poly, width }
Cable     { stringId|null, pole:'+'|'-'|'L1'..., path3d:[...], length }   // derived, never edited
```

Anything not surveyed is an **assumption with a flag** (parapet heights, floor levels, door
heads, module data). Show the flag everywhere the number is used, as PVhub already does for
modelled versus entered values.

---

## 4. PVcase RoofMount data in a DXF (verified on PVcase 1.57)

Layers PVcase uses: `PVcaseRM Roof`, `PVcaseRM Roof Model`, `PVcaseRM Roof Height`,
`PVcaseRM Roof Slope`, `PVcaseRM Offset`, `PVcaseRM Parapet`, `PVcaseRM Modules`,
`PVcaseRM Past Modules`, `PVcaseRM Alignment Line`, `PVcaseRM Generation Area Numbers`,
`PVcaseRM Chimney`, `PVcaseRM Block`. Everything carries XDATA under app IDs named
`PVcaseRM <Field>` (one value per app ID, group code 1000; long JSON is split into 1004
chunks).

**A roof** is:
- an outline: closed `LWPOLYLINE` on `PVcaseRM Roof`, elevation 0, XDATA `PvRoofID` (a GUID,
  equal to `ID`), `Generations` (JSON history), `CurrentGenerationId`, and the layout
  settings (`Azimuth`, `Pitch`, `RowSpacing`, `ColumnSpacing`, `Orientation`, `LayoutType`
  = FlushMount, corridor settings ...);
- one **height label per edge**: `MTEXT` on `PVcaseRM Roof Height`, text like `+5.81`, at
  the edge midpoint with insert z = that height, XDATA `PvRoofID`, `EdgeIndex` (0-based, in
  outline vertex order), `Height` (full precision), `AssignTime`;
- a **slope arrow**: a 3D `POLYLINE` plus an `MTEXT` (`↙ +3`) on `PVcaseRM Roof Slope`,
  XDATA `SlopeX` (degrees), `FirstSideIndex`, `SecondSideIndex` (the two parallel edges the
  slope runs between, by edge index);
- **edge offsets**: one closed `POLYLINE` per restricted edge on `PVcaseRM Offset`, XDATA
  `EdgeIndex`, `Offset` (m), `RoofEdgeRestriction`;
- a **3D roof mesh**: one or more polyface `POLYLINE`s on `PVcaseRM Roof Model`, XDATA
  `PvRoofID` and `GroupId` = `Roof Model <guid>`. Walls are quads; top and bottom are
  triangles with **every triangle edge index negative (invisible)**. Get this wrong and the
  triangulation plots as stray diagonals across the roof;
- an **AutoCAD GROUP** named `Roof Model <guid>` (in `ACAD_GROUP`) whose members are the
  outline and its mesh(es). Each member carries the group handle in its reactors.

**A module** is an `INSERT` on `PVcaseRM Modules` (block `FM P S@0 <angle>`), extrusion =
roof normal, with XDATA including `ID`, `PvAreaID` (= the roof's `PvRoofID` for a single
generation), `GenerationId`, `TemplateID`, `Length`, `Width`, `Orientation`, `Rotation`,
`SlopeX`, `SlopeY`, `Power`, `Vmpp`, `Voc`, `Impp`, `VocTempCoefficient`. The electrical
values are often a PVcase placeholder ("PVcase" model name), not the real datasheet:
never use them for string sizing without saying so. Block corners in block units:
`(0,0) (2.278,0) (2.278,-1.134) (0,-1.134)` for a 2278 x 1134 module.

**PVcase strings only within one PV area.** Modules that belong to different roofs or
generations cannot share a string, which is the usual reason "it won't let me string it".

Height conventions: roof heights are absolute (m). PVcase `Azimuth` is referenced to
**south**, east negative (`-88` = east-facing). Show compass azimuth (from north,
clockwise) and never convert one to the other by adding 360.

---

## 5. DXF rules that cost real time

### 5.1 Never leave a dangling reference (AutoCAD will not open the file)

AutoCAD LT stops at "Press ENTER to continue" and discards the drawing if any handle
reference is broken. `ezdxf`'s audit did **not** catch this. Before every save, check:

- every handle in every entity's reactors exists;
- every member of every GROUP exists and has that group in its reactors;
- every associative HATCH's source boundary handles exist;
- every owner handle exists (owner `0` is valid for tables and the root dictionary).

Consequences:
- **Edit in place; avoid delete and recreate.** Changing a polyline's points keeps every
  link to it. Replacing it breaks hatches that use it as a boundary.
- To delete a roof: remove its GROUP first, then the group's members, then anything else
  that names its `PvRoofID`. To add a mesh to a group: update the group's member list and
  give the new entity the group reactor.
- Skip (and report) any entity that has reactors when an operation would replace it.
- Diff every output against its input, by attribute, not by handle: ezdxf renumbers
  `SEQEND` on save, which is harmless, so ignore those.

### 5.2 Entities on a sloping roof

- `LWPOLYLINE`, `INSERT`, `TEXT`, `HATCH` are planar in their OCS. To lay one on a roof
  plane, set extrusion = the plane's unit normal and convert each point with that OCS;
  elevation is the common OCS z. Keep it an LWPOLYLINE so it stays editable and hatchable.
- A path crossing several roof planes or level changes is a 3D `POLYLINE`.
- PVcase meshes can contain NaN vertices: filter non-finite values everywhere.

### 5.3 Draping a line onto roofs (trays, centrelines, cables)

1. Collect the line's own vertices plus every crossing with a roof-face boundary, parapet
   edge or room boundary.
2. At a boundary, probe each side by `min(60 mm, half the distance to the neighbouring
   point)`; if the heights differ by more than 50 mm, emit two points at the same x,y (a
   vertical step). Everywhere else take the height where the point stands.
3. Merge points closer than 50 mm (overlapping faces put two boundaries a few mm apart),
   but **never move an original vertex**: keep its x,y if it is in the cluster.
4. Simplify with 3D Douglas-Peucker at 20 mm. Users want straight lines with a vertex only
   at corners and real level changes; a vertex every 0.5 m is "hard to deal with".
5. Where two roofs meet, the highest face wins a lookup on the boundary line. Account for
   that in any check that samples heights along walls.

### 5.4 Geometry hygiene

- Shared roof edges are often 0.07 mm apart. Snap near-coincident vertices (< 1 mm) before
  any boolean, run unions on a fine grid (0.01 mm), then map result vertices back to the
  exact originals.
- Planes: fit by least squares to the roof mesh's top vertices and refuse an operation if
  the residual exceeds 10 mm (it means two faces, not one).

### 5.5 Output etiquette

- Never edit the user's file. Write numbered working copies (`..._step1.dxf`, ...).
- Our own entities go on our own layers (prefix configurable, e.g. `SOV - ...`). Touch
  PVcase or architect layers only for an operation the user explicitly asked for (making
  modules flush, merging roofs).
- Labels must read upright in the view the user works in (often east-up, not north-up):
  never let text read upside down; reading bottom-to-top is acceptable.

---

## 6. Operations to implement (with the rule behind each)

**Roof heights and checks**
- Click any point or vertex: show roof z, the face it belongs to, and pitch/azimuth.
- Section tool: draw a line, get an elevation of roof surface, modules, trays and parapets
  along it. This is how off-roof modules were found (rows sitting 0.2 to 1.9 m off).
- Flush check: every module corner against its roof plane (tolerance 5 mm) and tilt
  against the roof normal. Fix by moving vertically when the tilt is right; when the tilt
  is wrong, set the module's extrusion to the roof normal and recompute insert point and
  rotation so the **plan corners do not move** (verify: worst plan shift < 1 mm). Typical
  cause: rows copied in plan without following the slope (error = n x row pitch x tan(slope)).

**Merge coplanar roofs** (one PV area, so PVcase can string it)
1. Check coplanarity (plane residual < 10 mm). Refuse otherwise.
2. Snap and union the outlines; keep the first roof's vertex 0 and winding so its edge
   indices survive where they can. Build the old-edge -> new-edge map.
3. Height labels: one per new edge, at the midpoint, height from the plane; reuse
   existing labels before creating copies.
4. Slope arrow: remap `FirstSideIndex` / `SecondSideIndex`.
5. Offsets: renumber; an offset along the joint that disappears is removed, or trimmed to
   the stretch that is still on the outline.
6. Mesh: build one polyface (walls + ear-clipped top and bottom, triangle edges invisible),
   copy the old mesh's XDATA, swap it into the surviving roof's GROUP.
7. Delete the other roof's GROUP, then its outline, meshes, labels and slope arrow.
8. Re-tag its modules: `PvAreaID` and `GenerationId` -> the surviving roof's.
9. Run the integrity checker and an attribute diff; show both to the user.

**Levels the PVcase model does not have**
- Parapets and upstands at roof joints, edges and apexes: explicit objects, default 0.5 m
  above the higher side, flagged "assumed" until surveyed. Routes go up and over them.
- Rooms: inverter and DB rooms can be at **ground level inside the building**, not at roof
  level. Ask; never assume. Door head = floor + 2.1 m door + 150 mm.

**Module fill**: reuse `bestFill` (both orientations, phase sweep) per roof plane, inside
allowed zones minus offsets, restriction and flashing zones. Align rows to the structural
allowed areas and report offsets in mm.

**Inverters and rooms**: place from the datasheet. The worked example (Sungrow SG150CX):
1025 x 795 x 360 mm, <= 100 kg; clearances 800 mm between units, 600 mm to ends, top and
bottom, 1000 mm in front; DC on the underside (21 pairs EVO2, max 6 mm2), AC box on the
right-hand side (120 to 300 mm2 Cu, one conductor per phase). Draw the clearance envelope
and flag any breach (the drawn units were 230 to 310 mm apart before this was checked).

**Trays and walkways** (the rules the designer and client settled on)
- Spacing: module edge to tray 200 mm, tray width 200 mm (DC), tray to walkway 200 mm,
  walkway 400 mm, walkway to module 150 to 450 mm.
- **One tray per inverter**; no tray crossings. If two trunks would cross, swap their
  lanes and accept string cables passing over a neighbouring tray.
- Keep trays off plant and restriction zones; cables can pass under walkways ("the
  walkway bridges the tray").
- Lean layout: no walkways in the gaps between rows; strings run along the modules to a
  trunk at the row ends.
- Into a room: **over the door head, never down through a roof**. DC trays side by side
  within the door width; AC beside them or one tier up. Inside, trays run at high level
  along the inverter wall; cables drop in the 800 mm gaps, run under the unit at about
  0.3 m and rise into the connectors.
- Where an AC route must cross a DC tray, cross where the DC is already elevated (for
  example where it steps down off a higher roof) and keep about 1 m vertical.

**Stringing**
- MPPT rules: same-length strings only, at most 3 per MPPT, 7 MPPTs; check MPPT current
  (48 A operating, 66 A short-circuit), 30 A per connector, cold Voc against the MPPT
  maximum (1000 V, which trips protection) and absolute maximum (1100 V), hot Vmp against
  the full-power window (550 to 850 V), voltage difference between MPPTs < 200 V, DC power
  per inverter against the recommended maximum. Use `stringSizing.js`; use the real
  module datasheet.
- Number strings north to south, then west to east (no compass words in labels).
- **Zig-zag**: through the string's modules column by column, alternating between the two
  rows, so + is at the tray end and - at the far end, and the - home-run returns along
  the string. Small loop area (lightning induction) and a conservative cable length. Where
  a row has a gap (corridor, rooftop strip), the jump needs a jumper extension: count them.

**Cables**
- DC, per string and per pole: from the end module along the **string axis** to the
  **first** point where that line meets its own inverter's tray (never the "shortest"
  join, which sent cables straight across a roof and over a parapet), along the tray
  centreline (3D), down the drop to the inverter connectors. The - also includes the
  return along the string.
- AC: by tie-in point. Several inverters may feed different DBs (here two to one DB and one
  to a distant DB); only the long run needs a long tray. Size by volt drop on the longest
  run (190 m of single-core aluminium 185 mm2 per phase drops about 4%).
- Each cable is a 3D polyline on a layer per inverter, coloured by pole (red +, black -).
  Export a per-string schedule (CSV): +, -, total, return along modules, string end to
  tray, tray plus drop; totals per inverter and site, separate + and -.

**Audit (independent of the generator)**: re-derive everything from the saved drawing:
every module on exactly one string; one + and one - cable per string, on the right layer,
from the right module to the right inverter; no cable along another inverter's tray; every
length matches the schedule; totals match the BOM; file integrity passes. Report failures
with the entity handle. Expect the audit itself to have bugs: match by distance, not by
rounded coordinates.

**BOM**: modules; inverters; DC cable + and - separately (red, black, spares % stated);
DC tray per width and AC tray (3D lengths, including drops and parapet crossings); horizontal and
vertical bends, tees; parapet crossings; walkways; connectors both ends; jumper
extensions; floor trunking; wall penetrations with fire stopping; AC cable and PE (PE at
least S/2 by conductance when materials differ). List exclusions. No prices.
Quote the same numbers on the drawing, the BOM and the title block.

---

## 7. The CAD interface

- 2D canvas (SVG like the rest of PVhub, or canvas for large sites) with layers panel,
  properties panel, undo/redo, and a view rotation control (offer east-up).
- Snaps: endpoint, midpoint, perpendicular, intersection, grid, and ortho **along the
  building axes**. Typed coordinates and lengths in mm.
- Tools: select/grip-edit, roof outline, set edge or vertex height, set pitch and azimuth
  (drive either way, as `RoofDesigner.jsx` does), merge roofs, split roof, zone, parapet,
  module fill, tray path, walkway, inverter, room, section, measure, inspect height.
- 3D view: orbit, pan, zoom (three.js `OrbitControls`), roofs as extruded meshes, modules
  as quads, trays as ribbons, parapets as boxes; vertical exaggeration slider; click
  anything to see its height and what it rests on.
- Phone path per `CLAUDE.md`: pointer-event pinch, no horizontal page scroll.
- A checks panel always visible: flush, coplanarity, clearances, tray rules, MPPT rules,
  integrity. Each finding links to the entity.

---

## 8. Build order and acceptance tests

| Phase | Deliver | Accept when |
|---|---|---|
| 0 | `dxfDoc.js`, `dxfIntegrity.js`, synthetic fixtures (two coplanar PVcase-style roofs with heights, slope, offsets, mesh, group, modules, an associative hatch) | Round-trip writes a byte-equivalent tag stream; the checker catches a deleted group member, a deleted hatch boundary and a stale reactor |
| 1 | Data model, roof planes, height lookup, drape (section 5.3) | Draped path has steps only at real level changes, no spikes, original vertices unmoved, vertex count after simplification minimal |
| 2 | 2D CAD canvas: roofs, heights, pitch, inspect, section | Section of a stepped roof matches the model |
| 3 | 3D view | Orbit/pan works on desktop and phone |
| 4 | PVcase import, flush check and fix, roof merge | Fixture merge: one roof, one area, labels per edge, slope remapped, mesh triangle edges invisible, integrity clean |
| 5 | Module fill on planes with zones | Counts match `bestFill` on the same plane |
| 6 | Inverters, rooms, trays, walkways, routing rules | Clearance breaches and tray crossings are flagged |
| 7 | Strings (MPPT rules, zig-zag), DC and AC cables, schedule | The audit in section 6 passes on the fixture |
| 8 | BOM, DXF export, checks panel | BOM totals equal the drawn totals; exported file passes integrity |

Run `npm run build` and the headless load in `CLAUDE.md` after every phase.

---

## 9. Pitfalls checklist

- [ ] No dangling reactor, group member or hatch boundary before saving.
- [ ] Edited in place; nothing deleted that anything references.
- [ ] Planar entities given the roof normal; multi-plane paths as 3D polylines.
- [ ] Draped lines: steps at boundaries, no spikes, vertices only at corners and steps.
- [ ] Mesh triangle edges invisible.
- [ ] Near-coincident vertices snapped before booleans.
- [ ] Module heights and tilts checked against the roof, not assumed.
- [ ] Rooms and tie-in points at their real level (often ground).
- [ ] Parapets, door heads, floor levels flagged as assumptions until surveyed.
- [ ] Cables join their tray at the first crossing, never across a roof.
- [ ] Azimuths compass-referenced; PVcase's south-referenced value converted correctly.
- [ ] Inverter clearances from the datasheet, not from the drawing.
- [ ] Real module datasheet used for string voltages.
- [ ] Labels upright in the user's view.
- [ ] Original file untouched; numbered copies; change log.
