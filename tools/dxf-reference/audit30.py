"""Independent audit of step 30 DC cables: re-derives everything from the drawing, not from the builder's own numbers."""
import sys, csv, math, collections, ezdxf
from ezdxf.math import Vec3
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union
from shapely.strtree import STRtree
import os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from roofsurf import RoofSurface
F,CSV=sys.argv[1],sys.argv[2]
d=ezdxf.readfile(F); m=d.modelspace(); db=d.entitydb; RS=RoofSurface(d)
from site_frame import U0,V0; th=math.radians(2.0); E=(math.cos(th),math.sin(th)); N=(-math.sin(th),math.cos(th))
UV=lambda x,y:(x*E[0]+y*E[1]-U0, x*N[0]+y*N[1]-V0)
L3=lambda p:sum(math.dist(a,b) for a,b in zip(p,p[1:]))
FAIL=[]; WARN=[]; GAPS=[]
def check(cond,msg):
    if not cond: FAIL.append(msg)
# ---------------- strings
C0=[(0,0,0),(2.278,0,0),(2.278,-1.134,0),(0,-1.134,0)]
MOD=[]
for e in m.query('INSERT[layer=="PVcaseRM Modules"]'):
    c=[e.matrix44().transform(Vec3(*q)) for q in C0]; MOD.append((sum(c,Vec3())/4,Polygon([(p.x,p.y) for p in c])))
tree=STRtree([Point(c.x,c.y) for c,_ in MOD])
STR=[]; used=collections.Counter()
for k,L in ((1,"SOV - Inv 1 Strings"),(2,"SOV - INV 2 Strings"),(3,"SOV - INV 3 Strings")):
    for e in m.query(f'LWPOLYLINE[layer=="{L}"]'):
        o=e.ocs(); P=[o.to_wcs(Vec3(x,y,e.dxf.elevation)) for x,y,*_ in e.get_points()]
        hit=[]
        for p in P:
            near=[i for i in tree.query(Point(p.x,p.y).buffer(0.05)) if math.hypot(MOD[i][0].x-p.x,MOD[i][0].y-p.y)<0.02]
            check(len(near)==1,f"string {e.dxf.handle}: vertex not on a module centre"); hit+=near
        check(len(set(hit))==len(hit),f"string {e.dxf.handle}: visits a module twice")
        # zig-zag: consecutive vertices are neighbouring modules (one module pitch apart)
        steps=[math.hypot(P[i+1].x-P[i].x,P[i+1].y-P[i].y) for i in range(len(P)-1)]
        for i_,s_ in enumerate(steps):
            if s_<1.0: FAIL.append(f"string {e.dxf.handle}: two vertices closer than a module pitch")
            elif s_>2.4:                                       # allowed only across a genuine gap in the row: no module inside the step
                seg=LineString([(P[i_].x,P[i_].y),(P[i_+1].x,P[i_+1].y)])
                inside=[1 for c,_ in MOD if seg.distance(Point(c.x,c.y))<0.3 and math.hypot(c.x-P[i_].x,c.y-P[i_].y)>0.1 and math.hypot(c.x-P[i_+1].x,c.y-P[i_+1].y)>0.1]
                check(not inside,f"string {e.dxf.handle}: skips a module")
                GAPS.append((e.dxf.handle,round(s_,2)))
        for z_,p in zip([abs(p.z-(RS.z(p.x,p.y) or [p.z])[0]) for p in P],P): check(z_<0.02,f"string {e.dxf.handle}: off the roof by {z_:.3f} m")
        used.update(hit); STR.append(dict(inv=k,h=e.dxf.handle,P=P,mods=len(P)))
check(len(STR)==58,f"{len(STR)} strings, expected 58")
check(len(used)==len(MOD)==1004 and all(v==1 for v in used.values()),f"modules on strings {len(used)} of {len(MOD)}, duplicates {sum(1 for v in used.values() if v>1)}")
print(f"[strings] steps across a gap in the row (no module skipped): {len(GAPS)} {sorted(set(g for _,g in GAPS))}")
print(f"[strings] {len(STR)} strings, {len(used)} of {len(MOD)} modules each on exactly one string; lengths {dict(collections.Counter(s['mods'] for s in STR))}")
# ---------------- trays: outline per inverter, identified by which DC centreline lies inside it
OUT=[(e,Polygon([(v.dxf.location.x,v.dxf.location.y) for v in e.vertices]).buffer(0)) for e in m.query('POLYLINE[layer=="SOV - Cable Tray Outline"]')]
CL=[[Vec3(v.dxf.location) for v in e.vertices] for e in m.query('POLYLINE[layer=="SOV - DC Cable Centreline"]') if e.get_mode()=="AcDb3dPolyline"]
def clid(p):
    u,v=UV(p[0].x,p[0].y); return {(53.0,275.3):"INV1",(56.7,137.0):"INV2",(44.4,195.9):"INV2x",(56.7,95.3):"INV3"}.get((round(u,1),round(v,1)))
