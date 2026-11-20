# DXF reference scripts (Python, ezdxf)

Working prototypes from a real rooftop project, kept as worked examples for
`ROOFTOP_CAD_BRIEF.md`. They are **not general tools**: they name that project's entity
handles, PVcase roof GUIDs and building-grid positions directly. Read them for the method,
then build the general version in `src/` as the brief describes.

Requires Python 3 with `ezdxf`, `shapely` (2.x), `numpy`; `matplotlib` only for plots.
Run Python with `-I` when reading untrusted drawings.

## Site frame

The site origin locates a client site, so it is not committed. Copy
`site_frame.example.json` to `site_frame.json` (git-ignored) and fill in `X0, Y0` (local
origin in drawing units), `U0, V0` (the same origin in the building grid) and
`GRID_ROT_DEG` (building rotation from grid north). See `site_frame.py`.

## Scripts, in the order they were used

| Script | What it shows | Brief section |
|---|---|---|
| `roofsurf.py` | Roof height lookup from PVcase `Roof Model` polyface meshes: keep upward faces, drop ground-level base faces, highest face wins | 5.3 |
| `hpoly.py` | Hatch boundaries (polyline and edge paths) as polygons | 5.1 |
| `build24.py` | Tray, centreline and AC builder: one tray per inverter, door-head entries, assumed parapets, floor and door-head levels, draping with clean steps, 3D Douglas-Peucker, inverter drops, clearance envelope | 3, 5.3, 6 |
| `post23.py` | String labels upright in an east-up view, MPPT schedule table and BOM table written into the drawing | 6 |
| `fix28.py` | Modules made flush (vertical move, or re-tilt keeping plan corners) and allowed areas laid on their roof planes, editing in place | 5.2, 6 |
| `merge29.py` | Merging two coplanar PVcase roofs: snap, union, edge-index remap, per-edge heights, slope sides, offsets, new mesh in the roof GROUP, deletes in the safe order, module re-tag | 4, 5.1, 6 |
| `cables30.py` | Zig-zag stringing and per-string, per-pole DC cables along the string axis to the first tray crossing, tray centreline and drop; CSV schedule | 6 |
| `audit30.py` | Independent audit re-derived from the saved drawing: strings, cables, trays, lengths, totals, file integrity | 6 |

Inputs they expect beyond the DXF: a strings record (`strings.json`: per string the
LWPOLYLINE handle, inverter, module count, row name, centroid and label) and, for some,
the building-grid positions of trays and inverters written as literals in the script.

## Lessons the scripts encode (and the bugs they hit)

- Deleting an entity that a hatch or group references made AutoCAD refuse the file; the
  ezdxf audit did not notice. `merge29.py` removes the group before its members;
  `fix28.py` edits in place only.
- Draping produced zig-zags and spikes until boundary probes were limited to half the
  distance to the neighbouring point and only boundary points could create steps.
- Merging clipped tray corners until real vertices were protected from point merging.
- The roof merge failed on a 0.07 mm gap until vertices were snapped and the union was run
  on a 0.01 mm grid, then mapped back to the original corners.
- The first cable routing joined the tray at the "shortest" crossing and sent cables over
  a parapet; joining at the first crossing along the string axis fixed it.
- The audit's own first version matched by rounded coordinates and reported a false
  failure; match by distance.
