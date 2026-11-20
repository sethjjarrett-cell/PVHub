"""Step 30: zig-zag stringing (low loop area) and every string's + and - DC cable drawn along the module run,
into its inverter's tray, along the tray centreline and down the inverter drop. One layer per inverter.
Existing string polylines are edited in place (no deletions). Exports a per-string length schedule (CSV)."""
import sys, json, math, csv, collections, ezdxf
from ezdxf.math import Vec3, OCS
from shapely.geometry import LineString, Point, Polygon
from shapely.strtree import STRtree
import os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from roofsurf import RoofSurface
src,dst,csvf=sys.argv[1],sys.argv[2],sys.argv[3]
doc=ezdxf.readfile(src); msp=doc.modelspace(); db=doc.entitydb; RS=RoofSurface(doc)
from site_frame import U0,V0; th=math.radians(2.0); E=(math.cos(th),math.sin(th)); N=(-math.sin(th),math.cos(th))
UV=lambda x,y:(x*E[0]+y*E[1]-U0, x*N[0]+y*N[1]-V0)
XY=lambda u,v:((u+U0)*E[0]+(v+V0)*N[0], (u+U0)*E[1]+(v+V0)*N[1])
L3=lambda p:sum(math.dist(a,b) for a,b in zip(p,p[1:]))
# ---------------- strings and labels (same numbering as the MPPT table)
S=json.load(open("strings.json"))
for s in S:
    if s["old"]: s["label"]=s["old"]
new=[s for s in S if not s["old"]]
m7=sorted([s for s in S if s["inv"]==3 and s.get("label","").startswith("INV3-MPPT7")]+new,key=lambda s:(-round(s["y"]),s["x"]))
for i,s in enumerate(m7,1): s["label"]=f"INV3-MPPT7-S{i}"
for s in S: assert s["h"] in db and db[s["h"]].dxftype()=="LWPOLYLINE", s["h"]
# ---------------- modules
C0=[(0,0,0),(2.278,0,0),(2.278,-1.134,0),(0,-1.134,0)]
MOD=[]
for e in msp.query('INSERT[layer=="PVcaseRM Modules"]'):
    c=[e.matrix44().transform(Vec3(*q)) for q in C0]; ctr=sum(c,Vec3())/4
    MOD.append((ctr,Vec3(e.dxf.extrusion).normalize()))
tree=STRtree([Point(m[0].x,m[0].y) for m in MOD])
# ---------------- trays (3D centrelines from the drawing) and drops
DC=[[Vec3(v.dxf.location) for v in e.vertices] for e in msp.query('POLYLINE[layer=="SOV - DC Cable Centreline"]') if e.get_mode()=="AcDb3dPolyline"]
def find(u,v,t=0.3): return next(p for p in DC if math.hypot(UV(p[0].x,p[0].y)[0]-u,UV(p[0].x,p[0].y)[1]-v)<t)
T={"INV1":find(53.02,275.26),"INV2":find(56.66,136.96),"X":find(44.44,195.88),"INV3":find(56.66,95.29)}
DROP={"INV1":find(54.80,223.70),"INV2":find(55.10,221.875),"INV3":find(55.40,220.05)}
def g2(p3): return LineString([(p.x,p.y) for p in p3])
def at(p3,s):                                                  # 3D point at plan distance s along a 3D polyline
    acc=0
    for a,b in zip(p3,p3[1:]):
        l=math.hypot(b.x-a.x,b.y-a.y)
        if l<1e-9:
            if acc>=s: return a
            continue
        if acc+l>=s-1e-9: f=(s-acc)/l; return a+(b-a)*f
        acc+=l
    return p3[-1]
def piece(p3,s0,s1):                                           # the 3D polyline between plan distances s0 and s1 (either order)
    rev=s0>s1; a,b=(s1,s0) if rev else (s0,s1); out=[at(p3,a)]; acc=0
    for i in range(len(p3)-1):
        l=math.hypot(p3[i+1].x-p3[i].x,p3[i+1].y-p3[i].y); acc+=l
        if a<acc<b or (l<1e-9 and a<acc<=b): out.append(p3[i+1])
    out.append(at(p3,b)); return out[::-1] if rev else out