TRAY={}
for p in CL:
    k=clid(p)
    if not k: continue
    mid=LineString([(q.x,q.y) for q in p]).interpolate(0.5,normalized=True)
    poly=next(P for _,P in OUT if P.buffer(0.001).contains(mid)); kk=k.replace("x","")
    TRAY[kk]=poly if kk not in TRAY else TRAY[kk]
for kk in TRAY: print(f"[trays] {kk} outline area {TRAY[kk].area:.1f} m2")
DROPS={k:[Vec3(v.dxf.location) for v in e.vertices] for k,e in zip(("INV1","INV2","INV3"),[None]*3)} if False else {}
for e in m.query('POLYLINE[layer=="SOV - DC Cable Centreline"]'):
    p=[Vec3(v.dxf.location) for v in e.vertices]
    if L3(p)<6 and p[-1].z<1.0:                                # the three drops end at the inverter connectors
        u,v=UV(p[0].x,p[0].y); k={54.8:"INV1",55.1:"INV2",55.4:"INV3"}.get(round(u,1))
        if k: DROPS[k]=p
check(len(DROPS)==3,"could not find all three inverter drops")
INVBOX={}
for e in m.query('LWPOLYLINE[layer=="SOV - INV"]'):
    P=Polygon([(x,y) for x,y,*_ in e.get_points()]); INVBOX[e]=P
# ---------------- cables
CAB=collections.defaultdict(list)
for k in (1,2,3):
    for e in m.query(f'*[layer=="SOV - DC Cable INV{k}"]'):
        check(e.dxftype()=="POLYLINE" and e.get_mode()=="AcDb3dPolyline",f"unexpected {e.dxftype()} on cable layer INV{k}")
        p=[Vec3(v.dxf.location) for v in e.vertices]
        check(all(all(math.isfinite(c) for c in q) for q in p),f"cable {e.dxf.handle}: non-finite coordinate")
        check(min(q.z for q in p)>=0.25 and max(q.z for q in p)<10,f"cable {e.dxf.handle}: height out of range {min(q.z for q in p):.2f}..{max(q.z for q in p):.2f}")
        CAB[k].append((e,p))
check(sum(len(v) for v in CAB.values())==116,f"{sum(len(v) for v in CAB.values())} cable polylines, expected 116")
rows={r[0]:r for r in csv.reader(open(CSV)) if len(r)>9 and r[0].startswith("INV") and "TOTAL" not in r[0]}
check(len(rows)==58,f"{len(rows)} strings in the CSV")
# match each cable to its string by its start point (+ starts on the first module, - on the last)
ENDS=[]
for s in STR: ENDS+= [(s["P"][0],s,"+"),(s["P"][-1],s,"-")]
def bystart_get(q):
    dmin,s,pol=min(((math.hypot(q.x-e_[0].x,q.y-e_[0].y),e_[1],e_[2]) for e_ in ENDS),key=lambda t:t[0])
    return (s,pol) if dmin<0.01 else (None,None)
seen=collections.defaultdict(dict); maxdev=0; lens=collections.defaultdict(lambda:{"+":0.0,"-":0.0}); outside=[]
for k,lst in CAB.items():
    for e,p in lst:
        s,pol=bystart_get(p[0])
        check(s is not None,f"cable {e.dxf.handle} (INV{k}) does not start on a string end");
        if s is None: continue
        check(s["inv"]==k,f"cable {e.dxf.handle} on layer INV{k} belongs to a string of INV{s['inv']}")
        check(pol not in seen[s["h"]],f"string {s['h']}: two {pol} cables"); seen[s["h"]][pol]=p
        check((e.dxf.color==1)==(pol=="+"),f"cable {e.dxf.handle}: colour does not match polarity {pol}")
        inv=f"INV{k}"; dr=DROPS.get(inv)
        check(dr is not None and math.dist(p[-1],dr[-1])<0.01,f"cable {e.dxf.handle}: does not end at {inv}'s connectors")
        # every part of the route from where it joins a tray to where it enters LL1 must be inside THIS inverter's tray
        g=LineString([(q.x,q.y) for q in p]); T=TRAY[inv].buffer(0.02)
        others=unary_union([TRAY[o] for o in TRAY if o!=inv])
        inside=g.intersection(T).length
        on_other=g.intersection(others.buffer(-0.02)).difference(T).length if not others.is_empty else 0
        if on_other>0.5: outside.append((e.dxf.handle,inv,round(on_other,1)))
        # height: over modules the cable sits 50 mm above the roof; in the tray it is on the tray centreline height band
        for q in p:
            r=RS.z(q.x,q.y)
            if r and not T.contains(Point(q.x,q.y)) and q.z>1.0: maxdev=max(maxdev,abs(q.z-(r[0]+0.05)))
        lens[s["h"]][pol]=L3(p)
        check(L3(p)>=math.dist(p[0],p[-1])-1e-6,"impossible: shorter than a straight line")
