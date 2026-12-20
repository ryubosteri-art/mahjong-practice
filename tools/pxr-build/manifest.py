import sys, json, onnx, numpy as np, torch
sys.path.insert(0, 'exp')
from mods import *
from onnx import TensorProto
T = {v: k for k, v in TensorProto.DataType.items()}
man = {}
for k in ['start', 'event', 'main', 'calls']:
    m = onnx.load(f'onnx/{k}.onnx', load_external_data=False)
    man[k] = {'in': [[i.name, T[i.type.tensor_type.elem_type].lower(), [d.dim_value if d.dim_value else d.dim_param for d in i.type.tensor_type.shape.dim]] for i in m.graph.input],
              'out': [o.name for o in m.graph.output]}
f = load_fast()
init = {'P': f.P[0], 'R': f.R[0], 'K': f.K[0], 'V': f.V[0]}
blob = b''; meta = {}
for k, t in init.items():
    a = t.float().contiguous().numpy(); meta[k] = [len(blob), list(a.shape)]; blob += a.tobytes()
open('onnx/init.bin', 'wb').write(blob)
man['init'] = meta
json.dump(man, open('onnx/manifest.json', 'w'))
for k, v in man.items(): print(k, v if k == 'init' else v['in'][:40])
print('init bytes', len(blob), {k: float(t.abs().sum()) for k, t in init.items()})
