"""Step 20: INV2/INV3 swap at the roof 5/3 junction, all three trays into LL1 over the door head,
B extended to S11, tray layers rebuilt clean. Coordinates in the 2-degree building grid (u east, v north),
relative to U0/V0. Existing lane positions are copied from the user's file, not moved."""
import sys, json, math, ezdxf
from ezdxf.math import Vec3
from shapely.geometry import LineString, Point
from shapely.ops import unary_union
import os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from roofsurf import RoofSurface
src,dst=sys.argv[1],sys.argv[2]
doc=ezdxf.readfile(src); msp=doc.modelspace()
from site_frame import U0,V0
th=math.radians(2.0); E=(math.cos(th),math.sin(th)); N=(-math.sin(th),math.cos(th))
def UV(x,y): return (x*E[0]+y*E[1]-U0, x*N[0]+y*N[1]-V0)
def XY(u,v): u+=U0; v+=V0; return (u*E[0]+v*N[0], u*E[1]+v*N[1])
TL="SOV - Cable Tray Outline"; CLL="SOV - DC Cable Centreline"; ATL="SOV - AC Cable Tray Outline"; ACL="SOV - AC RETICULATION"
if ATL not in doc.layers: doc.layers.add(ATL,color=1)
doc.layers.get(CLL).dxf.linetype="DASHED"
removed={}
for L_ in (TL,CLL,ATL,ACL):
    for e in list(msp.query(f'*[layer=="{L_}"]')):
        removed[e.dxftype()]=removed.get(e.dxftype(),0)+1; msp.delete_entity(e)
RS=RoofSurface(doc)
from shapely.geometry import Polygon
# ---- ASSUMED LEVELS (no section available - confirm on site): every figure below is an estimate
Z_FLOOR=0.00                  # LL1, LL3 and the service yard are at ground level (z = 0) inside / beside the mall - confirmed by the designer
Z_HEAD=Z_FLOOR+2.10+0.15      # tray over a door head: 2.1 m door + 150 mm clearance
Z_ENTRY=Z_FLOOR+0.60          # inverter underside: Sungrow requires >=600 mm below the unit (UM Ver13 4.2.4), so its connectors sit at about floor + 0.6 m
Z_LOOP=Z_FLOOR+0.30           # cables tied off 300-350 mm below the DC connectors (UM 4.2.3), so they run under the unit at about floor + 0.3 m
Z_AC_IN=Z_HEAD+0.25           # inside LL1 the AC runs one tier above the DC trays so its laterals cross over them
Z_DBIN=Z_FLOOR+0.30           # DB bottom entry (assumed)
PARA_H=0.50                   # parapet height above the higher roof either side
def rect(u0,u1,v0,v1): return Polygon([XY(u0,v0),XY(u1,v0),XY(u1,v1),XY(u0,v1)])
PARAPETS=[("wall between roof 5 and the west roof / yard",rect(42.50,66.76,215.32,215.52)),
          ("joint west roof / pitched roof",rect(42.90,49.94,231.60,231.80)),
          ("joint pitched roof / north-west roof",rect(42.90,49.40,246.90,247.50)),
          ("north-west roof east edge",rect(63.70,63.90,295.30,334.80)),
          ("apex of the pitched roof",rect(42.90,51.70,239.10,239.50))]
YARD=rect(51.70,60.00,215.52,224.50)          # yard + LL1: trays at door-head level
LL3IN=rect(73.40,77.10,323.20,330.40)         # inside LL3 and its north wall: door-head level
LL3APP=rect(63.90,80.00,330.40,336.00)        # between the north-west roof and LL3: on the slab
BOUND=unary_union([f[0].exterior for f in RS.faces]+[P.exterior for _,P in PARAPETS]+[YARD.exterior,LL3IN.exterior,LL3APP.exterior])
def roofmax(u,v,r=0.35):
    near=[RS.z(*XY(u+du,v+dv)) for du in (-r,0,r) for dv in (-r,0,r)]
    near=[z[0] for z in near if z]
    return max(near) if near else Z_FLOOR
