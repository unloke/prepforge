import chess,json,re,glob
# trie of usual moves (lichess-org/chess-openings, CC0), as 2-char moves + brackets
A="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
root={}
n=0
for f in sorted(glob.glob("?.tsv")):
    for l in open(f).read().splitlines()[1:]:
        pgn=l.split("\t")[2]; b=chess.Board(); t=root; n+=1
        if "Gambit" in l and "Declined" not in l and "Queen's Gambit" not in l: continue
        for i,s in enumerate(re.sub(r"\d+\.+\s*","",pgn).split()):
            if i>=22: break
            m=b.push_san(s); k=A[m.from_square]+A[m.to_square]; t=t.setdefault(k,{"n":0}); t["n"]+=1
def out(t):
    ks=[k for k in t if k!="n"]; s=""
    ks.sort(key=lambda k:-t[k]["n"])
    for i,k in enumerate(ks):
        w=min(9,t[k]["n"].bit_length()-1); body=k+(str(w)if 0 else "")+out(t[k])
        s+= body if i==len(ks)-1 else "("+body+")"
    return s
s=out(root); open("book.txt","w").write(s); print(n,len(s))
# names: the app's own list
src=open("/home/user/prepforge/web-src/openings.js").read(); L=re.search(r"LINES = `\n(.*?)`",src,re.S).group(1)
open("names.txt","w").write(L.strip())
print(len(L.splitlines()))
