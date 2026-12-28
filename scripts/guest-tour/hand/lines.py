import chess, collections, sys
LINES = """
Ruy Lopez | e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Na5 Bc2 c5 d4 Qc7 Nbd2 Bd7 Nf1 Rfe8 Ng3
Berlin | e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 Re1 Nd6 Nxe5 Be7 Bf1 Nxe5 Rxe5 O-O d4 Bf6 Re1 Re8 c3 Rxe1 Qxe1
Ruy Lopez, Classical | e4 e5 Nf3 Nc6 Bb5 Bc5 c3 Nf6 d4 exd4 e5 Nd5 O-O O-O cxd4 Bb6 Nc3
Petroff | e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 Nc3 Nxc3 dxc3 Be7 Be3 O-O Qd2 Nd7 O-O-O Nf6 Bd3 c5 Rhe1 Be6 Kb1 Qa5 c4
Philidor | e4 e5 Nf3 d6 d4 exd4 Nxd4 Nf6 Nc3 Be7 Bf4 O-O Qd2 a6 O-O-O d5 exd5 Nxd5 Nxd5 Qxd5 Nb5
Najdorf | e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7 Qd2 O-O O-O-O Nbd7 g4 b5 g5 b4 Ne2 Ne8 f4
Dragon | e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 O-O Qd2 Nc6 Bc4 Bd7 O-O-O Rc8 Bb3 Ne5 h4 h5 Bg5 Rc5 Kb1
Sveshnikov | e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5 Ndb5 d6 Bg5 a6 Na3 b5 Nd5 Be7 Bxf6 Bxf6 c3 O-O Nc2 Bg5 a4 bxa4 Rxa4 a5 Bc4 Rb8 b3
Taimanov | e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nc3 Qc7 Be3 a6 Qd2 Nf6 O-O-O Bb4 f3 Ne5 Nb3 b5 Qe1 Be7 f4 Ng6 e5
French | e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5 Nf3 Nc6 Be3 a6 Qd2 b5 a3 Qb6 Ne2 c4 g4 h5 gxh5 Rxh5 Ng3
Winawer | e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3 Bxc3+ bxc3 Ne7 Qg4 O-O Bd3 f5 exf6 Rxf6 Bg5 Rf7 Qh4 h6 Bd2
Caro-Kann | e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6 Nf3 Nd7 h5 Bh7 Bd3 Bxd3 Qxd3 e6 Bf4 Ngf6 O-O-O Be7 Kb1 O-O Ne4
Scandinavian | e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 Bf5 Bc4 e6 Bd2 c6 Nd5 Qd8 Nxf6+ Qxf6 Qe2 Bg4 O-O-O
Pirc | e4 d6 d4 Nf6 Nc3 g6 Be3 Bg7 Qd2 c6 f3 b5 Nge2 Nbd7 Bh6 Bxh6 Qxh6 Bb7 a3
Alekhine | e4 Nf6 e5 Nd5 d4 d6 Nf3 Bg4 Be2 e6 O-O Be7 h3 Bh5 c4 Nb6 exd6 cxd6 Nc3 O-O Be3 Nc6 b3
Modern | e4 g6 d4 Bg7 Nc3 d6 Be3 a6 Qd2 b5 f3 Nd7 h4 h5 Nh3 Bb7 O-O-O Ngf6 Ng5
"""
def parse(text):
    out=[]
    for l in text.strip().splitlines():
        n,m=l.split("|"); out.append((n.strip(),m.split()))
    return out
def tree(lines):
    b0=chess.Board(); men=[]; on={}
    for sq in chess.SQUARES:
        p=b0.piece_at(sq)
        if p: on[sq]=len(men); men.append(p.symbol())
    nodes=[dict(up=-1,san="",name="",fen=b0.fen(),pos=[None]*32,kids=[],mv=None)]
    for sq,i in on.items(): nodes[0]["pos"][i]=sq
    leaves=[]
    for name,moves in lines:
        cur=0;first=True
        for san in moves:
            b=chess.Board(nodes[cur]["fen"])
            try: mv=b.parse_san(san)
            except Exception as e: sys.exit(f"{name} {san}: {e}")
            k=[c for c in nodes[cur]["kids"] if nodes[c]["mv"]==mv.uci()]
            if k: cur=k[0]; continue
            pos=list(nodes[cur]["pos"]); who=pos.index(mv.from_square)
            cap=mv.to_square if b.is_capture(mv) and not b.is_en_passant(mv) else (mv.to_square+(-8 if b.turn else 8) if b.is_en_passant(mv) else None)
            if cap is not None: pos[pos.index(cap)]=-1-cap
            pos[who]=mv.to_square
            if b.is_castling(mv):
                r=mv.from_square//8*8; ks=mv.to_square>mv.from_square
                pos[pos.index(r+(7 if ks else 0))]=r+(5 if ks else 3)
            if b.turn and nodes[cur]["kids"]: sys.exit(f"two answers after {nodes[cur]['san']} in {name}: {san} v {nodes[nodes[cur]['kids'][0]]['san']}")
            b.push(mv); nodes.append(dict(up=cur,san=san,name=name if first else "",fen=b.fen(),pos=pos,kids=[],mv=mv.uci(),turn=b.turn))
            nodes[cur]["kids"].append(len(nodes)-1); cur=len(nodes)-1; first=False
        leaves.append(cur)
    return men,nodes,leaves
if __name__=="__main__":
    men,nodes,leaves=tree(parse(LINES)); print(len(nodes),"nodes",len(leaves),"leaves")
    for i,p in enumerate(men):
        s=collections.Counter(chess.square_name(n["pos"][i]) for n in nodes[1:] if n["pos"][i]>=0 and n["pos"][i]!=nodes[n["up"]]["pos"][i])
        print(p,chess.square_name(nodes[0]["pos"][i]),dict(s))
