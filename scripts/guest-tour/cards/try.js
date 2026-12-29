const C=require("./engine.js"),{makeCore}=require("./core.js"),fs=require("fs"),DECK=require("./deck.js");const core=makeCore(C,fs.readFileSync("book.txt","utf8"),+process.argv[2]||3),{rand}=core;
const fens=[];const san=(s)=>C.legal().find(m=>C.san(m).replace(/[+#]/,"")===s);
const push=(f,w,l,up)=>fens.push({fen:f,who:w,line:l,up})-1;const tt=[0];const DEEP=+process.argv[3]||0;
for(const d of DECK){C.load(C.start);const L=d.line.split(" ");for(const s of L)C.play(san(s));const f=C.fen(),i0=push(f,"-",d.line,-1);
 for(const [r,ans] of Object.entries(d.ready)){C.load(f);const m=san(r);if(!m){console.log("bad",d.name,r);continue;}C.play(m);const f1=C.fen(),i1=push(f1,"B",d.line+" "+r,i0);
  for(const a of Object.keys(ans)){C.load(f1);const x=san(a);if(!x){console.log("bad",d.name,r,a);continue;}C.play(x);let fn=C.fen(),line=d.line+" "+r+" "+a,id=push(fn,"W",line,i1);
   const R=core.answers(fn);for(const pick of R){C.load(fn);const s=C.san(pick);C.play(pick);const f2=C.fen(),i2=push(f2,"B",line+" "+s,id);const O=core.options(f2);for(const o of O){C.load(f2);const z=C.san(o);C.play(o);const f3=C.fen(),i3=push(f3,"W",line+" "+s+" "+z,i2);
     if(DEEP&&rand()<DEEP){const R2=core.answers(f3);for(const p2 of R2){C.load(f3);const s2=C.san(p2);C.play(p2);const f4=C.fen(),i4=push(f4,"B",line+" "+s+" "+z+" "+s2,i3);for(const o2 of core.options(f4)){C.load(f4);const z2=C.san(o2);C.play(o2);push(C.fen(),"W",line+" "+s+" "+z+" "+s2+" "+z2,i4);}}}
   }}
  }}}
fs.writeFileSync("fens.json",JSON.stringify(fens));tt.sort((a,b)=>a-b);console.log(fens.length,"ms med",tt[tt.length>>1].toFixed(0),"p90",tt[Math.floor(tt.length*.9)].toFixed(0));
