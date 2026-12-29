const C=require("./engine.js"),fs=require("fs"),{makeCore,START,shift,wanted,follow}=require("./core.js"),BOOK=fs.readFileSync("book.txt","utf8");
const N=+process.argv[2]||6,G=+process.argv[3]||30,swap=+(process.argv[4]||0.15),S=+process.argv[5]||77,CALM=4;
const t0=performance.now(),core=makeCore(C,BOOK,S);const {rand}=core;const agg=[];const fens=[];let slow=0;
const visitor=(fen)=>{C.load(fen);const r=rand();const w=C.weigh({margin:r<.85?35:120,nodes:6000});const k=core.usual();const kn=w.sound.filter(m=>k[core.id(m)]);if(kn.length&&rand()<.7)return kn[Math.floor(rand()*kn.length)];return w.sound.map(m=>[C.natural(m)+rand()*5,m]).sort((a,b)=>b[0]-a[0])[0][1];};
const go=(b,m,who)=>{C.load(b.fen);b.line.push(C.san(m));C.play(m);b.fen=C.fen();b.at=shift(b.at,m).at;{const up=b.id??-1;b.id=fens.push([b.fen,who,b.line.join(" "),up])-1;};};
for(let g=0;g<G;g++){
 let boards=Array.from({length:N},()=>({fen:C.start,at:START,line:[]})),hand=0;
 C.load(C.start);const f=["e4","d4","e4","d4","c4","Nf3"][Math.floor(rand()*6)];let m=C.legal().find(x=>C.san(x)===f);if(rand()<.15)m=C.legal()[Math.floor(rand()*20)];
 boards.forEach(b=>go(b,m,"V"));const sp=core.split(boards[0].fen,N);boards.forEach((b,i)=>go(b,sp[i],"B"));
 for(let ply=1;ply<(+process.env.PLY||16);ply++){
  if(boards[hand].over)break; m=visitor(boards[hand].fen);
  const c={same:0,man:0,own:0},man=boards[hand].at.indexOf(m.from);
  boards.forEach((b,i)=>{if(i===hand||b.over)return;b.plan=core.ready(b.fen,wanted(b.at,boards[hand].at));});
  go(boards[hand],m,"V");const mid={fen:boards[hand].fen,at:boards[hand].at,line:boards[hand].line.slice(),id:boards[hand].id};
  boards.forEach((b,i)=>{if(i!==hand&&!b.over){const f=follow(b,man,m.to);if(!f){b.over=1;return;}c[f.how]++;b.stray=f.how==='own'?(b.stray||0)+1:0;go(b,f.move,"W");}
   if(b.over)return;const r=core.reply(b.fen,[],i===hand?0:CALM);if(!r){b.over=1;return;}go(b,r,"B");if(i===hand)mid.r=r;});
  if(process.env.NEW&&mid.r){const not=[mid.r];for(let k=0;k<+process.env.NEW;k++){const w=boards.map((b,i)=>[i===hand||b.over&&i===hand?-1:(b.over?9:b.stray||0),i]).sort((x,y)=>y[0]-x[0])[0];if(w[0]>=(+process.env.AT||2)){const r=core.rival(mid.fen,not);c.none2=(c.none2||0);if(r){not.push(r);const b={fen:mid.fen,at:mid.at,line:mid.line.slice(),id:mid.id,stray:0};go(b,r,"B");boards[w[1]]=b;c.neu=(c.neu||0)+1;}}}}
  (agg[ply]=agg[ply]||[]).push(c);if(rand()<swap)hand=Math.floor(rand()*N);
 }
 if(g<2)boards.forEach(b=>console.log(b.line.join(" ")));
}
const av=(a,k)=>(a.reduce((s,c)=>s+c[k],0)/a.length).toFixed(2);
agg.forEach((a,i)=>a&&console.log(`move ${i+1}: same ${av(a,"same")} man ${av(a,"man")} own ${av(a,"own")} new ${(a.reduce((s,c)=>s+(c.neu||0),0)/a.length).toFixed(2)} | none ${(100*a.filter(c=>!c.same).length/a.length).toFixed(0)}% n${a.length}`));
fs.writeFileSync(`fens${S}.json`,JSON.stringify(fens));console.log(fens.length,((performance.now()-t0)/1000).toFixed(0)+"s");
