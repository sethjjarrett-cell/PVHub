import math
from shapely.geometry import Polygon
from shapely.ops import polygonize, unary_union
from shapely.geometry import LineString
def hatch_polys(h):
    out=[]
    for pth in h.paths:
        if hasattr(pth,"vertices") and pth.vertices:
            vs=[(v[0],v[1]) for v in pth.vertices]
            if len(vs)>=3: out.append(Polygon(vs).buffer(0))
        elif hasattr(pth,"edges"):
            segs=[]
            for ed in pth.edges:
                t=type(ed).__name__
                if t=="LineEdge": segs.append(LineString([(ed.start[0],ed.start[1]),(ed.end[0],ed.end[1])]))
                elif t=="ArcEdge":
                    c=ed.center; r=ed.radius; a0=math.radians(ed.start_angle); a1=math.radians(ed.end_angle)
                    if a1<a0: a1+=2*math.pi
                    n=12; pts=[(c[0]+r*math.cos(a0+(a1-a0)*i/n), c[1]+r*math.sin(a0+(a1-a0)*i/n)) for i in range(n+1)]
                    segs.append(LineString(pts))
            ps=list(polygonize(unary_union(segs)))
            if ps: out.append(unary_union(ps))
            else:
                # build polygon by chaining edges in order
                pts=[]
                for s in segs: pts+=list(s.coords)
                if len(pts)>=3: out.append(Polygon(pts).buffer(0))
    return out