def to_inverter(k,pt):
    """shortest way from a point into inverter k's tray and on to the inverter: (entry point, 3D path along tray+drop)"""
    p=Point(pt.x,pt.y); g=g2(T[k]); s=g.project(p); path=piece(T[k],s,g.length)+DROP[k][1:]; best=(g.distance(p)+L3(path),at(T[k],s),path)
    if k=="INV2":
        gx=g2(T["X"]); sx=gx.project(p); jx=Point(XY(57.90,195.88)); sj=gx.project(jx); st=g.project(jx)
        path2=piece(T["X"],sx,sj)+piece(T[k],st,g.length)[1:]+DROP[k][1:]
        tot=gx.distance(p)+L3(path2)
        if tot<best[0]: best=(tot,at(T["X"],sx),path2)
    return best
def via_axis(k,pt,d):
    """cable leaves the string end along the string axis (down the modules) until it meets inverter k's tray"""
    ray=LineString([(pt.x,pt.y),(pt.x+d.x*400,pt.y+d.y*400)]); best=None
    for key in ([k,"X"] if k=="INV2" else [k]):
        g=g2(T[key]); I=ray.intersection(g)
        pts=[I] if I.geom_type=="Point" else [q for q in getattr(I,"geoms",[]) if q.geom_type=="Point"]
        for q in pts:
            run=math.hypot(q.x-pt.x,q.y-pt.y); sq=g.project(q)
            if key=="X":
                gt=g2(T[k]); jx=Point(XY(57.90,195.88)); path=piece(T["X"],sq,g.project(jx))+piece(T[k],gt.project(jx),gt.length)[1:]+DROP[k][1:]
            else: path=piece(T[k],sq,g.length)+DROP[k][1:]
            tot=run+L3(path)
            if best is None or run<best[3]: best=(tot,at(T[key],sq),path,run)      # join at the FIRST crossing along the string axis
    return best
def roofpt(x,y,lift=0.0):
    r=RS.z(x,y); return Vec3(x,y,(r[0] if r else 0)+lift)
# ---------------- layers
COL={1:3,2:5,3:2}
for k in (1,2,3):
    L=f"SOV - DC Cable INV{k}"
    if L not in doc.layers: doc.layers.add(L,color=COL[k])
    for e in list(msp.query(f'*[layer=="{L}"]')): msp.delete_entity(e)
rows=[]; summ=collections.defaultdict(lambda:[0,0.0,0.0])
for s in S:
    k=f"INV{s['inv']}"; e=db[s["h"]]
    o=e.ocs(); U=[o.to_wcs(Vec3(x,y,e.dxf.elevation)) for x,y,*_ in e.get_points()]
    g=LineString([(p.x,p.y) for p in U])
    idx=[i for i in tree.query(g.buffer(0.15)) if Point(MOD[i][0].x,MOD[i][0].y).distance(g)<0.12]
    assert len(idx)==s["mods"], (s["label"],len(idx),s["mods"])
    # string axis from the longest leg of the U
    legs=sorted(((U[i],U[i+1]) for i in range(len(U)-1)),key=lambda ab:-math.hypot(ab[1].x-ab[0].x,ab[1].y-ab[0].y))
    ax=Vec3(legs[0][1].x-legs[0][0].x,legs[0][1].y-legs[0][0].y,0).normalize(); pe=Vec3(-ax.y,ax.x,0)
    c0=sum((MOD[i][0] for i in idx),Vec3())/len(idx)
    ts=lambda p:(p-c0).dot(ax); ss=lambda p:(p-c0).dot(pe)
    rowA=sorted([i for i in idx if ss(MOD[i][0])<0],key=lambda i:ts(MOD[i][0])); rowB=sorted([i for i in idx if ss(MOD[i][0])>=0],key=lambda i:ts(MOD[i][0]))
    assert len(rowA)==len(rowB), (s["label"],len(rowA),len(rowB))
    cols=list(zip(rowA,rowB))
    # which end of the string is nearer its inverter (counting tray distance)
    endA=sum((MOD[i][0] for i in cols[0]),Vec3())/2; endB=sum((MOD[i][0] for i in cols[-1]),Vec3())/2
    dA=Vec3(endA.x-c0.x,endA.y-c0.y,0).normalize(); dB=Vec3(endB.x-c0.x,endB.y-c0.y,0).normalize()
    oA=via_axis(k,endA,dA); oB=via_axis(k,endB,dB)
    if oA is None and oB is None: raise RuntimeError(f"{s['label']}: neither end of the string lines up with its tray")
    if oA is None or (oB is not None and oB[0]<oA[0]): cols=cols[::-1]; ROUTE=oB
    else: ROUTE=oA
    # zig-zag through module centres: A1 B1 | B2 A2 | A3 B3 | ...  (+ at the tray end, - at the far end)
    zz=[]
    for j,(a,b) in enumerate(cols): zz+= [a,b] if j%2==0 else [b,a]
    P=[MOD[i][0] for i in zz]; nrm=MOD[zz[0]][1]
    oc=OCS(nrm); q=[oc.from_wcs(p) for p in P]
    e.dxf.extrusion=tuple(nrm); e.dxf.elevation=sum(v.z for v in q)/len(q); e.set_points([(v.x,v.y) for v in q],format="xy"); e.closed=False
    # cables
    plus0=P[0]; minus0=P[-1]
    near=sum((MOD[i][0] for i in cols[0]),Vec3())/2           # string end at the tray side (between its two rows)
    tot,entry,path,run=ROUTE
    lift=0.05
    ret=[roofpt(minus0.x,minus0.y,lift)]                        # - home-run back along the string's midline, on the modules
    far=sum((MOD[i][0] for i in cols[-1]),Vec3())/2
    ret+=[roofpt(far.x,far.y,lift),roofpt(near.x,near.y,lift)]
    entry_seg=[roofpt(near.x,near.y,lift),entry]
    plus=[roofpt(plus0.x,plus0.y,lift),roofpt(near.x,near.y,lift)]+[entry]+path[1:]
    minus=ret+[entry]+path[1:]
    L=f"SOV - DC Cable INV{s['inv']}"
    msp.add_polyline3d(plus,dxfattribs={"layer":L,"color":1})
    msp.add_polyline3d(minus,dxfattribs={"layer":L,"color":7})
    lp,lm=L3(plus),L3(minus)
    rows.append(dict(string=s["label"],inverter=k,mppt=s["label"].split("-")[1],modules=s["mods"],row=s["row"],plus_m=round(lp,1),minus_m=round(lm,1),total_m=round(lp+lm,1),
                     along_modules_m=round(L3(ret),1),to_tray_m=round(L3(entry_seg),1),tray_and_drop_m=round(L3([entry]+path[1:]),1)))
    summ[k][0]+=1; summ[k][1]+=lp+lm; summ[k][2]+=s["mods"]*0.595
