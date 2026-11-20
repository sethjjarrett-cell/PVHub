/* The rooftop design in 3D: roofs as solids, modules as quads, trays as ribbons, parapets as
 * boxes, cables as lines. three.js is loaded only when this view is opened, so the rest of PVhub
 * does not pay for it. Orbit, pan and zoom by mouse or touch (OrbitControls), a vertical
 * exaggeration slider, and a click reports the height of what was hit and what it is.
 */
import React, { useEffect, useRef, useState } from "react";
import { C } from "./ui.jsx";
import { roofMeshGeometry } from "./pvcaseRoof.js";
import { ribbon, inverterGeometry } from "./rooftopRoutes.js";
import { drape } from "./roofModel.js";

export default function Rooftop3D({ design, work, height = 520 }) {
  const host = useRef(null);
  const [ex, setEx] = useState(1);
  const [pick, setPick] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let disposed = false, cleanup = () => {};
    (async () => {
      let THREE, OrbitControls;
      try {
        THREE = await import("three");
        ({ OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js"));
      } catch (e) { setErr("The 3D library did not load: " + e.message); return; }
      if (disposed || !host.current) return;
      const el = host.current;
      const W = el.clientWidth || 600, H = height;
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.setSize(W, H);
      renderer.setClearColor(0x14171c);
      el.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 0.55));
      const sun = new THREE.DirectionalLight(0xffffff, 0.9); sun.position.set(-40, 80, 30); scene.add(sun);
      const V = (p) => new THREE.Vector3(p.x, (p.z ?? 0) * ex, -p.y);
      const pickables = [];
      const meshFrom = (verts, tris, colour, data, opts = {}) => {
        const g = new THREE.BufferGeometry();
        const pos = [];
        for (const [a, b, c] of tris) for (const p of [verts[a], verts[b], verts[c]]) { const v = V(p); pos.push(v.x, v.y, v.z); }
        g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: colour, side: THREE.DoubleSide, transparent: !!opts.opacity, opacity: opts.opacity ?? 1 }));
        m.userData = data; scene.add(m); pickables.push(m);
        return m;
      };
      const line = (pts, colour) => {
        const g = new THREE.BufferGeometry().setFromPoints(pts.map(V));
        const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: colour }));
        scene.add(l); return l;
      };
      // roofs
      for (const r of design.roofs || []) {
        if (!r.plane) continue;
        const g = roofMeshGeometry(r.outline, r.plane, 0);
        const tris = [];
        for (const f of g.faces) {
          const ix = f.map((i) => Math.abs(i) - 1);
          tris.push([ix[0], ix[1], ix[2]]);
          if (ix.length === 4) tris.push([ix[0], ix[2], ix[3]]);
        }
        meshFrom(g.verts, tris, 0x59606b, { kind: "roof", id: r.label || r.id });
      }
      // modules
      const tint = new Map((design.inverters || []).map((inv, k) => [inv.id, [0x3fb457, 0x3d95ea, 0xe0a63a, 0xc56bd6, 0x4fc3c9, 0xd4564f][k % 6]]));
      const strungBy = new Map();
      for (const s of work.strings) for (const m of s.cols.flat()) strungBy.set(m.id, s.inverter);
      for (const m of design.modules || []) {
        const c = m.corners.map((p) => ({ ...p, z: p.z + 0.03 }));
        meshFrom(c, [[0, 1, 2], [0, 2, 3]], tint.get(strungBy.get(m.id)) ?? 0x2f4f7a, { kind: "module", id: m.id });
      }
      // trays as ribbons, parapets as boxes
      for (const t of design.trays || []) {
        const out = drape(ribbon(t.line, t.width), work.surface, { closed: true, lift: (t.tier ? 0.25 * t.tier : 0) + 0.02 }).points;
        line([...out, out[0]], t.kind === "AC" ? 0xd4564f : 0xe8820c);
        const c3 = work.trays3d.find((x) => x.id === t.id)?.points || [];
        for (let i = 0; i + 1 < c3.length; i++) {
          const a = c3[i], b = c3[i + 1];
          const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
          let nx = 0, ny = 0;
          if (L > 1e-6) { nx = (-dy / L) * t.width / 2; ny = (dx / L) * t.width / 2; }
          else if (i > 0) { const p = c3[i - 1]; const l2 = Math.hypot(a.x - p.x, a.y - p.y) || 1; nx = (-(a.y - p.y) / l2) * t.width / 2; ny = ((a.x - p.x) / l2) * t.width / 2; }
          const q = [{ x: a.x + nx, y: a.y + ny, z: a.z + 0.02 }, { x: b.x + nx, y: b.y + ny, z: b.z + 0.02 }, { x: b.x - nx, y: b.y - ny, z: b.z + 0.02 }, { x: a.x - nx, y: a.y - ny, z: a.z + 0.02 }];
          meshFrom(q, [[0, 1, 2], [0, 2, 3]], t.kind === "AC" ? 0x8a3a35 : 0x9a5a14, { kind: "tray", id: t.label || t.id });
        }
      }
      for (const p of work.surface.parapets) {
        const top = p.poly.map((q) => ({ ...q, z: work.surface.heightAt(q.x, q.y)?.z ?? 0 }));
        const base = p.poly.map((q) => ({ ...q, z: (work.surface.roofZ(q, 0.3)?.z ?? 0) }));
        const n = top.length, verts = [...base, ...top], tris = [];
        for (let i = 0; i < n; i++) { const j = (i + 1) % n; tris.push([i, j, n + j], [i, n + j, n + i]); }
        for (let i = 1; i + 1 < n; i++) tris.push([n, n + i, n + i + 1]);
        meshFrom(verts, tris, 0x8b95a3, { kind: p.status === "surveyed" ? "parapet" : "parapet (assumed)", id: p.label || p.id });
      }
      for (const r of design.rooms || []) {
        const z0 = r.floorZ ?? 0, z1 = z0 + 2.4;
        line([...r.outline.map((q) => ({ ...q, z: z0 })), { ...r.outline[0], z: z0 }], 0x8b95a3);
        line([...r.outline.map((q) => ({ ...q, z: z1 })), { ...r.outline[0], z: z1 }], 0x4a515c);
      }
      for (const inv of design.inverters || []) {
        const g = inverterGeometry(inv, design.spec, (design.rooms || []).find((r) => r.id === inv.roomId));
        const b = g.rect.map((q) => ({ ...q, z: g.zBottom })), t = g.rect.map((q) => ({ ...q, z: g.zTop }));
        const verts = [...b, ...t], tris = [];
        for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; tris.push([i, j, 4 + j], [i, 4 + j, 4 + i]); }
        tris.push([4, 5, 6], [4, 6, 7], [0, 2, 1], [0, 3, 2]);
        meshFrom(verts, tris, 0x3fb457, { kind: "inverter", id: inv.label || inv.id });
      }
      for (const c of work.cables) { line(c.plus, 0xff4d4d); line(c.minus, 0xdddddd); }
      for (const a of work.ac) line(a.points, 0xff9f43);
      // frame the scene
      const box = new THREE.Box3().setFromObject(scene);
      const ctr = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
      const R = Math.max(size.x, size.z, 10);
      const cam = new THREE.PerspectiveCamera(45, W / H, 0.1, R * 20);
      cam.position.set(ctr.x - R * 0.35, ctr.y + R * 0.45, ctr.z + R * 0.6);
      const ctl = new OrbitControls(cam, renderer.domElement);
      ctl.target.copy(ctr); ctl.update();
      const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
      const onClick = (ev) => {
        const r = renderer.domElement.getBoundingClientRect();
        mouse.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
        ray.setFromCamera(mouse, cam);
        const hit = ray.intersectObjects(pickables, false)[0];
        setPick(hit ? { ...hit.object.userData, z: hit.point.y / ex, x: hit.point.x, y: -hit.point.z } : null);
      };
      renderer.domElement.addEventListener("click", onClick);
      let raf = 0;
      const tick = () => { ctl.update(); renderer.render(scene, cam); raf = requestAnimationFrame(tick); };
      tick();
      const onResize = () => { const w = el.clientWidth || W; renderer.setSize(w, H); cam.aspect = w / H; cam.updateProjectionMatrix(); };
      window.addEventListener("resize", onResize);
      cleanup = () => {
        cancelAnimationFrame(raf);
        window.removeEventListener("resize", onResize);
        renderer.domElement.removeEventListener("click", onClick);
        ctl.dispose();
        scene.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
        renderer.dispose();
        renderer.domElement.remove();
      };
    })();
    return () => { disposed = true; cleanup(); };
  }, [design, work, ex, height]);
  return (
    <div>
      <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", margin: "6px 0", font: "11px system-ui", color: C.muted }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>Vertical exaggeration
          <input type="range" min={1} max={5} step={0.5} value={ex} onChange={(e) => setEx(Number(e.target.value))} />
          <span style={{ font: "11px var(--mono)", color: C.text }}>{ex}x</span></label>
        <span>Drag to orbit, right-drag or two fingers to pan, wheel or pinch to zoom. Click anything for its height.</span>
      </div>
      {err && <div className="warn">⚠ {err}</div>}
      <div ref={host} style={{ width: "100%", height, borderRadius: 6, overflow: "hidden", touchAction: "none" }} />
      {pick && (
        <div className="readout" style={{ marginTop: 6 }}>
          <b>{pick.kind}</b> {pick.id}: height <span style={{ font: "12px var(--mono)" }}>{pick.z.toFixed(3)} m</span> at
          <span style={{ font: "12px var(--mono)" }}> {pick.x.toFixed(2)}, {pick.y.toFixed(2)}</span>
          {(() => { const h = work.surface.heightAt(pick.x, pick.y); return h ? <> — resting on {h.kind} {h.id} at {h.z.toFixed(3)} m{h.status && h.status !== "surveyed" ? ` (${h.status})` : ""}</> : null; })()}
        </div>
      )}
    </div>
  );
}
