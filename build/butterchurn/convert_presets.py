"""Convert butterchurn-presets 2.4.7 JSON files into JS with precompiled equations, in on-demand chunks.

Butterchurn normally turns each preset's equation strings into functions with `new Function`,
which SlopAMP's Content-Security-Policy forbids. Writing them out as real functions here keeps
the app free of eval().
4.1.0: written as <out dir>/index.js (every name and its chunk number, loaded when the visualizer
starts) and <out dir>/cNN.js (about 200 KB of presets each, loaded when one of their presets is
picked), instead of one 8.8 MB file. Chunks follow the app's name order, so Next / Previous mostly
stay inside one chunk. --single <out.js> still writes the old single file (to compare against).
Usage: python3 convert_presets.py <butterchurn-presets checkout> <out dir>
"""
import json, os, re, sys

root, out = sys.argv[1], sys.argv[2]
broken = set(n for n, _ in re.findall(r'presets\["(.*?)"\]\s*=\s*require\("([^"]+)"\)', open(os.path.join(root, 'src', 'broken.js')).read()))
d = os.path.join(root, 'presets', 'converted')
names = sorted(f[:-5] for f in os.listdir(d) if f.endswith('.json') and f[:-5] not in broken)
EQ = {'init_eqs_str', 'frame_eqs_str', 'pixel_eqs_str', 'point_eqs_str'}

def fn(code):
    return 'function(a){' + (code or '') + '\nreturn a;}'

def keep(o, skip):
    return {k: v for k, v in o.items() if k not in skip}

def obj(o):
    return '{' + json.dumps(o, separators=(',', ':'))[1:-1]

parts = []
for name in names:
    j = json.load(open(os.path.join(d, name + '.json')))
    s = obj(keep(j, EQ | {'shapes', 'waves'}))
    s += ',init_eqs:' + fn(j.get('init_eqs_str')) + ',frame_eqs:' + fn(j.get('frame_eqs_str'))
    s += ',pixel_eqs:' + (fn(j['pixel_eqs_str']) if j.get('pixel_eqs_str') else '""')
    shapes = []
    for x in j.get('shapes', []):
        o = obj(keep(x, EQ))
        if x.get('baseVals', {}).get('enabled', 0) != 0:
            o += ',init_eqs:' + fn(x.get('init_eqs_str')) + ',frame_eqs:' + fn(x.get('frame_eqs_str'))
        shapes.append(o + '}')
    waves = []
    for x in j.get('waves', []):
        o = obj(keep(x, EQ))
        if x.get('baseVals', {}).get('enabled', 0) != 0:
            o += ',init_eqs:' + fn(x.get('init_eqs_str')) + ',frame_eqs:' + fn(x.get('frame_eqs_str'))
            o += ',point_eqs:' + (fn(x['point_eqs_str']) if x.get('point_eqs_str') else '""')
        waves.append(o + '}')
    s += ',shapes:[' + ','.join(shapes) + '],waves:[' + ','.join(waves) + ']}'
    parts.append(json.dumps(name) + ':' + s)

HEAD = '/* Butterchurn presets from butterchurn-presets 2.4.7 (MIT): all presets except the ones the project marks broken. Equations precompiled so no eval() is needed. */\n'
if len(sys.argv) > 3 and sys.argv[3] == '--single':
    with open(out, 'w') as f:
        f.write(HEAD + 'window.butterchurnPresets={\n' + ',\n'.join(parts) + '};\n')
    print(len(names), 'presets written to', out)
    sys.exit(0)

# about the app's order (app.js sorts by lower case, leading symbols ignored)
order = sorted(range(len(names)), key=lambda i: (re.sub(r'^[^a-z0-9]+', '', names[i].lower()), names[i]))
CHUNK = 200_000
chunks, cur, size = [], [], 0
for i in order:
    n = len(parts[i].encode())
    if cur and size + n > CHUNK:
        chunks.append(cur); cur, size = [], 0
    cur.append(i); size += n
if cur: chunks.append(cur)
os.makedirs(out, exist_ok=True)
for f in os.listdir(out):
    if re.fullmatch(r'(c\d+|index)\.js', f): os.remove(os.path.join(out, f))
of = [0] * len(names)
for k, c in enumerate(chunks):
    for i in c: of[i] = k
    with open(os.path.join(out, f'c{k:02d}.js'), 'w') as f:
        f.write(HEAD + f'(window.butterchurnChunks=window.butterchurnChunks||{{}})[{k}]={{\n' + ',\n'.join(parts[i] for i in c) + '};\n')
with open(os.path.join(out, 'index.js'), 'w') as f:
    f.write(HEAD.replace('Equations precompiled so no eval() is needed.', 'The names and their chunk (cNN.js); app.js loads a chunk when one of its presets is picked.'))
    f.write('window.butterchurnIndex={v:1,chunks:' + str(len(chunks)) + ',names:' + json.dumps(names, separators=(',', ':')) + ',chunk:' + json.dumps(of, separators=(',', ':')) + '};\n')
print(len(names), 'presets written to', out, 'in', len(chunks), 'chunks')