Z_DOOR=None
def zfix(x,y):
    u,v=UV(x,y)
    if YARD.contains(Point(x,y)) or LL3IN.contains(Point(x,y)): return Z_HEAD
    if LL3APP.contains(Point(x,y)): return Z_FLOOR+0.05
    near=[RS.z(*XY(u+du,v+dv)) for du in (-0.5,-0.25,0,0.25,0.5) for dv in (-0.5,-0.25,0,0.25,0.5)]
    near=[z[0] for z in near if z]
    if near: return max(near)                               # an upstand between two roofs: bridge at the higher one
    return RS.z(*XY(49.0,224.0))[0]                         # the void beside the lower roof: lower-roof level
OVR={}
def zat(x,y,key):
    u,v=UV(x,y)
    for u0,u1,v0,v1,z in OVR.get(key,[]):
        if u0<u<u1 and v0<v<v1: return z
    for _,P in PARAPETS:
        if P.contains(Point(x,y)): return roofmax(u,v,0.7)+PARA_H
    if YARD.contains(Point(x,y)) or LL3IN.contains(Point(x,y)): return Z_HEAD
    r=RS.z(x,y)
    return r[0] if r else zfix(x,y)
def simplify3d(pts,tol=0.02,closed=False):
    """Douglas-Peucker in 3D: keeps corners and real level changes, drops points on straight runs"""
    if closed and len(pts)>3:
        if math.dist(pts[0],pts[-1])<1e-6: pts=pts[:-1]
        k=max(range(len(pts)),key=lambda i:math.dist(pts[i],pts[0]))       # split the ring at its farthest point
        a=simplify3d(pts[:k+1],tol); b=simplify3d(pts[k:]+[pts[0]],tol)
        return a[:-1]+b[:-1]
    if len(pts)<3: return list(pts)
    A,B=pts[0],pts[-1]; AB=[B[i]-A[i] for i in range(3)]; L2=sum(c*c for c in AB)
    def dist(P):
        if L2<1e-12: return math.dist(P,A)
        t=sum((P[i]-A[i])*AB[i] for i in range(3))/L2; t=max(0,min(1,t))
        return math.dist(P,[A[i]+t*AB[i] for i in range(3)])
    i,dmax=max(((i,dist(pts[i])) for i in range(1,len(pts)-1)),key=lambda x:x[1])
    if dmax<=tol: return [A,B]
    return simplify3d(pts[:i+1],tol)[:-1]+simplify3d(pts[i:],tol)
def drape(coords_xy,key=None):
    g=LineString(coords_xy); ds=set([0.0,g.length]+[g.project(Point(c)) for c in coords_xy])
    ds|=set(i*0.5 for i in range(1,int(g.length/0.5)+1))                 # follow pitched and stepped roofs, not just the ends
    ip=g.intersection(BOUND); bset=set()
    for q in ([ip] if ip.geom_type=="Point" else list(getattr(ip,"geoms",[]))):
        if q.geom_type=="Point": dq=g.project(q); ds.add(dq); bset.add(round(dq,6))
    orig=set(round(g.project(Point(c)),6) for c in coords_xy)
    out=[]
    DS=sorted(ds)
    for n_,dd in enumerate(DS):
        q=g.interpolate(dd); o=round(dd,6) in orig
        hb=min(0.06,(dd-DS[n_-1])/2) if n_>0 else 0.0; ha=min(0.06,(DS[n_+1]-dd)/2) if n_+1<len(DS) else 0.0
        pb=g.interpolate(max(0,dd-hb)).coords[0]; pa=g.interpolate(min(g.length,dd+ha)).coords[0]
        if round(dd,6) not in bset:                                   # not a boundary: the height where it stands
            out.append((q.x,q.y,zat(q.x,q.y,key),o)); continue
        zb=zat(*pb,key); za=zat(*pa,key)
        if abs(zb-za)>0.05: out+=[(q.x,q.y,zb,o),(q.x,q.y,za,o)]
        else: out.append((q.x,q.y,(zb+za)/2,o))
    # merge points within 50 mm in plan (overlapping face boundaries) into one point or one clean step;
    # a real vertex of the route or outline is always kept where it is, so corners are never clipped
    res=[]; i=0
    while i<len(out):
        j=i
        while j+1<len(out) and math.hypot(out[j+1][0]-out[i][0],out[j+1][1]-out[i][1])<0.05: j+=1
        cl=out[i:j+1]; keep=next((c for c in cl if c[3]),cl[0]); x,y=keep[0],keep[1]; z0,z1=cl[0][2],cl[-1][2]
        if j==i or abs(z1-z0)<=0.05: res.append((x,y,z0 if j==i else (z0+z1)/2))
        else: res+=[(x,y,z0),(x,y,z1)]
        i=j+1
    return res
