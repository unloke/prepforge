const C=require("./engine.js"),{makeCore}=require("./core.js"),fs=require("fs"),DECK=require("./deck.js");const core=makeCore(C,fs.readFileSync("book.txt","utf8"),+process.argv[2]||3),{rand}=core;
const fens=[];const san=(s)=>C.legal().find(m=>C.san(m).replace(/[+#]/,"")===s);
const push=(f,w,l,up)=>fens.push({fen:f,who:w,line:l,up})-1;const tt=[];
for(const d of DECK){C.load(C.start);const L=d.line.split(" ");for(const s of L)C.play(san(s));const f=C.fen(),i0=push(f,"-",d.line,-1);
 for(const [r,ans] of Object.entries(d.ready)){C.load(f);const m=san(r);if(!m){console.log("bad",d.name,r);continue;}C.play(m);const f1=C.fen(),i1=push(f1,"B",d.line+" "+r,i0);
  for(const a of Object.keys(ans)){C.load(f1);const x=san(a);if(!x){console.log("bad",d.name,r,a);continue;}C.play(x);let fn=C.fen(),line=d.line+" "+r+" "+a,id=push(fn,"W",line,i1);
   for(let k=0;k<3;k++){let t=performance.now();const R=core.answers(fn);tt.push(performance.now()-t);if(!R.length)break;C.load(fn);const names=R.map(C.san);const pick=R[Math.floor(rand()*Math.min(R.length,2))];const s=C.san(pick);C.play(pick);fn=C.fen();line+=" "+s;id=push(fn,"B",line,id);t=performance.now();const O=core.options(fn);tt.push(performance.now()-t);if(!O.length)break;C.load(fn);const on=O.map(C.san);if(+process.argv[2]===3)console.log(k,line,"|",names.join(","),"|",on.join(" "));
     let nx=null;O.forEach(o=>{C.load(fn);const z=C.san(o);C.play(o);const q=push(C.fen(),"W",line+" "+z,id);if(!nx||rand()<.4)nx=[C.fen(),line+" "+z,q];});[fn,line,id]=nx;}
  }}}
fs.writeFileSync("fens.json",JSON.stringify(fens));tt.sort((a,b)=>a-b);console.log(fens.length,"ms med",tt[tt.length>>1].toFixed(0),"p90",tt[Math.floor(tt.length*.9)].toFixed(0));
