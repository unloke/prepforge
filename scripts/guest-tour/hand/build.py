import json,base64,re,chess
from lines import LINES,parse,tree
men,nodes,leaves=tree(parse(LINES))
NAMES={"e4":"King's Pawn","e4 e5":"Open Game","e4 e5 Nf3 Nc6 Bb5":"Ruy Lopez","e4 e5 Nf3 Nc6 Bb5 Nf6":"Berlin Defense","e4 e5 Nf3 Nf6":"Petroff Defense","e4 e5 Nf3 d6":"Philidor Defense","e4 c5":"Sicilian Defense","e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6":"Sicilian, Najdorf","e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6":"Sicilian, Dragon","e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5":"Sicilian, Sveshnikov","e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6":"Sicilian, Taimanov","e4 e6":"French Defense","e4 e6 d4 d5 Nc3 Bb4":"French, Winawer","e4 c6":"Caro-Kann Defense","e4 d5":"Scandinavian Defense","e4 d6":"Pirc Defense","e4 Nf6":"Alekhine Defense","e4 g6":"Modern Defense"}
def path(i): return [] if i==0 else path(nodes[i]["up"])+[nodes[i]["san"]]
out=[]
for i,n in enumerate(nodes):
    if i==0: continue
    p=" ".join(path(i)); up=nodes[n["up"]]
    ch=[[m,n["pos"][m]] for m in range(32) if n["pos"][m]!=up["pos"][m]]
    mv=chess.Move.from_uci(n["mv"])
    out.append([n["up"],n["san"],NAMES.get(p,""),[mv.from_square,mv.to_square],ch])
used={" ".join(path(i)) for i in range(len(nodes))}; assert set(NAMES)<=used,set(NAMES)-used
src=open("/home/user/prepforge/web-src/board/ui.js").read(); berlin=src[src.index("berlin: {"):src.index("classic: {")]
PIECES=dict(re.findall(r"^    (\w): html`(.*?)`,$",berlin,re.M)); assert len(PIECES)==6
b64=lambda f:"data:audio/mpeg;base64,"+base64.b64encode(open("/home/user/prepforge/web-src/sounds/"+f,"rb").read()).decode()
data=dict(men="".join(men),start=nodes[0]["pos"],nodes=out)
page=open("page.html").read().replace("/*DATA*/",json.dumps(data,separators=(",",":"))).replace("/*PIECES*/",json.dumps(PIECES)).replace("/*SOUNDS*/",json.dumps([b64("move.mp3"),b64("capture.mp3")]))
open("/home/user/prepforge/scripts/guest-tour/hand/index.html","w").write(page)
json.dump([dict(fen=n["fen"],up=n["up"],line=" ".join(path(i))) for i,n in enumerate(nodes)],open("/home/user/prepforge/scripts/guest-tour/hand/fens.json","w"))
print(len(page))