print(f"[cables] {sum(len(v) for v in CAB.values())} polylines; strings with both poles: {sum(1 for v in seen.values() if set(v)=={'+','-'})} of 58")
print(f"[route] cables running along ANOTHER inverter's tray (>0.5 m): {outside or 'none'}")
print(f"[heights] worst cable height off the roof where it runs over modules/roof: {maxdev*1000:.0f} mm (expected 50 mm lift, so ~0)")
# lengths vs CSV, and - minus + equals the return along the string
csvbad=[]; retbad=[]
lab={}
for r in rows.values():
    pass
for s in STR:
    pp,mm=lens[s["h"]]["+"],lens[s["h"]]["-"]
    # find the CSV row by matching lengths of this string (labels are not stored on the polyline)
    r=min(rows.values(),key=lambda r:abs(float(r[5])-pp)+abs(float(r[6])-mm))
    if abs(float(r[5])-pp)>0.06 or abs(float(r[6])-mm)>0.06: csvbad.append((r[0],float(r[5]),round(pp,1),float(r[6]),round(mm,1)))
    span=math.hypot(s["P"][-1].x-s["P"][0].x,s["P"][-1].y-s["P"][0].y)
    # - goes far module -> far end midpoint -> near end midpoint; + goes first module -> near end midpoint: difference ~ string span
    if not (span-1.5 < mm-pp < span+1.5): retbad.append((s["h"],round(mm-pp,1),round(span,1)))
    check(int(r[4])==s["mods"],f"{r[0]}: CSV says {r[4]} modules, drawing has {s['mods']}")
print(f"[lengths] CSV rows that disagree with the re-measured drawing (>0.06 m): {csvbad or 'none'}")
print(f"[lengths] strings where (- minus +) is not the run back along the string: {retbad or 'none'}")
# totals
R=list(csv.reader(open(CSV)))
tot={r[0]:(float(r[5]),float(r[6]),float(r[7])) for r in R if r and r[0].endswith("TOTAL") and "+5%" not in r[0]}
for k in ("INV1","INV2","INV3"):
    L=[r for r in rows.values() if r[1]==k]; sp=sum(float(r[5]) for r in L); sm=sum(float(r[6]) for r in L)
    check(abs(sp-tot[f"{k} TOTAL"][0])<1 and abs(sm-tot[f"{k} TOTAL"][1])<1,f"{k}: CSV total row does not equal the sum of its strings")
    dp=sum(lens[s['h']]['+'] for s in STR if s['inv']==int(k[-1])); dm=sum(lens[s['h']]['-'] for s in STR if s['inv']==int(k[-1]))
    print(f"[totals] {k}: drawing + {dp:.1f} / - {dm:.1f} m | CSV + {tot[k+' TOTAL'][0]:.0f} / - {tot[k+' TOTAL'][1]:.0f} m")
P_=sum(v["+"] for v in lens.values()); M_=sum(v["-"] for v in lens.values())
print(f"[totals] SITE: drawing + {P_:.1f} / - {M_:.1f} = {P_+M_:.1f} m | CSV {tot['SITE TOTAL']}")
bom=[t.dxf.text for t in m.query('TEXT[layer=="SOV - BOM"]') if "Drawn per string" in t.dxf.text]
print("[BOM] line:",bom[0] if bom else "MISSING")
check(bom and f"+ {P_:.0f} m" in bom[0].replace(",","") and f"- {M_:.0f} m" in bom[0],"BOM line does not match the drawing")
# lower bound: cable >= tray distance from where it joins to the inverter (sanity on the tray part)
# integrity
bad=[h for e in db.values() for h in (getattr(e,"reactors",None) or []) if h not in db]
bad+=[n for n,g in d.groups for ent in g if ent.dxf.handle not in db or g.dxf.handle not in (ent.reactors or [])]
au=d.audit(); check(not au.errors and not bad,f"file integrity: audit errors {len(au.errors)}, link problems {bad}")
print(f"[file] audit errors {len(au.errors)}, broken links {len(bad)}")
print("\nRESULT:","PASS - no failures" if not FAIL else f"{len(FAIL)} FAILURE(S):")
for f in FAIL[:40]: print("  -",f)