Z_DOOR=Z_HEAD
PIECES={}; RUNS=[]; log=[]; STEPS=[]
OVR["A"]=[(48.30,51.95,225.60,226.30,RS.z(*XY(52.2,225.95))[0])]
OVR["AC"]=[(51.70,60.00,215.52,224.50,Z_AC_IN)]
def tray(key,path_uv,w,tag):
    pts=[XY(*q) for q in path_uv]
    PIECES.setdefault(key,[]).append(LineString(pts).buffer(w/2,cap_style="flat",join_style="mitre",mitre_limit=5))
    cl=simplify3d(drape(pts,key))
    if key=="AC": msp.add_polyline3d(cl,dxfattribs={"layer":ACL,"lineweight":50})
    else: msp.add_polyline3d(cl,dxfattribs={"layer":CLL,"lineweight":35,"ltscale":0.1})
    if key=="AC": STEPS.extend([(a,b) for a,b in zip(cl,cl[1:]) if math.hypot(a[0]-b[0],a[1]-b[1])<1e-3 and abs(a[2]-b[2])>0.05])
    L=LineString(path_uv).length; RUNS.append(dict(key=key,tag=tag,w=w,len=L,uv=path_uv)); log.append(f"  {tag}: {L:.1f} m x {int(w*1000)} mm")
INVS={"INV1":(222.475,223.500),"INV2":(220.650,221.675),"INV3":(218.825,219.850)}; INV_U=(55.44,55.80)
DCD={k:b+0.20 for k,(a,b) in INVS.items()}     # DC drop: in the gap on the unit's north side
ACD={k:a-0.20 for k,(a,b) in INVS.items()}     # AC drop: in the gap on the unit's south side (AC box is on its right-hand side)
# one 200 mm tray per inverter; INV2 and INV3 swap lanes on the south roof so the trays never cross.
# Over the door head (door 1 opening v 216.10-216.95), south to north: INV1, INV2, INV3
V_A,V_B,V_C=216.225,216.525,216.825
# INV1: north-roof trunk (unchanged) -> west over the parapet onto the lower roof -> south -> over the wall onto roof 5
#       -> east along the north wall band -> north into the yard -> west over the door head -> up the inverter wall
tray("A",[(53.02,275.26),(53.02,225.95),(48.50,225.95),(48.50,214.455),(57.50,214.455),(57.50,V_A),(54.80,V_A),(54.80,DCD["INV1"])],0.2,"INV1")
# INV2: west lane from S11 -> jog into the middle-roof gap -> straight on north to the door; plus the cross tray
tray("B",[(56.66,136.96),(56.66,158.52),(57.90,158.52),(57.90,V_B),(55.10,V_B),(55.10,DCD["INV2"])],0.2,"INV2 trunk: west lane S11-S15, middle gap, on to the door")
tray("B",[(44.44,195.88),(64.84,195.88)],0.2,"INV2 middle-roof cross tray (unchanged)")
# INV3: west lane for S1-S10 (unchanged) -> dogleg to the east lane between S10 and S11 -> north -> east at the old
#       INV2 jog band -> east-side trunk (unchanged) -> west along the roof 5 north wall -> yard -> door
tray("C",[(56.66,95.29),(56.66,135.40),(57.06,135.40),(57.06,158.12),(65.10,158.12),(65.10,214.455),(58.20,214.455),(58.20,V_C),(55.40,V_C),(55.40,DCD["INV3"])],0.2,"INV3")
# AC: one 300 mm tray (indicative) from the inverters, out beside the LL1 door head (south of the DC trays, same wall),
#     round the LL1 corner onto roof 5 inside INV1's tray, north up the lower roof under INV1's step-down, then the
#     west roofs to the north end, east to LL3 and in over its door head to DB Landlord 3
tray("AC",[(55.65,ACD["INV1"]),(55.65,215.77),(56.45,215.77),(56.45,214.95),(49.00,214.95),(49.00,229.00),(47.50,229.00),(47.50,332.00),(73.65,332.00),(73.65,329.70),(74.55,329.70),(74.55,324.50)],0.3,"AC INV1 -> DB Landlord 3")
for key,polys in PIECES.items():
    U=unary_union(polys).buffer(0.0005,join_style="mitre").buffer(-0.0005,join_style="mitre").simplify(0.0005)
    geoms=[U] if U.geom_type=="Polygon" else list(U.geoms)
    for G in geoms:
        for ring in [G.exterior]+list(G.interiors):
            msp.add_polyline3d(simplify3d(drape(list(ring.coords),key),closed=True),close=True,dxfattribs={"layer":ATL if key=="AC" else TL,"lineweight":50})
    log.append(f"  outline {key}: {len(geoms)} closed shape(s)")
