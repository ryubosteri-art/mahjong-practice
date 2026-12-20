//! pxr の特徴量作成 (play::seats) をブラウザから呼ぶための薄い C ABI ラッパー。
use pxr_rs::play::batch::{Layout, Sizes};
use pxr_rs::play::seats::Seats;
use pxr_rs::yamawake::riichienv_core::action::{Action, ActionType};

const TYPES: [ActionType; 12] = [
    ActionType::Discard, ActionType::Chi, ActionType::Pon, ActionType::Daiminkan, ActionType::Ron,
    ActionType::Riichi, ActionType::Tsumo, ActionType::Pass, ActionType::Ankan, ActionType::Kakan,
    ActionType::KyushuKyuhai, ActionType::Kita,
];

struct St {
    seats: Seats,
    layout: Layout,
    buf: Vec<u64>,
    out: Vec<u8>,   // 文字列などの返り値
    counts: [i32; 6],
}
static mut ST: Option<St> = None;

#[allow(static_mut_refs)]
fn st() -> &'static mut St { unsafe { ST.as_mut().expect("init") } }

fn set_out(s: String) -> i32 { let o = &mut st().out; o.clear(); o.extend_from_slice(s.as_bytes()); o.len() as i32 }

#[unsafe(no_mangle)]
pub extern "C" fn pxr_alloc(n: usize) -> *mut u8 {
    let mut v: Vec<u8> = Vec::with_capacity(n.max(1));
    let p = v.as_mut_ptr(); std::mem::forget(v); p
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pxr_free(p: *mut u8, n: usize) { unsafe { drop(Vec::from_raw_parts(p, 0, n.max(1))); } }

/// 初期化: room (rows, games, events, trans)。成功で 0
#[unsafe(no_mangle)]
pub extern "C" fn pxr_init(m: usize, u: usize, e: usize, t: usize, slots: usize) -> i32 {
    let layout = Layout::new(Sizes { m, u, e, t });
    let buf = vec![0u64; layout.bytes / 8 + 16];
    match Seats::new(slots, 1, 0, 500) {
        Ok(seats) => { unsafe { ST = Some(St { seats, layout, buf, out: Vec::new(), counts: [0; 6] }); } 0 }
        Err(_) => -1,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn pxr_buf() -> *mut u8 { st().buf.as_mut_ptr() as *mut u8 }
#[unsafe(no_mangle)]
pub extern "C" fn pxr_out() -> *const u8 { st().out.as_ptr() }
#[unsafe(no_mangle)]
pub extern "C" fn pxr_counts() -> *const i32 { st().counts.as_ptr() }

/// 配列の表 (name, type, offset, shape, axis) を JSON で out に。長さを返す
#[unsafe(no_mangle)]
pub extern "C" fn pxr_table() -> i32 {
    let t: Vec<_> = st().layout.table().into_iter().map(|(n, ty, o, s, a)| serde_json::json!([n, ty, o, s, a])).collect();
    let s = serde_json::json!({"bytes": st().layout.bytes, "arrays": t}).to_string();
    set_out(s)
}

/// 判断を追加。events: 改行区切りの mjai 行 / legal: JSON [[type, tile(-1なし), [consumed..]], ..] / drawn: -1 なし。
/// 返り値: 自動で決まる手の位置 (>=0)、-1 = バッチ行、-2 = エラー (out にメッセージ)
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pxr_add(game: i32, seat: u32, ev: *const u8, ev_n: usize, lg: *const u8, lg_n: usize, drawn: i32) -> i64 {
    let evs = unsafe { std::str::from_utf8_unchecked(std::slice::from_raw_parts(ev, ev_n)) };
    let lines: Vec<&str> = evs.split('\n').filter(|l| !l.is_empty()).collect();
    let lgs = unsafe { std::str::from_utf8_unchecked(std::slice::from_raw_parts(lg, lg_n)) };
    let parsed: Result<Vec<(usize, i32, Vec<u8>)>, _> = serde_json::from_str(lgs);
    let legal = match parsed {
        Ok(v) => v.into_iter().map(|(t, tile, used)| Action::new(TYPES[t], if tile < 0 { None } else { Some(tile as u8) }, used, Some(seat as u8))).collect(),
        Err(e) => { set_out(format!("legal json: {e}")); return -2; }
    };
    let d = if drawn < 0 { None } else { Some(drawn as u8) };
    match st().seats.add(game, seat as usize, &lines, legal, d) {
        Ok(k) => k.map_or(-1, |k| k as i64),
        Err(e) => { set_out(e); -2 }
    }
}

/// バッチを書く。1 = 書いた (counts に m,u,e,t,fresh,window)、0 = なし、-2 = エラー
#[unsafe(no_mangle)]
pub extern "C" fn pxr_collect() -> i32 {
    let s = st();
    let base = s.buf.as_mut_ptr() as *mut u8;
    match unsafe { s.seats.collect(base, &s.layout) } {
        Ok(Some(c)) => { s.counts = [c.sizes.m as i32, c.sizes.u as i32, c.sizes.e as i32, c.sizes.t as i32, c.fresh as i32, c.window as i32]; 1 }
        Ok(None) => 0,
        Err(e) => { set_out(e); -2 }
    }
}

/// 行ごとの行動番号 (0..120) を渡す。結果 [[判断番号, 合法手の位置], ..] を JSON で out に。長さ、-2 = エラー
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pxr_apply(a: *const i32, n: usize) -> i32 {
    let acts = unsafe { std::slice::from_raw_parts(a, n) };
    match st().seats.apply(acts) {
        Ok(v) => set_out(serde_json::to_string(&v).unwrap()),
        Err(e) => { set_out(e); -2 }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn pxr_end(game: i32) -> i32 { st().seats.end(game).map(|b| b as i32).unwrap_or(-2) }

#[unsafe(no_mangle)]
pub extern "C" fn pxr_out_len() -> i32 { st().out.len() as i32 }
