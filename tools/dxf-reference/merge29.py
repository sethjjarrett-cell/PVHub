"""Step 29: merge PVcase roof 6102E (south strip of roof 3) into roof 477E so roof 3 is one PVcase roof.
Coplanar roofs (3 deg, falling east). Groups, reactors and edge indices kept consistent; nothing else touched."""
import sys, math, ezdxf
from ezdxf.math import Vec3
from shapely.geometry import Polygon
src,dst=sys.argv[1],sys.argv[2]
doc=ezdxf.readfile(src); msp=doc.modelspace(); db=doc.entitydb
A_ID="3fbfc821-a6e4-4848-8790-08da829db13c"; B_ID="4abff05e-3cc9-42be-b4f1-ee7ece507789"
A_GEN="d31d1bad-26a9-4eed-afde-625b3e0d1b08"
GA="Roof Model 0d815ce0-a3f6-4824-880b-01c3115c610c"; GB="Roof Model 9064dcf3-d9a4-4dd2-89a8-f12ab84d7547"
A=db["477E"]; B=db["6102E"]
def xd(e): return {app:[t for t in tags if t.code!=1001] for app,tags in (e.xdata.data.items() if e.xdata else [])}
def setx(e,app,val): e.set_xdata(app,[(1000,str(val))])
def refs(e,rid): return e.xdata is not None and rid in str(e.xdata.data)
# ---------------- 1. merged outline (exact union of two coplanar outlines)
pa=[(x,y) for x,y,*_ in A.get_points()]; pb=[(x,y) for x,y,*_ in B.get_points()]
from shapely.geometry import Point
ext=Polygon(pa).exterior; snapped=0
for i,p in enumerate(pb):                                     # the joint vertices sit 0.07 mm off 477E's edge: snap them on
    if ext.distance(Point(p))<0.001:
        near=min(pa,key=lambda q:math.dist(q,p))
        q=near if math.dist(near,p)<0.001 else ext.interpolate(ext.project(Point(p))).coords[0]
        pb[i]=(q[0],q[1]); snapped+=1
print("joint vertices snapped:",snapped)
U=Polygon(pa).union(Polygon(pb),grid_size=1e-5)
assert U.geom_type=="Polygon" and len(U.interiors)==0, U.geom_type
ring=list(U.exterior.coords)[:-1]
orig=pa+pb                                                    # the grid moves points by <0.01 mm: put back the exact originals
ring=[min(orig,key=lambda q:math.dist(q,p)) if min(math.dist(q,p) for q in orig)<1e-4 else p for p in ring]
assert all(min(math.dist(q,p) for q in orig)<1e-9 for p in ring), "union produced a vertex that is not an original corner"
def area(p): return 0.5*sum(p[i][0]*p[(i+1)%len(p)][1]-p[(i+1)%len(p)][0]*p[i][1] for i in range(len(p)))
if (area(ring)>0)!=(area(pa)>0): ring=ring[::-1]
k=min(range(len(ring)),key=lambda i:math.dist(ring[i],pa[0])); ring=ring[k:]+ring[:k]
clean=[]                                                      # drop exact duplicates / perfectly collinear points only
for i,p in enumerate(ring):
    a,b=ring[i-1],ring[(i+1)%len(ring)]
    cross=(p[0]-a[0])*(b[1]-p[1])-(p[1]-a[1])*(b[0]-p[0])
    if math.dist(p,a)>1e-6 and abs(cross)>1e-9: clean.append(p)
ring=clean; n=len(ring)
assert math.dist(ring[0],pa[0])<1e-6
def edge_index(p,q):
    for i in range(n):
        if math.dist(ring[i],p)<1e-6 and math.dist(ring[(i+1)%n],q)<1e-6: return i
    return None
old_edges=[(pa[i],pa[(i+1)%len(pa)]) for i in range(len(pa))]
emap={i:edge_index(*old_edges[i]) for i in range(len(pa))}
print("merged outline:",n,"vertices; old 477E edge -> new edge:",emap)
# ---------------- 2. the roof plane, from the existing top faces of both roof meshes
pts=[]
for h in ("4794","6106A","6108A"):
    for v in db[h].vertices:
        if not v.is_face_record and v.dxf.location.z>1: pts.append(Vec3(v.dxf.location))
import numpy as np
M=np.array([[p.x,p.y,1.0] for p in pts]); z=np.array([p.z for p in pts]); cf,*_=np.linalg.lstsq(M,z,rcond=None)
pz=lambda x,y: cf[0]*x+cf[1]*y+cf[2]
res=max(abs(pz(p.x,p.y)-p.z) for p in pts); print(f"plane fitted to {len(pts)} mesh points, worst residual {res*1000:.1f} mm")
assert res<0.01
# ---------------- 3. roof outline
A.set_points(ring,format="xy"); A.closed=True
# ---------------- 4. height labels: one per edge, at the edge midpoint, height off the plane
hA={int(xd(e)["PVcaseRM EdgeIndex"][0].value):e for e in msp.query('MTEXT[layer=="PVcaseRM Roof Height"]') if refs(e,A_ID)}
tmpl=hA[2]; used=set()
for old,e in hA.items():
    new=emap.get(old)
    if new is None: continue
    used.add(new); setx(e,"PVcaseRM EdgeIndex",new)