# ---- drops: from each tray down the wall to the floor, across, and up into the underside entry
DROPS=[]
def poly3(layer,pts,tag):
    msp.add_polyline3d(pts,dxfattribs={"layer":layer,"lineweight":35 if layer==CLL else 50})
    DROPS.append((tag,sum(math.dist(p,q) for p,q in zip(pts,pts[1:]))))
UW=55.65; UC=(INV_U[0]+INV_U[1])/2
for k,(a0,a1) in INVS.items():
    ut={"INV1":54.80,"INV2":55.10,"INV3":55.40}[k]; vd=DCD[k]; vc=(a0+a1)/2
    # DC: tray -> across to the wall at tray level -> down the wall in the gap -> under the unit -> up into the connectors
    poly3(CLL,[(*XY(ut,vd),Z_HEAD),(*XY(UW,vd),Z_HEAD),(*XY(UW,vd),Z_LOOP),(*XY(UC,vc),Z_LOOP),(*XY(UC,vc),Z_ENTRY)],f"{k} DC drop")
for k in ("INV2","INV3"):
    a0,a1=INVS[k]; va=ACD[k]
    # INV2/INV3 AC: out of the AC box, down to the floor and across in floor trunking to the bottom of DB Landlord 1
    poly3(ACL,[(*XY(UC,a0+0.05),Z_ENTRY),(*XY(UC,a0+0.05),Z_LOOP),(*XY(UW,va),Z_LOOP),(*XY(UW,va),Z_FLOOR+0.05),(*XY(52.28,va),Z_FLOOR+0.05),(*XY(52.28,va),Z_DBIN)],f"{k} AC to DB Landlord 1")
