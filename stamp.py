# 更新したときに古いJSがブラウザに残らないよう、読み込むファイルに版番号を付ける
import hashlib, re, datetime
files = ['engine.js', 'miai-bridge.js', 'ui.js', 'miai-worker.js', 'miai.js', 'pxr-bridge.js', 'pxr-core.js', 'pxr-worker.js', 'pxr/manifest.json', 'table3d.js', 'paifu.js', 'aidata.js', 'i18n.js', 'epsilon-worker.js', 'epsilon/model.js', 'epsilon/tokenizer.js', 'epsilon/bridge.js', 'epsilon/tokenizer3p.js']
v = hashlib.sha1(b''.join(open(f, 'rb').read() for f in files)).hexdigest()[:8]
h = open('index.html', encoding='utf-8').read()
h = re.sub(r'<script src="([a-z0-9/-]+\.js)(\?v=[0-9a-f]+)?"></script>', lambda m: f'<script src="{m.group(1)}?v={v}"></script>', h)
h = re.sub(r'<script>window\.APP_VER=.*?</script>\n?', '', h)
h = h.replace('<script src="engine.js', f'<script>window.APP_VER="{v}"</script>\n<script src="engine.js', 1)
# 最終更新日時 (日本時間) を画面の左下に出す
now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).strftime('%Y/%m/%d %H:%M')
h = re.sub(r'<div class="updated( foot)?">.*?</div>', lambda m: f'<div class="updated{m.group(1) or ""}">最終更新 {now}</div>', h)
open('index.html', 'w', encoding='utf-8').write(h)
print('version', v, now)