spare=[hA[o] for o in hA if emap.get(o) is None]
for i in range(n):
    p,q=ring[i],ring[(i+1)%n]; mx,my=(p[0]+q[0])/2,(p[1]+q[1])/2; zz=pz(mx,my)
    if i in used:
        e=next(e for e in hA.values() if int(xd(e)["PVcaseRM EdgeIndex"][0].value)==i)
    else:
        e=spare.pop() if spare else None
        if e is None: e=tmpl.copy(); msp.add_entity(e)
        setx(e,"PVcaseRM EdgeIndex",i)
    e.dxf.insert=Vec3(mx,my,zz); e.text=f"+{zz:.2f}"; setx(e,"PVcaseRM Height",repr(float(zz)))
# ---------------- 5. slope arrow: same two sides, renumbered
for h in ("47A5","47A9"):
    e=db[h]; x=xd(e)
    for app in ("PVcaseRM FirstSideIndex","PVcaseRM SecondSideIndex"):
        setx(e,app,emap[int(x[app][0].value)])
# ---------------- 6. edge offsets: renumber; the old south-edge offset keeps only the stretch still on the outline
for e in msp.query('POLYLINE[layer=="PVcaseRM Offset"]'):
    if not refs(e,A_ID): continue
    old=int(xd(e)["PVcaseRM EdgeIndex"][0].value)
    if emap.get(old) is not None: setx(e,"PVcaseRM EdgeIndex",emap[old]); continue
    # old edge 2 (south, along the joint): the joint part is now inside the roof; keep the east stretch only
    vs=[v for v in e.vertices]; P=[Vec3(v.dxf.location) for v in vs]
    j=next(i for i in range(n) if math.dist(ring[(i+1)%n],old_edges[old][1])<1e-6)     # new edge ending where the old one ended
    s,t=Vec3(*ring[j],P[0].z),Vec3(*ring[(j+1)%n],P[0].z)
    u=(t-s).normalize(); d_in=P[2]-P[1]                       # old strip: [joint end, east end, inner east, inner west]
    d_perp=d_in-u*d_in.dot(u)                                 # straight 1 m inward at the new west end
    newpts=[s,t,P[2],s+d_perp]
    for v,p in zip(vs,newpts): v.dxf.location=p
    setx(e,"PVcaseRM EdgeIndex",j)
    print("offset on the joint trimmed to the remaining edge",j)
# ---------------- 7. one 3D roof mesh for the merged roof (walls + bottom + top), in 477E's roof group
def earclip(poly):
    idx=list(range(len(poly))); tris=[]
    def cross(o,a,b): return (a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0])
    sgn=1 if area(poly)>0 else -1
    while len(idx)>3:
        for k_ in range(len(idx)):
            i0,i1,i2=idx[k_-1],idx[k_],idx[(k_+1)%len(idx)]
            a,b,c=poly[i0],poly[i1],poly[i2]
            if sgn*cross(a,b,c)<=1e-12: continue
            if any(sgn*cross(a,b,poly[j])>=0 and sgn*cross(b,c,poly[j])>=0 and sgn*cross(c,a,poly[j])>=0 for j in idx if j not in (i0,i1,i2)): continue
            tris.append((i0,i1,i2)); idx.pop(k_); break
        else: raise RuntimeError("ear clipping failed")
    tris.append(tuple(idx)); return tris
old_mesh=db["4794"]
attrs={k:old_mesh.dxf.get(k) for k in ("layer","color","linetype","lineweight") if old_mesh.dxf.hasattr(k)}
mesh=msp.add_polyface(dxfattribs=attrs)
bot=[Vec3(x,y,0.0) for x,y in ring]; top=[Vec3(x,y,pz(x,y)) for x,y in ring]
faces=[]
for i in range(n):
    j=(i+1)%n; faces.append([bot[i],bot[j],top[j],top[i]])
for t in earclip(ring): faces.append([bot[t[0]],bot[t[1]],bot[t[2]]]); faces.append([top[t[0]],top[t[1]],top[t[2]]])
mesh.append_faces(faces); mesh.optimize()
for app,tags in old_mesh.xdata.data.items(): mesh.set_xdata(app,[(t.code,t.value) for t in tags if t.code!=1001])
gA=doc.groups.get(GA); members=[e for e in gA if e.dxf.handle!=old_mesh.dxf.handle]+[mesh]
gA.set_data(members)
# ---------------- 8. remove roof 6102E and everything that belongs only to it
doc.groups.delete(GB)
gone=[e for e in list(msp) if e.dxf.handle!="6102E" and refs(e,B_ID) and e.dxf.layer!="PVcaseRM Modules"]
summary=sorted(set((e.dxftype(),e.dxf.layer,sum(1 for g in gone if g.dxftype()==e.dxftype() and g.dxf.layer==e.dxf.layer)) for e in gone))
for e in gone+[B,old_mesh]: msp.delete_entity(e)
print("removed:",summary,"+ roof 6102E outline + the old 477E mesh + group",GB)
# ---------------- 9. the 6 modules generated on 6102E now belong to roof 477E's area and current generation
nmod=0
for e in msp.query('INSERT[layer=="PVcaseRM Modules"]'):
    if refs(e,B_ID):
        setx(e,"PVcaseRM PvAreaID",A_ID); setx(e,"PVcaseRM GenerationId",A_GEN); nmod+=1
print("modules re-tagged to roof 477E:",nmod)
doc.saveas(dst,fmt="bin")