a0,a1=INVS["INV1"]
poly3(ACL,[(*XY(UC,a0+0.05),Z_ENTRY),(*XY(UC,a0+0.05),Z_LOOP),(*XY(UW,ACD["INV1"]),Z_LOOP),(*XY(UW,ACD["INV1"]),Z_AC_IN)],"INV1 AC up to the tray")
poly3(ACL,[(*XY(74.55,326.77),Z_HEAD),(*XY(74.55,326.77),Z_LOOP),(*XY(73.88,326.77),Z_LOOP),(*XY(73.88,326.77),Z_DBIN)],"DB Landlord 3 drop")
# ---- inverters redrawn to the Sungrow footprint with their clearance envelope
IL="SOV - INV"; CLR="SOV - INV Clearance (Sungrow)"
if CLR not in doc.layers: doc.layers.add(CLR,color=8,linetype="DASHED")
for e in list(msp.query(f'*[layer=="{IL}"]'))+list(msp.query(f'*[layer=="{CLR}"]')): msp.delete_entity(e)
for k,(a0,a1) in INVS.items():
    box=[XY(INV_U[0],a0),XY(INV_U[1],a0),XY(INV_U[1],a1),XY(INV_U[0],a1)]
    msp.add_lwpolyline(box,close=True,dxfattribs={"layer":IL,"elevation":Z_ENTRY})
    msp.add_line((*box[0],Z_ENTRY),(*box[2],Z_ENTRY),dxfattribs={"layer":IL})
    t=msp.add_text(f"{k} SG150CX",height=0.12,dxfattribs={"layer":IL,"rotation":272.0})
    t.set_placement((*XY(INV_U[0]-0.12,(a0+a1)/2),Z_ENTRY),align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
env=[XY(54.44,218.225),XY(55.80,218.225),XY(55.80,224.10),XY(54.44,224.10)]
msp.add_lwpolyline(env,close=True,dxfattribs={"layer":CLR,"ltscale":0.05,"elevation":Z_FLOOR})
for vm in (220.25,222.075): msp.add_line((*XY(54.44,vm),Z_FLOOR),(*XY(55.80,vm),Z_FLOOR),dxfattribs={"layer":CLR,"ltscale":0.05})
t=msp.add_text("SG150CX CLEARANCES (SUNGROW UM VER13 4.2.4): 800 BETWEEN, 600 ENDS / ABOVE / BELOW, 1000 IN FRONT",height=0.10,dxfattribs={"layer":CLR,"rotation":272.0})
t.set_placement((*XY(54.30,221.16),Z_FLOOR),align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
# ---- assumed parapets drawn in 3D so the routes can be seen going over them
PL="SOV - Parapets (assumed 0.5 m)"
if PL not in doc.layers: doc.layers.add(PL,color=8)
for e in list(msp.query(f'*[layer=="{PL}"]')): msp.delete_entity(e)
for name,P in PARAPETS:
    c=list(P.exterior.coords)[:4]; uv=[UV(*q) for q in c]
    us=sorted(set(round(a,3) for a,_ in uv)); vs=sorted(set(round(b,3) for _,b in uv))
    along_u=(us[-1]-us[0])>(vs[-1]-vs[0])
    n=max(1,int(((us[-1]-us[0]) if along_u else (vs[-1]-vs[0]))/1.0))
    for i in range(n):
        t0,t1=i/n,(i+1)/n
        if along_u: a0=us[0]+(us[-1]-us[0])*t0; a1=us[0]+(us[-1]-us[0])*t1; quad=[(a0,vs[0]),(a1,vs[0]),(a1,vs[-1]),(a0,vs[-1])]
        else: b0=vs[0]+(vs[-1]-vs[0])*t0; b1=vs[0]+(vs[-1]-vs[0])*t1; quad=[(us[0],b0),(us[-1],b0),(us[-1],b1),(us[0],b1)]
        top=[(*XY(a,b),roofmax(a,b,0.7)+PARA_H) for a,b in quad]
        msp.add_3dface(top,dxfattribs={"layer":PL})
        for j in range(4):
            a,b=top[j],top[(j+1)%4]
            za=(RS.z(a[0],a[1]) or [Z_FLOOR])[0]; zb=(RS.z(b[0],b[1]) or [Z_FLOOR])[0]
            msp.add_3dface([(a[0],a[1],za),(b[0],b[1],zb),b,a],dxfattribs={"layer":PL})
    cu,cv=UV(*P.centroid.coords[0])
    t=msp.add_text("PARAPET ASSUMED 0.5 m - CONFIRM",height=0.25,dxfattribs={"layer":PL,"rotation":2.0 if along_u else 92.0})
    t.set_placement((*P.centroid.coords[0],roofmax(cu,cv)+PARA_H+0.05),align=ezdxf.enums.TextEntityAlignment.BOTTOM_CENTER)
print("drops:",[(t,round(L,1)) for t,L in DROPS])
for a,b in STEPS:
    dz=b[2]-a[2]
    t=msp.add_text(f"AC {'UP' if dz>0 else 'DOWN'} {abs(dz):.2f} m",height=0.25,dxfattribs={"layer":ACL,"rotation":2.0})
    t.set_placement((a[0]+0.35,a[1],max(a[2],b[2])),align=ezdxf.enums.TextEntityAlignment.MIDDLE_LEFT)
doc.saveas(dst,fmt="bin")
print("AC level changes:",[(round(UV(a[0],a[1])[0],1),round(UV(a[0],a[1])[1],1),round(a[2],2),round(b[2],2)) for a,b in STEPS])
json.dump(dict(runs=RUNS,z_door=Z_DOOR,removed=removed),open(dst+".runs.json","w"))
print("removed:",removed); print("door-level hold z:",round(Z_DOOR,2)); print("\n".join(log))
