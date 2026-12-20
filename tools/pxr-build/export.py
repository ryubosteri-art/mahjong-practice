import sys, torch, pickle, warnings
sys.path.insert(0, 'exp')
from mods import *
warnings.filterwarnings('ignore')
torch.set_grad_enabled(False)
cap = pickle.load(open('exp/cap.pkl', 'rb'))
f = load_fast()
import os; os.makedirs('onnx', exist_ok=True)
def ex(mod, args, names, outs, path, dyn=None):
    torch.onnx.export(mod, tuple(args), path, input_names=names, output_names=outs, opset_version=18,
                      dynamic_axes=dyn or {}, dynamo=False, do_constant_folding=True)
    print('exported', path, os.path.getsize(path))
# start
ex(Start(f), cap['start'][0], ['ctx'], ['p0'], 'onnx/start.onnx')
# event
ev = cap['event'][0]
ex(Event(f), ev, ['P', 'R', 'K', 'V'] + EV_IN, ['P2', 'R2', 'K2', 'V2'], 'onnx/event.onnx')
# main
mn = cap['main'][0]
ex(Main(f), mn, ['P', 'R'] + MAIN_IN, ['o0', 'tile', 'g', 'ew'], 'onnx/main.onnx')
# calls (M, T dynamic)
cl = cap['calls'][0]
dyn = {k: {0: 'M'} for k in ['tile', 'g', 'ew', 'dp_rows']} | {k: {0: 'T'} for k in ['t_dec', 't_row', 't_slot', 't_rows', 't_eff']} | {'c': {0: 'M'}}
ex(Calls(f), cl, ['tile', 'g', 'ew'] + CALL_IN, ['c'], 'onnx/calls.onnx', dyn)
