"""Step 28: from step 25, ONLY (1) modules flush with the roof and (2) PV allowed areas on their roof planes.
No entities added or deleted, no hatches touched, hatch-linked polylines skipped."""
import sys, math, collections, ezdxf
from ezdxf.math import Vec3, OCS
from shapely.geometry import LineString
import os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from roofsurf import RoofSurface
src,dst,mode=sys.argv[1],sys.argv[2],sys.argv[3]
doc=ezdxf.readfile(src); msp=doc.modelspace(); RS=RoofSurface(doc)
def pz(n,p0,x,y): return p0.z-(n.x*(x-p0.x)+n.y*(y-p0.y))/n.z
def face(x,y):
    r=RS.z(x,y)
    return (RS.faces[r[2]][1],RS.faces[r[2]][2]) if r else None
log=collections.Counter()
C0=[(0,0,0),(2.278,0,0),(2.278,-1.134,0),(0,-1.134,0)]
worst=0
for e in msp.query('INSERT[layer=="PVcaseRM Modules"]'):
    c=[e.matrix44().transform(Vec3(*q)) for q in C0]; f=[face(p.x,p.y) for p in c]
    if not all(f): continue
    n,p0=max(f,key=lambda t:sum(1 for g in f if abs(g[0].dot(t[0]))>0.9999))
    dz=[p.z-pz(n,p0,p.x,p.y) for p in c]
    if max(abs(z) for z in dz)<=0.005: continue
    if abs(Vec3(e.dxf.extrusion).normalize().dot(n))>0.99995:
        o=e.ocs(); e.dxf.insert=o.from_wcs(o.to_wcs(Vec3(e.dxf.insert))-Vec3(0,0,sum(dz)/4)); log["modules moved vertically"]+=1
    else:
        t=[Vec3(p.x,p.y,pz(n,p0,p.x,p.y)) for p in c]; o=OCS(n); a,b=o.from_wcs(t[0]),o.from_wcs(t[1])
        e.dxf.extrusion=tuple(n); e.dxf.insert=a; e.dxf.rotation=math.degrees(math.atan2(b.y-a.y,b.x-a.x)); log["modules re-tilted"]+=1
    c2=[e.matrix44().transform(Vec3(*q)) for q in C0]
    worst=max(worst,max(math.hypot(a.x-b.x,a.y-b.y) for a,b in zip(c,c2)),max(abs(p.z-pz(n,p0,p.x,p.y)) for p in c2))
if mode=="modules+areas":
    for e in msp.query('LWPOLYLINE[layer=="SOV - PV Allowed Area (DVP S-9002 to 9004)"]'):
        if e.reactors: log["allowed areas skipped (linked to a hatch)"]+=1; continue
        o=e.ocs(); el=e.dxf.elevation; P=[o.to_wcs(Vec3(x,y,el)) for x,y,*_ in e.get_points()]
        f=[face(p.x,p.y) for p in P]; have=[g for g in f if g]
        if len(have)<len(P): log["allowed areas skipped (not fully over a roof)"]+=1; continue
        n,p0=have[0]
        if any(abs(pz(n,p0,p.x,p.y)-RS.z(p.x,p.y)[0])>0.02 for p in P): log["allowed areas skipped (cross roof planes)"]+=1; continue
        no=OCS(n); src_pts=e.get_points("xyseb"); q=[no.from_wcs(Vec3(p.x,p.y,pz(n,p0,p.x,p.y))) for p in P]
        e.dxf.extrusion=tuple(n); e.dxf.elevation=sum(v.z for v in q)/len(q)
        e.set_points([(v.x,v.y,s[2],s[3],s[4]) for v,s in zip(q,src_pts)],format="xyseb"); log["allowed areas laid on their roof plane"]+=1
doc.saveas(dst,fmt="bin")
for k,v in sorted(log.items()): print(f"  {k}: {v}")
print(f"  worst module plan shift / residual height: {worst*1000:.1f} mm")