rows.sort(key=lambda r:(r["inverter"],int(r["mppt"][4:]),r["string"]))
with open(csvf,"w",newline="") as f:
    w=csv.writer(f)
    w.writerow(["String","Inverter","MPPT","Row","Modules","+ cable (m)","- cable (m)","Total both poles (m)","- return along modules (m)","String end to tray (m)","Tray + drop (m)"])
    for r in rows: w.writerow([r["string"],r["inverter"],r["mppt"],r["row"],r["modules"],r["plus_m"],r["minus_m"],r["total_m"],r["along_modules_m"],r["to_tray_m"],r["tray_and_drop_m"]])
    w.writerow([])
    for k,(n,l,kwp) in sorted(summ.items()):
        pp=sum(r["plus_m"] for r in rows if r["inverter"]==k); mm=sum(r["minus_m"] for r in rows if r["inverter"]==k)
        w.writerow([f"{k} TOTAL","","","",f"{n} strings",f"{pp:.0f}",f"{mm:.0f}",f"{l:.0f}","","",f"{l/kwp:.1f} m/kWp"])
    tl=sum(v[1] for v in summ.values()); tk=sum(v[2] for v in summ.values())
    PP=sum(r["plus_m"] for r in rows); MM=sum(r["minus_m"] for r in rows)
    w.writerow(["SITE TOTAL","","","","58 strings",f"{PP:.0f}",f"{MM:.0f}",f"{tl:.0f}","","",f"{tl/tk:.1f} m/kWp"])
    w.writerow(["SITE TOTAL +5% (ordering)","","","","",f"{math.ceil(PP*1.05/10)*10}",f"{math.ceil(MM*1.05/10)*10}",f"{math.ceil(tl*1.05/10)*10}","","",""])
    w.writerow(["Geometric lengths from the drawing (3D). Add terminations/slack (e.g. +5%) for ordering. Module-to-module jumpers are module leads and are not included."])
doc.saveas(dst,fmt="bin")
for k,(n,l,kwp) in sorted(summ.items()): print(f"{k}: {n} strings, {l:.0f} m both poles, {l/kwp:.1f} m/kWp, avg {l/n:.0f} m per string")
tl=sum(v[1] for v in summ.values()); print(f"SITE: {tl:.0f} m, {tl/sum(v[2] for v in summ.values()):.1f} m/kWp")
