"""Site frame for the reference scripts. The real values locate a client site, so they live in
site_frame.json next to this file, which is git-ignored. Copy site_frame.example.json and fill it in.
  X0, Y0  local origin subtracted from drawing coordinates (UTM metres)
  U0, V0  the same origin expressed in the building grid (u along the building, v across), after
          rotating by GRID_ROT_DEG; the scripts use u = x cos t + y sin t - U0, v = -x sin t + y cos t - V0
"""
import json, os
_p=os.path.join(os.path.dirname(os.path.abspath(__file__)),"site_frame.json")
_c=json.load(open(_p)) if os.path.exists(_p) else {}
X0=float(_c.get("X0",0.0)); Y0=float(_c.get("Y0",0.0))
U0=float(_c.get("U0",0.0)); V0=float(_c.get("V0",0.0))
GRID_ROT_DEG=float(_c.get("GRID_ROT_DEG",0.0))
