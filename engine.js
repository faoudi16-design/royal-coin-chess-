/* Chess rules: board = 64 squares, 0 = a8 */
const KN=[[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]],DG=[[1,1],[1,-1],[-1,1],[-1,-1]],OR=[[1,0],[-1,0],[0,1],[0,-1]];
function newGame(){const b=Array(64).fill(null),back='rnbqkbnr';for(let i=0;i<8;i++){b[i]='b'+back[i];b[8+i]='bp';b[48+i]='wp';b[56+i]='w'+back[i];}
 return {b,turn:'w',castle:'KQkq',ep:-1,half:0}}
const sq=(x,y)=>x>=0&&x<8&&y>=0&&y<8?y*8+x:-1;
function attacked(b,i,by){const x=i%8,y=i>>3,at=(dx,dy)=>{const s=sq(x+dx,y+dy);return s<0?null:b[s]};
 const pd=by==='w'?1:-1;if(at(1,pd)===by+'p'||at(-1,pd)===by+'p')return true;
 if(KN.some(d=>at(d[0],d[1])===by+'n'))return true;
 if([...DG,...OR].some(d=>at(d[0],d[1])===by+'k'))return true;
 for(const[dirs,t]of[[DG,'b'],[OR,'r']])for(const[dx,dy]of dirs)for(let k=1;k<8;k++){const s=sq(x+dx*k,y+dy*k);if(s<0)break;const p=b[s];if(p){if(p[0]===by&&(p[1]===t||p[1]==='q'))return true;break}}
 return false}
const inCheck=(g,c)=>attacked(g.b,g.b.indexOf(c+'k'),c==='w'?'b':'w');
function pseudo(g){const{b,turn:c}=g,o=c==='w'?'b':'w',out=[];
 for(let i=0;i<64;i++){const p=b[i];if(!p||p[0]!==c)continue;const x=i%8,y=i>>3,t=p[1];
  const add=(to,ex)=>out.push({from:i,to,...ex});
  if(t==='p'){const d=c==='w'?-1:1,pr=to=>{if((to>>3)===0||(to>>3)===7)for(const q of'qrbn')add(to,{promo:q});else add(to)};
   const f=sq(x,y+d);if(f>=0&&!b[f]){pr(f);const f2=sq(x,y+2*d);if(y===(c==='w'?6:1)&&!b[f2])add(f2,{double:true})}
   for(const dx of[-1,1]){const s=sq(x+dx,y+d);if(s<0)continue;if(b[s]&&b[s][0]===o)pr(s);else if(s===g.ep)add(s,{ep:true})}}
  else if(t==='n'||t==='k'){for(const[dx,dy]of t==='n'?KN:[...DG,...OR]){const s=sq(x+dx,y+dy);if(s>=0&&(!b[s]||b[s][0]===o))add(s)}
   if(t==='k'){const h=c==='w'?56:0,K=c==='w'?'K':'k',Q=c==='w'?'Q':'q';
    if(i===h+4&&!attacked(b,i,o)){
     if(g.castle.includes(K)&&b[h+7]===c+'r'&&!b[h+5]&&!b[h+6]&&!attacked(b,h+5,o)&&!attacked(b,h+6,o))add(h+6,{castle:'k'});
     if(g.castle.includes(Q)&&b[h]===c+'r'&&!b[h+1]&&!b[h+2]&&!b[h+3]&&!attacked(b,h+3,o)&&!attacked(b,h+2,o))add(h+2,{castle:'q'})}}}
  else for(const[dx,dy]of t==='b'?DG:t==='r'?OR:[...DG,...OR])for(let k=1;k<8;k++){const s=sq(x+dx*k,y+dy*k);if(s<0||(b[s]&&b[s][0]===c))break;add(s);if(b[s])break}}
 return out}
function apply(g,m){const b=g.b.slice(),p=b[m.from],c=g.turn,cap=b[m.to]||m.ep;
 b[m.to]=m.promo?c+m.promo:p;b[m.from]=null;
 if(m.ep)b[m.to+(c==='w'?8:-8)]=null;
 if(m.castle){const h=c==='w'?56:0,[f,t]=m.castle==='k'?[h+7,h+5]:[h,h+3];b[t]=b[f];b[f]=null}
 let cs=g.castle;const lose={60:'KQ',4:'kq',63:'K',56:'Q',7:'k',0:'q'};
 for(const s of[m.from,m.to])if(lose[s])for(const ch of lose[s])cs=cs.replace(ch,'');
 return {b,turn:c==='w'?'b':'w',castle:cs,ep:m.double?(m.from+m.to)/2:-1,half:p[1]==='p'||cap?0:g.half+1}}
const legal=g=>pseudo(g).filter(m=>!inCheck(apply(g,m),g.turn));
const key=g=>g.b.map(p=>p||'-').join('')+g.turn+g.castle+g.ep;
function bareSide(b,c){const m=b.filter(p=>p&&p[0]===c&&p[1]!=='k');return m.length===0||(m.length===1&&'bn'.includes(m[0][1]))}
/* returns null | 'mate' | 'stalemate' | 'draw' */
function status(g,hist){if(!legal(g).length)return inCheck(g,g.turn)?'mate':'stalemate';
 if(g.half>=100||(bareSide(g.b,'w')&&bareSide(g.b,'b'))||hist.filter(k=>k===key(g)).length>=3)return'draw';return null}
export {newGame,legal,apply,key,status,inCheck,bareSide};
