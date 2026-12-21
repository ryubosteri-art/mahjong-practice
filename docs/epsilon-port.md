# Epsilon-Prism 移植メモ (ブランチ epsilon)

## 方針
- EpsilonJAX (nanomena, GPL-3.0) を JavaScript に手で移植し、ブラウザだけで動かす。
- サイトのコードは GPL-3.0 で公開する (A 案)。将来アプリ化するときは Epsilon 部分を外す選択肢を残す。
- オンライン対局での不正・賭けには使えない作りにする (作者の希望)。

## できたこと (12/21)
- `epsilon/model.js`: ニューラルネット (v760)。Python 版と出力一致。
- `epsilon/tokenizer.js`: 盤面 → 入力。向聴・受入れ・待ちの点数・役判定・精算・関係符号まで。
  手持ちの 55 場面 (edges / engine-00 / engine-01 / recorded) で、全入力テンソルと選択が Python 版と一致。
- `epsilon/bridge.js`: MJ.Game → EpsilonJAX の state v1。Python の validate を通り、40 場面で選択一致。
- `epsilon-worker.js` + ui.js: 対戦相手に「Epsilon-Prism」(四人麻雀のみ)。ブラウザで 3 局、エラーなし。
- 1 回の判断は 0.15〜0.3 秒 (PC)。データは約 14MB (重み 7MB + 手の形の表 6.7MB)。

- 三人麻雀 (u3-v413) も移植済み (12/21): model.js の typed 版 (reread 層・context/tile 別 FFN)、`epsilon/tokenizer3p.js`、ブリッジの state v2。
  Python 版の 40 場面で全入力・選択が一致。三麻の半荘 2 回 (465 判断) エラーなし、ブリッジの 50 場面が Python の validate を通り選択一致。
  手の形の表 hand-shape-3p.bin は gzip のまま置き、ワーカーで DecompressionStream で解く。データは約 19MB。

## 残り
- データを Cloudflare に置く (今は GitHub から読む)。files.json に epsilon/data/* を追加。
- main に合流するとき: リポジトリ直下に GPL-3.0 の LICENSE を置く。README にクレジット。
- 推奨手 (アシスタント) に Epsilon を入れるかは未定。
- スマホでの速さの確認。

## 答え合わせのしかた
スクラッチの eps/port で `node test_tok.js c_edges.json` (Python で dump2.py が書き出した場面) と、
`node sim.js 2 sim_states.json` → `python check_states.py sim_states.json`。
