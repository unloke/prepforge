"""Writes web-src/views/shared/library-intro-shapes.js from the app's fonts (needs fonttools, brotli, uharfbuzz)."""
import json, uharfbuzz as hb
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
import os, tempfile
ROOT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..")
R=os.path.join(ROOT,"node_modules","@fontsource-variable","")
TMP=os.path.join(tempfile.mkdtemp(),"x.ttf")
def font(p,w):
    f=TTFont(R+p); f=instantiateVariableFont(f,{"wght":w}); f.flavor=None; f.save(TMP); return f
def shape(f,text,feats={"liga":False,"clig":False,"dlig":False}):
    b=hb.Blob.from_file_path(TMP); F=hb.Font(hb.Face(b)); buf=hb.Buffer(); buf.add_str(text); buf.guess_segment_properties(); hb.shape(F,buf,feats)
    o=f.getGlyphOrder(); x=0; out=[]
    for i,p in zip(buf.glyph_infos,buf.glyph_positions): out.append((o[i.codepoint],x+p.x_offset,p.x_advance)); x+=p.x_advance
    return out,x
def path(f,g,upm):
    gs=f.getGlyphSet(); pen=SVGPathPen(gs,lambda v:str(round(v))); k=1000/upm; gs[g].draw(TransformPen(pen,(k,0,0,-k,0,0))); return pen.getCommands()
LINES=["Build your opening","Know it all by heart","See where it breaks","Read your opponent","Bring your friends"]
f=font("source-serif-4/files/source-serif-4-latin-wght-normal.woff2",400); u=f["head"].unitsPerEm; print(u,f["OS/2"].sCapHeight,f["OS/2"].sxHeight)
glyphs={}; lines=[]
for t in LINES:
    s,w=shape(f,t); L=[]
    for ch,(g,x,a) in zip(t,s):
        if ch==" ": L.append(None); continue
        glyphs[ch]=path(f,g,u); L.append(round(x*1000/u))
    assert sum(c!=" " for c in t)==16,t
    lines.append({"text":t,"x":[v for v in L if v is not None],"w":round(w*1000/u)})
    print(t,w/u)
adv={ch:round(shape(f,ch)[1]*1000/u) for ch in glyphs}
c=font("geist/files/geist-latin-wght-normal.woff2",600); uc=c["head"].unitsPerEm
coord={ch:path(c,c.getBestCmap()[ord(ch)],uc) for ch in "abcdefgh12345678"}
o=["// Outlines for the Library's intro, taken from the app's own fonts by scripts/library-intro-shapes.py:","// Source Serif 4 at 400 for the words, Geist at 600 for the board's coordinates. 1000 units","// to the em, the baseline at 0. `x` is where each letter of a line stands, kerning included.","","export const LINES = ["]
for l in lines: o.append("  "+json.dumps({"text":l["text"],"x":l["x"]}).replace('"text"','text').replace('"x"','x')+",")
o+=["];","export const ADVANCE = "+json.dumps(adv)+";","export const GLYPHS = {"]+[f'  {k}: "{v}",' for k,v in glyphs.items()]+["};","export const COORDS = {"]+[f'  {k}: "{v}",' for k,v in coord.items()]+["};"]
open(os.path.join(ROOT,"web-src/views/shared/library-intro-shapes.js"),"w").write("\n".join(o)+"\n")
