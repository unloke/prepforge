import chess,re,glob
A="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
G={"Main Line","Accepted","Normal Variation","General","Traditional Line","Modern Line","with"}
out={}
for f in sorted(glob.glob("?.tsv")):
    for l in open(f).read().splitlines()[1:]:
        eco,name,pgn=l.split("\t"); b=chess.Board(); k=""; S=re.sub(r"\d+\.+\s*","",pgn).split()
        if len(S)>11: continue
        for s in S: m=b.push_san(s); k+=A[m.from_square]+A[m.to_square]
        seg=[x.strip() for x in re.split(r"[:,]",name)]
        while len(seg)>1 and (seg[-1] in G or re.match(r"with |\d",seg[-1])): seg.pop()
        out[k]=seg[-1]
s="\n".join(f"{k} {v}" for k,v in out.items()); open("eco.txt","w").write(s); print(len(out),len(s))
