"""Step 23: string labels (readable in the east-up plan), MPPT table, and a BOM table measured off the 3D model."""
import sys, json, math, re, collections, ezdxf
from shapely.geometry import LineString, Point, Polygon
import os; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from roofsurf import RoofSurface
from hpoly import hatch_polys
src,dst,runsf=sys.argv[1],sys.argv[2],sys.argv[3]
doc=ezdxf.readfile(src); msp=doc.modelspace()
from site_frame import X0,Y0
from site_frame import U0,V0; th=math.radians(2.0); E=(math.cos(th),math.sin(th)); N=(-math.sin(th),math.cos(th))
UV=lambda x,y:(x*E[0]+y*E[1]-U0, x*N[0]+y*N[1]-V0)
XY=lambda u,v:((u+U0)*E[0]+(v+V0)*N[0], (u+U0)*E[1]+(v+V0)*N[1])
S=json.load(open("strings.json"))
for s in S:
    if s["old"]: s["label"]=s["old"]
new=[s for s in S if not s["old"]]; assert len(new)==1 and new[0]["inv"]==3
m7=sorted([s for s in S if s["inv"]==3 and s.get("label","").startswith("INV3-MPPT7")]+new,key=lambda s:(-round(s["y"]),s["x"]))
for i,s in enumerate(m7,1): s["label"]=f"INV3-MPPT7-S{i}"
assert len(set(s["label"] for s in S))==len(S)
# ---------------- labels: middle roof now reads south (upright with east up); N/S roofs read east (readable from the right)
LL="SOV - MPPT Labels"
if LL not in doc.layers: doc.layers.add(LL,color=7)
for e in list(msp.query(f'*[layer=="{LL}"]')): msp.delete_entity(e)
RS=RoofSurface(doc)
for s in S:
    p=s["pts"]; cx=sum(q[0] for q in p)/len(p); cy=sum(q[1] for q in p)/len(p)
    rot=272.0 if s["row"].startswith("M") else 2.0
    z=RS.z(cx,cy); z=(z[0]+0.05) if z else 0.0
    t=msp.add_text(s["label"],height=0.3,dxfattribs={"layer":LL,"rotation":rot})
    t.set_placement((cx,cy,z),align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
# ---------------- MPPT table (as step 20)
Pm=595; Vmp=43.02; Voc=51.81; Imp=13.91; Isc=14.65; bVoc=-0.25/100; bVmp=-0.29/100; Tmin=0.0; Thot=70.0
grp=collections.defaultdict(list)
for s in S:
    m=re.match(r"INV(\d+)-MPPT(\d+)-S(\d+)",s["label"]); grp[(int(m[1]),int(m[2]))].append(s)
TL="SOV - MPPT Table"
for e in list(msp.query(f'*[layer=="{TL}"]')): msp.delete_entity(e)
def table(layer,X,Y,cols,allrows,title,sub,h=0.42,rh=1.1):
    W=sum(w for _,w in cols)
    def line(a,b,c_,d): msp.add_line((a,b),(c_,d),dxfattribs={"layer":layer})
    def text(s_,x,y,hh=h):
        t=msp.add_text(s_,height=hh,dxfattribs={"layer":layer}); t.set_placement((x,y),align=ezdxf.enums.TextEntityAlignment.MIDDLE_LEFT)
    text(title,X,Y+2.2,0.55); text(sub,X,Y+1.1,0.35)
    for r,row in enumerate(allrows):
        y=Y-r*rh; line(X,y,X+W,y); x=X
        for (c_,w),val in zip(cols,row): text(val,x+0.25,y-rh/2,h if r else 0.4); x+=w
    yb=Y-len(allrows)*rh; line(X,yb,X+W,yb); x=X
    for _,w in cols: line(x,Y,x,yb); x+=w
    line(X+W,Y,X+W,yb); return yb
cols=[("INVERTER",8),("MPPT",5),("STRINGS",6),("ROWS",11),("MODS/STR",6.5),("MODULES",6.5),("kWp",5.5),("Imp A",5.5),("Isc A*",5.5),("Vmp STC V",7),("Voc STC V",7),("Voc 0°C V",7),("Vmp 70°C V",7.5)]
rows=[]; warn=[]
for k in sorted(set(i for i,_ in grp)):
    tot_s=tot_m=0
    for mp in sorted(m_ for i,m_ in grp if i==k):
        L=sorted(grp[(k,mp)],key=lambda s:s["label"]); n=len(L); lens=set(s["mods"] for s in L); ms=L[0]["mods"]
        if len(lens)>1 or n>3: warn.append(f"INV{k} MPPT{mp}")
        mods=sum(s["mods"] for s in L); rws=", ".join(dict.fromkeys(s["row"] for s in L))
        rows.append([f"INV{k}" if mp==1 else "",str(mp),str(n),rws,str(ms),str(mods),f"{mods*Pm/1000:.1f}",f"{n*Imp:.1f}",f"{n*Isc:.1f}",
                     f"{ms*Vmp:.0f}",f"{ms*Voc:.0f}",f"{ms*Voc*(1+bVoc*(Tmin-25)):.0f}",f"{ms*Vmp*(1+bVmp*(Thot-25)):.0f}"])
        tot_s+=n; tot_m+=mods
    rows.append([f"INV{k} TOTAL","",str(tot_s),"","",str(tot_m),f"{tot_m*Pm/1000:.1f}","","",f"DC/AC {tot_m*Pm/1000/150:.2f}","","",""])
tm=sum(s["mods"] for s in S)
rows.append(["SITE","",str(len(S)),"","",str(tm),f"{tm*Pm/1000:.1f}","","",f"DC/AC {tm*Pm/1000/450:.2f}","","",""])
yb=table(TL,X0+145,Y0+205,cols,[[c_ for c_,_ in cols]]+rows,
   "STRING / MPPT SCHEDULE - 3 x SUNGROW SG150CX (7 MPPT x 3 strings). Built from layers SOV - Inv 1 / INV 2 / INV 3 Strings; labels on SOV - MPPT Labels.",
   f"Module (PVcase placeholder): {Pm} W, Vmp {Vmp} V, Voc {Voc} V, Imp {Imp} A. Indicative only - final stringing to be done in PVcase RoofMount. Limits: 48 A / MPPT, MPPT 180-1000 V, 550-850 V at rated power.")
# ---------------- quantities off the model
R=json.load(open(runsf))["runs"]
def poly_pts(layer):
    out=[]
    for e in msp.query(f'POLYLINE[layer=="{layer}"]'):
        if e.get_mode()=="AcDb3dPolyline": out.append([tuple(v.dxf.location) for v in e.vertices])
    return out
def L3(p): return sum(math.dist(a,b) for a,b in zip(p,p[1:]))
def steps(p): return sum(1 for a,b in zip(p,p[1:]) if math.hypot(a[0]-b[0],a[1]-b[1])<1e-3 and abs(a[2]-b[2])>0.05)
def huv(p): return UV(p[0][0],p[0][1])
DC=poly_pts("SOV - DC Cable Centreline"); AC=poly_pts("SOV - AC RETICULATION")
def find(polys,u,v,tol=0.3):
    return next(p for p in polys if math.hypot(huv(p)[0]-u,huv(p)[1]-v)<tol)
T={"INV1":find(DC,53.02,275.26),"INV2":find(DC,56.66,136.96),"X":find(DC,44.44,195.88),"INV3":find(DC,56.66,95.29)}
DROPDC={"INV1":find(DC,54.80,223.70),"INV2":find(DC,55.10,221.875),"INV3":find(DC,55.40,220.05)}
ACT=find(AC,55.65,222.275); ACUP=find(AC,55.62,222.525,0.05); ACDB3=find(AC,74.55,326.77); ACDB1={k:find(AC,55.62,v,0.05) for k,v in (("INV2",220.70),("INV3",218.875))}
PARA=[]
for e in msp.query('TEXT[layer=="SOV - Parapets (assumed 0.5 m)"]'): pass
from shapely.ops import unary_union
def hbends(uv):
    n=0
    for a,b,c in zip(uv,uv[1:],uv[2:]):
        d1=(b[0]-a[0],b[1]-a[1]); d2=(c[0]-b[0],c[1]-b[1])
        if math.hypot(*d1)>1e-6 and math.hypot(*d2)>1e-6 and abs(math.atan2(d1[0]*d2[1]-d1[1]*d2[0],d1[0]*d2[0]+d1[1]*d2[1]))>math.radians(10): n+=1
    return n
HB={r["tag"]:hbends(r["uv"]) for r in R}
# string cable estimate: each string end -> nearest point on its inverter's tray -> along the tray (3D) -> drop -> +1.5 m
def along(poly3,pt2):
    g=LineString([(p[0],p[1]) for p in poly3]); s=g.project(Point(pt2)); perp=g.distance(Point(pt2))
    cum2=[0]; cum3=[0]
    for a,b in zip(poly3,poly3[1:]): cum2.append(cum2[-1]+math.hypot(a[0]-b[0],a[1]-b[1])); cum3.append(cum3[-1]+math.dist(a,b))
    for i in range(1,len(cum2)):
        if cum2[i]>=s-1e-9:
            f=0 if cum2[i]==cum2[i-1] else (s-cum2[i-1])/(cum2[i]-cum2[i-1]); s3=cum3[i-1]+f*(cum3[i]-cum3[i-1]); break
    else: s3=cum3[-1]
    return perp, cum3[-1]-s3
jx=XY(57.90,195.88)
_,trunk_from_jx=along(T["INV2"],jx)
STR=collections.defaultdict(float); NSTR=collections.Counter()
for s in S:
    k=f"INV{s['inv']}"; tot=0
    for end in (s["pts"][0],s["pts"][-1]):
        perp,al=along(T[k],end); best=perp+al
        if k=="INV2":
            p2,a2=along(T["X"],end)
            gx=LineString([(p[0],p[1]) for p in T["X"]]); to_j=abs(gx.project(Point(end))-gx.project(Point(jx)))
            best=min(best,p2+to_j+trunk_from_jx)
        tot+=best+L3(DROPDC[k])+1.5
    STR[k]+=tot; NSTR[k]+=1
dc_total=sum(STR.values())
# lengths
trayDC={k:L3(T[k]) for k in ("INV1","INV2","INV3")}; trayX=L3(T["X"])
trayAC=L3(ACT)
ac_inv1=(L3(ACUP)+trayAC+L3(ACDB3))
ac_short={k:L3(p) for k,p in ACDB1.items()}
vbDC=sum(steps(T[k]) for k in ("INV1","INV2","INV3")); vbAC=steps(ACT)
def para_x(poly3):
    n=0
    pts=[(p[0],p[1],p[2]) for p in poly3]
    for i in range(1,len(pts)-1):
        a,b,c=pts[i-1],pts[i],pts[i+1]
    return n
# parapet crossings from the assumed-parapet footprints
PF=[]
for e in msp.query('3DFACE[layer=="SOV - Parapets (assumed 0.5 m)"]'):
    v=list(e.wcs_vertices())
    if all(abs(q.z-v[0].z)<0.6 for q in v) and len(set((round(q.x,3),round(q.y,3)) for q in v))==4: PF.append(Polygon([(q.x,q.y) for q in v]))
PU=unary_union([p for p in PF if p.area>0.01]).buffer(0.01)
def ncross(poly3):
    g=LineString([(p[0],p[1]) for p in poly3]); I=g.intersection(PU)
    return 0 if I.is_empty else (len(I.geoms) if hasattr(I,"geoms") else 1)
pxDC={k:ncross(T[k]) for k in ("INV1","INV2","INV3")}; pxAC=ncross(ACT)
walk=[]
for h in msp.query('HATCH[layer=="SOV - Walkway Outline"]'):
    for P in hatch_polys(h):
        r=P.minimum_rotated_rectangle.exterior.coords; walk.append(max(math.dist(r[0],r[1]),math.dist(r[1],r[2])))
print("tray DC",{k:round(v,1) for k,v in trayDC.items()},"cross",round(trayX,1),"AC tray",round(trayAC,1),"AC INV1 cable",round(ac_inv1,1),"short",{k:round(v,1) for k,v in ac_short.items()})
print("string cable per inverter",{k:round(v) for k,v in STR.items()},"total",round(dc_total))
print("vertical steps DC",vbDC,"AC",vbAC,"parapet crossings DC",pxDC,"AC",pxAC,"hbends",HB,"walkways",[round(w,1) for w in walk])
up=lambda x,step=5: int(math.ceil(x/step)*step)
L_ac=up(ac_inv1*1.05); L_sh={k:up(v*1.05+2.0,1) for k,v in ac_short.items()}
B=[["1","PV modules","As PVcase layout (placeholder 595 W)","1004","no.","597.4 kWp. Confirm make/model and datasheet."],
   ["2","Inverter","Sungrow SG150CX, 150 kW / 165 kVA, 7 MPPT","3","no.","Wall-mounted, 1025x795x360 mm, <=100 kg each"],
   ["3","DC string cable","6 mm2 H1Z2Z2-K 1.5 kV (UM: 4-6 mm2, OD 4.7-6.4)",f"{up(dc_total*1.05,10)}","m",f"Est. {dc_total:.0f} m + 5%: INV1 {STR['INV1']:.0f}, INV2 {STR['INV2']:.0f}, INV3 {STR['INV3']:.0f} m. Half red / half black. Redo after PVcase stringing."],
   ["4","DC connectors, inverter end","Sungrow EVO2 (UM: max 6 mm2)","58","pair","Check how many ship with the inverters (21 pairs each)"],
   ["5","DC connectors, module end","To match module connector (no cross-mating)","61","pair","58 strings + 5% spares"],
   ["6","DC cable tray","200 mm wide x 50 mm deep, roof + external wall",f"{up((sum(trayDC.values())+trayX)*1.05,5)}","m",f"3D route incl. ~4 m drops down the yard wall to LL1 door head: INV1 {trayDC['INV1']:.0f}, INV2 {trayDC['INV2']:.0f} + cross {trayX:.0f}, INV3 {trayDC['INV3']:.0f} m, +5%"],
   ["7","DC tray fittings","Horizontal 90 deg bends / vertical bends / 4-way",f"{sum(v for k,v in HB.items() if not k.startswith('AC'))} / {2*vbDC} / 1","no.",f"Vertical bends at level changes; parapet crossings: INV1 {pxDC['INV1']}, INV2 {pxDC['INV2']}, INV3 {pxDC['INV3']}"],
   ["8","AC cable INV1 to DB LL3","2 x (3 x 1C 185 mm2 Cu XLPE/AWA) + 1C 185 mm2 Cu PE",f"{6*L_ac} + {L_ac}","m",f"Route {ac_inv1:.0f} m +5% = {L_ac} m per core. Two trefoils. Inverter takes 1 core/phase 120-300 mm2: isolator box needed"],
   ["9","AC cable INV2, INV3 to DB LL1","3 x 1C 150 mm2 Cu XLPE + 1C 95 mm2 Cu PE, each",f"{3*sum(L_sh.values())} + {sum(L_sh.values())}","m",f"{L_sh['INV2']} m + {L_sh['INV3']} m per core (incl. 2 m terminations). PE per UM S/2."],
   ["10","AC cable ladder/tray","300 mm wide x 50 mm deep, with trefoil cleats",f"{up(trayAC*1.05,5)}","m",f"3D route {trayAC:.0f} m +5%, incl. wall rise at LL1 and ~5.7 m drop to ground at LL3. Cleats per fault level"],
   ["11","AC tray fittings","Horizontal 90 deg bends / vertical bends",f"{HB.get('AC INV1 -> DB Landlord 3',0)} / {2*vbAC}","no.",f"Parapet crossings: {pxAC}"],
   ["12a","Ground-level duct/trench to LL3","AC from the north-west roof wall to LL3 (ground level)","12","m","Approx. 10 m + 2 m bends; or run at door-head height on the wall if a support exists"],
   ["12","Floor trunking, LL1","For INV2 / INV3 AC to DB LL1",f"{up(2*3.4+1,1)}","m","Walk-over type across the inverter front zone"],
   ["13","Vertical trunking at the units","DC drops, AC risers/drops in the 800 mm gaps","7","no.","3 DC, 3 AC at the inverters, 1 at DB LL3"],
   ["14","Wall penetrations + fire stopping","LL1 over door (DC), LL1 beside door (AC), LL3 (AC)","3","no.","Openings approx. 800x150, 300x150, 300x150"],
   ["15","Walkway (proposed)","As SOV - Walkway Outline",f"{up(sum(walk),1)}","m",f"{len(walk)} run(s); existing A - WALKWAY not included"]]
EXCL=("EXCLUDED: module mounting/racking (PVcase RoofMount), tray supports and fixings (spacing TBC with structural engineer), module and tray earthing/bonding, "
      "AC isolators and DB works, SPDs, comms/monitoring cables, parapet details. All quantities are take-offs from this drawing, not a design sign-off.")
bcols=[("No",3),("ITEM",17),("SPECIFICATION",36),("QTY",9),("UNIT",5),("BASIS / NOTE",62)]
BL="SOV - BOM"
if BL not in doc.layers: doc.layers.add(BL,color=7)
for e in list(msp.query(f'*[layer=="{BL}"]')): msp.delete_entity(e)
table(BL,X0+145,yb-6,bcols,[[c_ for c_,_ in bcols]]+B,"BILL OF MATERIALS - DC AND AC (quantities only, no prices)",EXCL[:170])
t=msp.add_text(EXCL[170:],height=0.35,dxfattribs={"layer":BL}); t.set_placement((X0+145,yb-6-(len(B)+1)*1.1-1.0),align=ezdxf.enums.TextEntityAlignment.MIDDLE_LEFT)
doc.saveas(dst,fmt="bin")
json.dump(dict(B=B,excl=EXCL,STR=STR,trayDC=trayDC,trayX=trayX,trayAC=trayAC,ac_inv1=ac_inv1,ac_short=ac_short,pxDC=pxDC,pxAC=pxAC),open(dst+".bom.json","w"),indent=1)
print("grouping warnings:",warn or "none")
for r in B: print(" | ".join(r))
