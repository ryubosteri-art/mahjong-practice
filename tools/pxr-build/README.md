# pxr をブラウザで動かすためのビルド手順 (メモ)

- 元: https://github.com/ShintaroMinami/pxr-mahjong (コード MIT / 重み pxr_7M_v1.1 は CC BY-NC 4.0)
- `lib.rs` / `Cargo.toml`: pxr_rs の `play::seats::Seats` (mjai の行と合法手から特徴量を作る部分) を C ABI で包んだもの。
  `RUSTFLAGS='--cfg getrandom_backend="unsupported"' cargo build --release --target wasm32-unknown-unknown` で `pxr/pxrw.wasm` を作る。
- `mods.py`: 推論を start / event / main / calls の 4 つに分け、局の状態 (P, R, K, V) を入出力にしたもの。
  event は fast.py の `FastPolicy.event` を 1 スロット用に書き直したもの (状態の書き込みをマスクで行う)、calls は scatter を使わない形。
- `export.py`: 上の 4 つを ONNX (opset 18) に書き出す。`manifest.py`: 入力の型と初期状態 (init.bin) を書き出す。
- 確認: 公式の `pxr.load(device="cpu")` と同じ局面で同じ手を選ぶことを、riichienv の対局と、このサイトの対局の記録の両方で確かめた
  (違いは、評価値が完全に同点の牌 (白と中など) の選び方だけ)。
