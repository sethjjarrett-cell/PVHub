import ezdxf, math
from ezdxf.math import Vec3
from shapely.geometry import Polygon, Point, LineString
from shapely.strtree import STRtree
class RoofSurface:
    def __init__(self, doc):
        self.faces=[]
        for e in doc.modelspace().query('POLYLINE[layer=="PVcaseRM Roof Model"]'):
            if e.get_mode()!="AcDbPolyFaceMesh": continue
            for f in e.faces():
                vs=[v.dxf.location for v in f if not v.is_face_record]
                vs=[Vec3(p) for p in vs if all(math.isfinite(c) and abs(c)<1e8 for c in p)]
                if len(vs)<3: continue
                n=(vs[1]-vs[0]).cross(vs[2]-vs[0])
                if n.magnitude<1e-9: continue
                n=n.normalize(); n=n if n.z>0 else -n
                if n.z<0.9: continue                      # keep roof surfaces, drop walls/parapet sides
                P=Polygon([(p.x,p.y) for p in vs]).buffer(0)
                if P.area<0.05 or sum(p.z for p in vs)/len(vs)<1.0: continue   # roof level only (drop the ground-level base faces)
                self.faces.append((P,n,vs[0]))
        self.tree=STRtree([f[0] for f in self.faces])
    def z(self,x,y):
        pt=Point(x,y); best=None
        for i in self.tree.query(pt.buffer(0.02)):
            P,n,p=self.faces[i]
            if P.buffer(0.02).contains(pt):
                z=p.z-(n.x*(x-p.x)+n.y*(y-p.y))/n.z
                if best is None or z>best[0]: best=(z,n,i)
        return best
    def boundaries(self):
        return [f[0].exterior for f in self.faces]
