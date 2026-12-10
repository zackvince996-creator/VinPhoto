"""Color themes and module transformations used by VinPhoto 1.2.1 and 1.3.0."""
import base64
import gzip
import re


theme = {
    # background, panel, inset, text, secondary text, border, action, action text, header tint
    'denoise': '#261811 #332118 #432d20 #fff0e2 #d6bca7 #70513b #efae79 #321a0c #51301d',
    'trail': '#0f1c30 #192a42 #213954 #edf4ff #b2c6de #415e80 #9bcaff #13283f #233e60',
    'hdr': '#f4f6e8 #fffdef #deefe9 #153b3c #465f5e #91b5aa #206b69 #ffffff #fff0b7',
}
colors = {
    'denoise': dict(zip('#4b6551 #20332a #d4e7c3 #213c2c #9db596 #385741 #a8c6a1 #a0b991 #d2e3c6 #506e50 #deebce #e4eedb'.split(), '#96532e #482719 #ffebd4 #58321e #d19a78 #855335 #edb28a #dfa878 #ffe0bc #986137 #fff1d9 #fff0da'.split())),
    'trail': dict(zip('#202f32 #cadac7 #e8edd2 #141f20 #0e191b'.split(), '#223d63 #aacff7 #edf6ff #162b48 #0d1c31'.split())),
    'hdr': dict(zip('#cfb692 #7d8d78 #f6e5b7 #657761 #374c3b #0a1d12 #fff5dd #f4ead3 #fff0d0'.split(), '#fff0ad #9de3dd #fff8d7 #6ebeba #397b7b #265b62 #fff9cf #fffbe9 #ffffff'.split())),
}

def once(s, before, after):
    assert s.count(before) == 1, before[:80]
    return s.replace(before, after)

def variables(module):
    bg, panel, inset, fg, muted, line, accent, ink, tint = theme[module].split()
    return dict(bg=bg, panel=panel, inset=inset, text=fg, muted=muted, line=line, mint=accent, ink=ink, tint=tint)

def module_css(module):
    v = variables(module)
    paired = {'bg':'bg','surface':'panel','bg-elev':'panel','surface-2':'inset','bg-subtle':'inset','fg':'text','muted':'muted','subtle':'muted','border':'line','primary':'mint','accent':'mint','primary-fg':'ink','accent-fg':'ink'}
    palette = ''.join('--color-%s:%s;'%(key,v[token]) for key,token in paired.items())
    common = '''
    :root { --studio-font: "Segoe UI", Roboto, "Microsoft YaHei", sans-serif;
      --font-display:var(--studio-font); --font-sans:var(--studio-font); --gutter:clamp(16px,3vw,32px); }
    body { font-family:var(--studio-font); background:var(--color-bg); color:var(--color-fg); }
    #app header h1, #app header p.font-display { font:600 30px/1.15 var(--studio-font); letter-spacing:-.035em; margin:0; }
    #app header { background:linear-gradient(110deg,var(--tint),var(--color-bg) 80%); border-bottom:1px solid var(--color-border); }
    #app main { max-width:1080px; padding:20px var(--gutter); }
    #app header .text-muted { font:400 14px/1.5 var(--studio-font); }
    #app .border-dashed { border-radius:12px; }
    #vinphoto-queued-cover { background:var(--color-bg)!important; color:var(--color-fg)!important; }
    @media (max-width:620px) { #app header h1, #app header p.font-display { font-size:26px; } }
    '''
    gutter = 'max(var(--gutter), calc((100% - 1080px)/2 + var(--gutter)))'
    module_rules = {
      'denoise': '#app header { position:relative; padding:20px '+gutter+'; } #app header .min-w-0 p { display:block; margin-top:5px } #app main>section:empty {display:none} #app main:has(>section:empty) {grid-template-columns:1fr;}',
      'trail': '#app .night-glow {background:var(--color-bg)} #app .night-glow + div { max-width:none; padding:0 0 36px } #app header {padding:20px '+gutter+';margin-bottom:20px} #app header p { margin-top:5px } #app header ~ * {max-width:1080px;margin-inline:auto;padding-inline:var(--gutter)}',
      'hdr': '#app header>div {max-width:1080px;padding:20px var(--gutter);align-items:center} :root {--color-danger:#963a35} #app header{background:linear-gradient(108deg,#fff0b7,#cbece6)}',
    }
    return ':root{'+palette+'--tint:'+v['tint']+';color-scheme:'+('light' if module=='hdr' else 'dark')+'}'+common+module_rules[module]

def patch_module(m):
    key, payload = m.groups()
    source = gzip.decompress(base64.b64decode(payload)).decode()
    if key == 'denoise':
        photo = re.search(r'<img src="(data:image/png;base64,[A-Za-z0-9+/=]+)" alt="" class="size-9 rounded-md object-cover"\s*/>',source)
        assert photo
        source = once(source,photo[0],'')
        element = '(0,q.jsx)("img",{src:"'+photo[1]+'",alt:"",className:"size-9 rounded-md object-cover"})'
        source = once(source,element,'null')
    source = once(source,'</head>','<style>'+module_css(key)+'</style></head>')
    return m[0].replace(payload,base64.b64encode(gzip.compress(source.encode(),mtime=0)).decode())