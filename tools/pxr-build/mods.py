"""pxr の推論を、状態を明示した4つの関数に分ける (ブラウザ用 ONNX の元)."""
import torch
from torch import nn
from pxr_mahjong.model.runner import load_policy
from pxr_mahjong.model.fast import FastPolicy, EVENT_KEYS, ROW_KEYS, GAME_KEYS
from pxr_mahjong.model.reader import NMAX
from pxr_mahjong.model.layers import NEG

def load_fast(ref="pxr_7M_v1.1"):
    m = load_policy(ref, "cpu")[0].eval().requires_grad_(False)
    return FastPolicy(m, torch.float32, slots=1)

EV_IN = ["ctx", "e_win", "e_tstep", "e_write", "n_ci", "n_kc", "n_take_step"] + ["e_" + k for k in EVENT_KEYS]
MAIN_IN = [k for k in ROW_KEYS if k != "rb"] + [k for k in GAME_KEYS if k != "c_slots"]
CALL_IN = ["t_dec", "t_row", "t_slot", "t_rows", "t_eff", "dp_rows"]

class Start(nn.Module):
    def __init__(s, f): super().__init__(); s.f = f
    def forward(s, ctx):                      # (1,10) int64
        return s.f.rd.start(ctx).float()[0]   # (4,dp)

class Event(nn.Module):
    """1 イベント分、状態 P,R,K,V を更新する (1 スロット、川は NMAX 全部を見る)."""
    def __init__(s, f): super().__init__(); s.f = f
    def forward(s, P, R, K, V, *xs):
        f = s.f
        x = dict(zip(EV_IN, xs))
        x["e_row"] = torch.zeros(1, dtype=torch.long)
        from event1 import Ev1
        return Ev1.event1(f, x, slice(0, 1), torch.zeros(1, dtype=torch.long), NMAX, P, R, K, V)

class Main(nn.Module):
    """判断 1 行分: 鳴き以外のロジットと、鳴き計算に要るもの."""
    def __init__(s, f): super().__init__(); s.f = f
    def forward(s, P, R, *xs):
        f = s.f
        x = dict(zip(MAIN_IN, xs))
        x["rb"] = torch.zeros(1, dtype=torch.long); x["c_slots"] = torch.zeros(1, dtype=torch.int32)
        f.P, f.R = P[None], R[None]
        o0, tile, g, ew = f.main(x, NMAX)
        return o0, tile, g, ew

class Calls(nn.Module):
    def __init__(s, f): super().__init__(); s.f = f
    def forward(s, tile, g, ew, t_dec, t_row, t_slot, t_rows, t_eff, dp_rows):
        x = dict(t_dec=t_dec, t_row=t_row, t_slot=t_slot, t_rows=t_rows, t_eff=t_eff, dp_rows=dp_rows)
        return calls1(s.f, x, tile, g, ew)

def calls1(self, x, tile, g, ew):
    """fast.calls と同じ計算を、scatter を使わず one-hot 行列で (ONNX で正しく動くように)."""
    import torch.nn.functional as F
    from pxr_mahjong.model.fast import _rows
    from pxr_mahjong.model.layers import TILES
    M, td, trow, ts = g.shape[0], x["t_dec"].long(), x["t_row"].long(), x["t_slot"].long()
    dt, on = self.dt, td < M
    td = td.clamp(max=M - 1)
    t0 = x["t_rows"]
    tr = torch.cat([t0[:, :6], ((x["t_eff"].float() * _rows(ew, td)).sum(-1) / 20)[:, None], t0[:, 7:]], -1)
    zc = self._trans(
        F.pad(tr, (0, x["dp_rows"].shape[-1])),
        _rows(tile.flatten(0, 1), td * TILES + self.slot_kind[ts])
        + _rows(self.tr[2], torch.where(trow < 6, 1 + trow // 2, 4)),
    )
    bc = F.linear(zc, self.br_w[:1], self.br_b[:1]).squeeze(-1).float() / self.tau
    grp = torch.where(on, td * 8 + trow, M * 8)
    oh = grp[None, :] == torch.arange(M * 8 + 1)[:, None]                  # (G, T)
    mx = torch.where(oh, bc[None, :], torch.full_like(bc, -1e30)[None, :]).max(1).values
    ex = (bc - mx[grp]).exp()
    den = oh.float() @ ex
    wgt = ex / den[grp]
    part = (wgt[:, None] * zc).to(dt)
    e = (oh.float() @ part)[:-1].view(M, 8, self.d)
    c1, b1, c2, b2 = self.cm
    return F.linear(F.gelu(F.linear(torch.cat([g[:, None].expand(-1, 8, -1), e], -1), c1, b1)), c2, b2).squeeze(-1).float()
