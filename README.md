# 麻雀練習卓

CPUやMiai相手に四人東風戦(設定で東南戦も可)を打ちながら、推奨手と解析を見て練習できるWebページ。
ブラウザだけで動くので、リンクを開くだけで遊べる(アカウント・インストール不要)。

## できること
- 四人麻雀。ルールは「雀魂」「天鳳」から選べる(どちらも赤ドラ3枚、喰いタンあり、途中流局・流し満貫・包あり)
  - 雀魂: ダブル役満あり、トリロンあり、包は該当役満の分のみ
  - 天鳳: ダブル役満なし、三家和了は流局、包は複合役満を含む全額、終局時に30000点返し・ウマ10-20のスコア表示
- 対戦相手: Miai (A: トップ狙い / B: バランス / C: ラス回避。同じモデルで順位ごとのボーナスだけが違う) / pxr / Epsilon-Prism / CPU 強め / CPU 標準
- アシスタント: Miai・pxr の推奨手(候補ごとの確率)、Epsilon-Prism の推奨手(最善手との評価の差)と、簡易エンジンの向聴数・受入れ枚数・安全度・聴牌時の役と打点
- 持ち時間なし、他家の手牌公開(検討用)

## ファイル
- `index.html` : 画面
- `engine.js` : 牌・向聴数・役/符/点数計算・対局進行・CPU
- `ui.js` : 画面とアシスタント
- `miai-bridge.js` : 対局の進行を MJAI イベントに変換して Miai に渡す
- `miai-worker.js`, `miai.js` : Miai をブラウザの別スレッドで動かす
- `mikiri.wasm` : 推論エンジン Mikiri をブラウザ向けにビルドしたもの
- `models/riichi-4p-2612.safetensors` : Miai の四人麻雀モデル

## クレジットとライセンス
- 麻雀AI: **Miai Mahjong by nanomena** — https://riichi.miai.moe/
- モデル `models/riichi-4p-2612.safetensors` は Miai Riichi Viewer 0.90.build261217 に同梱のものを改変せずに再配布している。
  ライセンスは Miai Model License 1.0(全文: [MODEL-LICENSE.txt](MODEL-LICENSE.txt))、Copyright (c) 2026 nanomena。
- 推論エンジン [Mikiri](https://github.com/nanomena/mikiri) は MIT License(全文: [LICENSE-mikiri.txt](LICENSE-mikiri.txt))、Copyright (c) 2026 nanomena。
  `mikiri.wasm` は Emscripten の代わりに wasi-sdk 35 でビルドしたもの。ブラウザで設定ファイルを読めないため、`src/mikiri/riichi/bots.cpp` で `mikiri.json` の内容を埋め込む変更だけを加えている。
- Miai の作者の希望により、オンライン対局中のリアルタイム補助には使わないこと。

## 公開
Settings → Pages で `main` ブランチの `/ (root)` を選ぶと公開される。

## 牌の絵柄

`tiles/` の牌画像は [FluffyStuff/riichi-mahjong-tiles](https://github.com/FluffyStuff/riichi-mahjong-tiles)（CC0 / パブリックドメイン）を軽量化して使っています。

## pxr (対戦相手・推奨手)

対戦相手と推奨手に [pxr-mahjong](https://github.com/ShintaroMinami/pxr-mahjong)（Shintaro Minami さん作）も選べます（推奨手は四人麻雀のみ。確率は合法手のロジットの softmax）。

- コードは MIT、モデルの重み (pxr_7M_v1.1) は [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/deed.ja)。このサイトでは重みをブラウザ用に ONNX 形式へ変換して使っています（中身の数値は変えていません）。非営利の練習サイトとして使っています。
- 特徴量の計算は pxr_rs（MIT）を WebAssembly にビルドしたもの。中に yamawake（MIT）と riichienv-core（Apache-2.0）などが入っています（`pxr/THIRD-PARTY.txt`）。
- 推論は [ONNX Runtime Web](https://github.com/microsoft/onnxruntime)（MIT, © Microsoft）。
- 変換の手順は `tools/pxr-build/` に置いています。

## 三人麻雀

対局設定の「人数」で三人麻雀(三麻)も選べます。2m〜8m なし・チーなし・北抜き(抜きドラ)・ツモ損あり・35000点持ちで、40000点を基準に延長と和了止めを判定します。
雀魂ルールと天鳳ルールの違い(天鳳の終局スコアは 40000点返し・ウマ+20/0/-20)も切り替えに合わせています。
Miai は三人麻雀用のモデル `models/riichi-3p-2612.safetensors`(Miai Riichi Viewer 0.90.build261217 同梱、改変なし、sha256 は配布元の sha256.json と一致)を使います。pxr は四人麻雀専用です。

## 牌譜・成績の書き出し

- 対局は天鳳形式 (tenhou.net/6 の JSON) で記録し、直近 30 対局ぶんをブラウザに保存します。終局画面か成績画面の「牌譜」から、コピー・ファイル保存・検討サイト (Miai Riichi Viewer / mjai.ekyu.moe / tenhou.net/6) へ渡せます。
- 成績画面の「成績と牌譜を書き出す」で JSON ファイルに保存し、「読み込む」でほかの端末・ブラウザに移せます (同じ対局は重ねて読み込みません)。

## Epsilon-Prism (対戦相手)

対戦相手に [Epsilon-Prism](https://github.com/KoutaChan/Epsilon)（KoutaChan さん作）も選べます。四人麻雀 (v760) と三人麻雀 (u3-v413、天鳳三麻ルールで学習) に対応しています。

- 非公式の Python/JAX 版 [EpsilonJAX](https://github.com/nanomena/EpsilonJAX)（nanomena ほか、GPL-3.0）を JavaScript に移植して、ブラウザだけで動かしています（`epsilon/`、`epsilon-worker.js`）。移植は EpsilonJAX の答え合わせ用データ（四麻 55 場面・三麻 40 場面）で、入力と選ぶ手がすべて一致することを確かめています。
- モデルの重みは MIT（© 2026 KoutaChan、`epsilon/LICENSE-weights.txt`・`epsilon/LICENSE-weights-3p.txt`）。重みは float32 のまま並べ直しただけで、数値は変えていません。
- 手の形の表 (`epsilon/data/hand-shape-*.bin`) は EpsilonJAX 同梱のもので、ShantenNumber (LGPL-3.0) と Nyanten (MIT) 由来です（`epsilon/NOTICE-EpsilonJAX.txt`）。
- Epsilon の作者の希望により、オンライン対局での不正や賭け麻雀には使わないでください。

## このサイトのライセンス

Epsilon-Prism (GPL-3.0) を組み込んでいるため、このサイトのコードは **GNU General Public License v3.0** で公開しています（全文: [LICENSE](LICENSE)）。

ただし、同梱している AI のモデル・推論エンジン・素材は、それぞれのライセンスに従います（上の各節を参照）。特に pxr の重みは CC BY-NC 4.0（非営利のみ）、Miai のモデルは Miai Model License 1.0 です。
