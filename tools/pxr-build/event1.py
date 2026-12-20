import torch
import torch.nn.functional as F
from torch import Tensor
from pxr_mahjong.model.fast import *
from pxr_mahjong.model.fast import EVENT_KEYS, kind_class
from pxr_mahjong.model.reader import CREATE_A, CREATE_B, combine
from pxr_mahjong.model.reader import NMAX
from pxr_mahjong.model.layers import SEATS

class Ev1:
    def event1(self, x, e, sl, N, Pst, Rst, Kst, Vst):
        """One event each for the games in the slots sl (C,): the items e (C indices, or a slice) of the batch's `e_*`
        arrays; N: river cells looked at."""
        rd, dt, seats, dev = self.rd, self.dt, self.seats, self.dev
        C, u = sl.shape[0], x["e_row"][e].long()
        ctx, ev = x["ctx"][u].long(), x["e_win"][e].long()
        n_b, nd_a, decl_a, riichi_a, called_a, after_a, dora_k, riichi_b, rat = (
            x["e_" + k][e].long() for k in EVENT_KEYS
        )
        write = x["e_write"][e].bool()
        typ, a, k = ev[:, 0], ev[:, 1].clamp(min=0), ev[:, 2]
        cons, oya, bakaze = ev[:, 6:9], ctx[:, 4], ctx[:, 0]
        fl = torch.stack(
            [ev[:, 3], ev[:, 4], decl_a * (typ == 1), riichi_a, dora_k, k == 27 + bakaze, k == 27 + (a - oya) % 4], -1
        )
        em = (
            rd.e_type(typ)
            + rd.e_class(torch.where(k >= 0, kind_class(k.clamp(min=0)) + 1, 0))
            + rd.e_flags(fl.float())
            + rd.e_cons(torch.where(cons >= 0, kind_class(cons.clamp(min=0)) + 1, 0)).sum(-2)
            + (rd.e_crel(self.rel(k[:, None], cons)) * (cons >= 0)[..., None]).sum(-2)
            + rd.e_turn(nd_a.clamp(max=31))
        ).to(dt)
        # (C, 4, 32)
        ap, rs = rd.rel4((a[:, None] - seats) % 4).to(dt), rd.rstat(riichi_b).to(dt)
        ci = torch.stack(
            [a, ev[:, 3], ev[:, 4], decl_a, riichi_a, called_a, after_a, nd_a, n_b, torch.zeros_like(a)], -1
        )
        # each seat reads the river
        pos = torch.arange(N, device=dev)
        cseat, kc, take_ = x["n_ci"][u, :N, 0].long(), x["n_kc"][u, :N].long(), x["n_take_step"][u, :N].long()
        since = (n_b[:, None] - 1 - pos).clamp(0, NMAX - 1)
        called = ((take_ >= 0) & (take_ < x["e_tstep"][e].long()[:, None])) | (
            ((typ >= 2) & (typ <= 4))[:, None] & (pos == (n_b - 1)[:, None])
        )
        phase = torch.where(rat[:, None] < 0, 0, torch.where(pos[:, None] < rat[:, None], 1, 2))
        ia = combine(
            CREATE_A, self.lut[since][..., None], (cseat[..., None] - seats) % 4, self.rel(k[:, None], kc)[..., None]
        )
        ib = combine(
            CREATE_B,
            ((a[:, None] - seats) % 4)[:, None],
            ((cseat - a[:, None]) % 4)[..., None],
            phase,
            called.long()[..., None],
        )
        # (C, N, 4, H)
        bias = (self.bias_a[ia] + self.bias_b[ib]).masked_fill(~(pos < n_b[:, None])[..., None, None], float("-inf"))
        bias = F.pad(bias.permute(0, 2, 3, 1), (1, 0)).reshape(C * SEATS, self.H, N + 1)
        # 4 C, H, N + 1, dh
        P, K, V = Pst, Kst[:, :, :N + 1].reshape(SEATS, self.H, N + 1, self.dh), Vst[:, :, :N + 1].reshape(SEATS, self.H, N + 1, self.dh)
        P = P[None]
        Ph = P.to(dt)
        q = (F.linear(em, self.wq[0])[:, None] + F.linear(ap, self.wq[2]) + F.linear(Ph, self.wq[1])).view(
            C * SEATS, self.H, 1, self.dh
        )
        # one query each: cheaper so than by an attention kernel
        w = ((q * K).sum(-1, dtype=torch.float32) / self.dh ** 0.5 + bias).softmax(-1)
        r = F.linear((w[..., None] * V).sum(-2, dtype=torch.float32).to(dt).reshape(C, SEATS, self.dr), self.a_o)
        # the players' step
        pa = Ph.gather(1, a[:, None, None].expand(C, 1, self.dp))
        inp = (
            F.linear(em, self.wx[0], self.px_b)[:, None]
            + F.linear(ap, self.wx[2])
            + F.linear(rs, self.wx[3])
            + F.linear(pa, self.wx[1])
            + F.linear(r, self.wx[4])
        )
        wi, bi, wh, bh = self.gru
        (r1, z1, n1), (r2, z2, n2) = (
            F.linear(inp, wi, bi).float().chunk(3, -1),
            F.linear(Ph, wh, bh).float().chunk(3, -1),
        )
        z = torch.sigmoid(z1 + z2)
        P = torch.where((typ > 0)[:, None, None], (1 - z) * torch.tanh(n1 + torch.sigmoid(r1 + r2) * n2) + z * P, P)
        Pout = P[0]
        # the new cell, its part per seat, its key and value per reader (an event without one: into the spare last
        # entry)
        ne = (
            F.linear(em, self.wn[0], self.n0_b)[:, None]
            + F.linear(ap, self.wn[3])
            + F.linear(P.to(dt), self.wn[1])
            + F.linear(r, self.wn[2])
        )
        # (C, 4, dl)
        new = F.linear(F.gelu(ne), self.n2, self.n2_b)
        kv = (
            F.linear(rd.cell_facts(ci, k, dora_k, bakaze, oya).to(dt), self.wkv[1])[:, None]
            + F.linear(ap, self.wkv[2])
            + F.linear(new[:, self.frame].reshape(C, SEATS, 4 * self.dl), self.wkv[0])
        )
        kn, vn = (t.view(C, SEATS, self.H, self.dh) for t in kv.chunk(2, -1))
        at = torch.where(write & (n_b < NMAX), n_b, NMAX)
        posR = torch.arange(NMAX + 1)
        Rout = torch.where((posR == at[0])[:, None, None], new[0][None], Rst)
        posK = torch.arange(NMAX + 2)
        mk = (posK == at[0] + 1)[None, None, :, None]
        Kout = torch.where(mk, kn[0][:, :, None, :], Kst)
        Vout = torch.where(mk, vn[0][:, :, None, :], Vst)
        return Pout, Rout, Kout, Vout

