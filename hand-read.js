/* Fast local fallback for clearly separated, handwritten digits. No network or image storage. */
(function(){
'use strict';
const S=16,THRESH=.96;
function predict(m,input){
 if(!m)return null;
 const n=m.hidden||m.b0.length,hidden=new Float32Array(n);
 for(let j=0;j<n;j++){let z=m.b0[j];for(let i=0;i<256;i++)z+=input[i]*m.w0[i*n+j];hidden[j]=Math.max(0,z)}
 const out=new Float32Array(m.labels.length);let max=-Infinity,best=0;
 for(let j=0;j<out.length;j++){let z=m.b1[j];for(let i=0;i<n;i++)z+=hidden[i]*m.w1[i*out.length+j];out[j]=z;if(z>max){max=z;best=j}}
 let sum=0;for(let j=0;j<out.length;j++)sum+=Math.exp(out[j]-max);
 return {ch:m.labels[best],confidence:1/sum};
}
function classify(input){
 const old=predict(window.HandModel,input),fresh=predict(window.HandStyleModel,input);
 if(!old)return fresh;if(!fresh)return old;
 if(old.ch===fresh.ch)return {ch:fresh.ch,confidence:Math.max(old.confidence,fresh.confidence)};
 // Original symbol recognition is retained. Disagreement cannot be treated as a high-confidence match.
 if((old.ch==='円'||old.ch==='%')&&old.confidence>=.85)return {...old,confidence:Math.min(.89,old.confidence)};
 if(fresh.confidence<.72&&old.confidence>.90&&/^\d$/.test(old.ch))return {...old,confidence:Math.min(.89,old.confidence)};
 return {...fresh,confidence:Math.min(.94,fresh.confidence)};
}
function glyphVector(labels,w,group){
 const x0=group.x0,x1=group.x1,y0=group.y0,y1=group.y1,bw=x1-x0+1,bh=y1-y0+1;
 const nw=Math.max(1,Math.round(bw*Math.min(13/bw,13/bh))),nh=Math.max(1,Math.round(bh*Math.min(13/bw,13/bh))),ox=Math.floor((S-nw)/2),oy=Math.floor((S-nh)/2),v=new Float32Array(S*S),ids=new Set(group.cs.map(c=>c.id));
 for(let y=0;y<nh;y++)for(let x=0;x<nw;x++){
   let sum=0,samples=0;
   const sx=x0+x*bw/nw,ex=x0+(x+1)*bw/nw,sy=y0+y*bh/nh,ey=y0+(y+1)*bh/nh;
   for(let i=0;i<4;i++)for(let j=0;j<4;j++){const xx=Math.min(x1,Math.floor(sx+(ex-sx)*(i+.5)/4)),yy=Math.min(y1,Math.floor(sy+(ey-sy)*(j+.5)/4));sum+=ids.has(labels[yy*w+xx])?1:0;samples++}
   v[(oy+y)*S+ox+x]=sum/samples;
 }
 return v;
}
function classifyGroup(labels,w,group){
 const single=classify(glyphVector(labels,w,group));
 if(!single)return null;
 const bw=group.x1-group.x0+1,bh=group.y1-group.y0+1;
 if((single.ch!=='?'&&single.confidence>=.88&&bw<bh*1.13)||bw<bh*.54)return single;
 const ids=new Set(group.cs.map(c=>c.id)),proj=[];
 for(let xx=group.x0;xx<=group.x1;xx++){let n=0;for(let yy=group.y0;yy<=group.y1;yy++)if(ids.has(labels[yy*w+xx]))n++;proj.push(n)}
 const candidates=[];
 for(let i=Math.max(2,Math.round(bw*.15));i<Math.round(bw*.86);i++)if(proj[i]<=bh*.23)candidates.push(i);
 candidates.sort((a,b)=>proj[a]-proj[b]);let best=null;
 function sub(left,right){
   let y0=group.y1,y1=group.y0;
   for(let xx=left;xx<=right;xx++)for(let yy=group.y0;yy<=group.y1;yy++)if(ids.has(labels[yy*w+xx])){y0=Math.min(y0,yy);y1=Math.max(y1,yy)}
   if(y1<=y0)return null;
   return classify(glyphVector(labels,w,{x0:left,x1:right,y0,y1,cs:group.cs}));
 }
 const cuts=candidates.slice(0,10).sort((a,b)=>a-b);
 for(const i of cuts){
   if(i<bh*.20||bw-i<bh*.20)continue;
   const a=sub(group.x0,group.x0+i-1),b=sub(group.x0+i,group.x1);
   if(a&&b&&/^\d$/.test(a.ch)&&/^\d$/.test(b.ch)&&a.confidence>=.82&&b.confidence>=.82){
     const confidence=Math.min(a.confidence,b.confidence)*.96;
     if(!best||confidence>best.confidence)best={ch:a.ch+b.ch,confidence};
   }
 }
 // Connected three-digit prices can have two valleys. Only split very wide groups,
 // and only when each resulting glyph has reasonable shape and a confident digit.
 if(bw>bh*1.75){
   for(let i=0;i<cuts.length;i++)for(let j=i+1;j<cuts.length;j++){
     const A=cuts[i],B=cuts[j],widths=[A,B-A,bw-B];
     if(widths.some(w=>w<bh*.19||w>bh*1.08))continue;
     const a=sub(group.x0,group.x0+A-1),b=sub(group.x0+A,group.x0+B-1),c=sub(group.x0+B,group.x1);
     if([a,b,c].every(x=>x&&/^\d$/.test(x.ch)&&x.confidence>=.83)){
       const confidence=Math.min(a.confidence,b.confidence,c.confidence)*.94;
       if(!best||confidence>best.confidence)best={ch:a.ch+b.ch+c.ch,confidence};
     }
   }
 }
 if(bw>bh*1.18&&best)return best;
 return best&&best.confidence>single.confidence-.12?best:single;
}
function merge(g,c){g.x0=Math.min(g.x0,c.x0);g.x1=Math.max(g.x1,c.x1);g.y0=Math.min(g.y0,c.y0);g.y1=Math.max(g.y1,c.y1);g.cs.push(c)}
function makeGroup(c){return{x0:c.x0,x1:c.x1,y0:c.y0,y1:c.y1,cs:[c]}}
function read(canvas){
 if(!window.HandModel)return null;
 // Shrink the frame for fast segmentation, but preserve the source aspect ratio.
 const scale=Math.min(1,520/canvas.width,420/canvas.height),w=Math.max(1,Math.round(canvas.width*scale)),h=Math.max(1,Math.round(canvas.height*scale));
 if(w<80||h<40)return null;
 const c=document.createElement('canvas');c.width=w;c.height=h;const x=c.getContext('2d',{willReadFrequently:true});x.drawImage(canvas,0,0,w,h);const data=x.getImageData(0,0,w,h).data;
 const g=new Uint8Array(w*h),sat=new Uint32Array((w+1)*(h+1)),stride=w+1,mask=new Uint8Array(w*h);
 for(let y=0;y<h;y++){let sum=0;for(let xx=0;xx<w;xx++){let i=y*w+xx,j=i*4,v=(data[j]*77+data[j+1]*150+data[j+2]*29)>>8;g[i]=v;sum+=v;sat[(y+1)*stride+xx+1]=sum+sat[y*stride+xx+1]}}
 let count=0,radius=Math.max(10,Math.round(Math.min(w,h)/9));
 for(let y=0;y<h;y++){const t=Math.max(0,y-radius),b=Math.min(h,y+radius+1);for(let xx=0;xx<w;xx++){const l=Math.max(0,xx-radius),r=Math.min(w,xx+radius+1),mean=(sat[b*stride+r]-sat[t*stride+r]-sat[b*stride+l]+sat[t*stride+l])/((b-t)*(r-l));const i=y*w+xx;
 if(g[i]<mean-19&&g[i]<210){mask[i]=1;count++}}}
 if(count<40||count>w*h*.35)return null;
 const labels=new Int32Array(w*h),queue=new Int32Array(w*h);let next=0,comps=[];
 for(let i=0;i<mask.length;i++){if(!mask[i]||labels[i])continue;let head=0,tail=0,id=++next;queue[tail++]=i;labels[i]=id;let x0=w,y0=h,x1=0,y1=0;
 while(head<tail){let j=queue[head++],xx=j%w,yy=(j/w)|0;x0=Math.min(x0,xx);x1=Math.max(x1,xx);y0=Math.min(y0,yy);y1=Math.max(y1,yy);
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){let X=xx+dx,Y=yy+dy;if(X<0||X>=w||Y<0||Y>=h)continue;const k=Y*w+X;if(mask[k]&&!labels[k]){labels[k]=id;queue[tail++]=k}}
 }
 if(tail>=Math.max(6,w*h*.000035)&&x1-x0>=1&&y1-y0>=1)comps.push({id,x0,x1,y0,y1,n:tail});
 if(comps.length>100)return null;
 }
 // Ignore a surrounding drawn sticker outline, not any inner text.
 comps=comps.filter(a=>{const bw=a.x1-a.x0+1,bh=a.y1-a.y0+1;return !(a.n/(bw*bh)<.20&&bw>25&&bh>20&&comps.filter(b=>b!==a&&b.x0>=a.x0&&b.x1<=a.x1&&b.y0>=a.y0&&b.y1<=a.y1).length>=2)});
 if(!comps.length||comps.length>35)return null;
 const maxH=Math.max(...comps.map(c=>c.y1-c.y0+1));if(maxH<12||maxH>h*.91)return null;
 // A large shadow or out-of-frame object makes this simple fallback unsafe.
 if(comps.some(c=>c.x0<2||c.y0<2||c.x1>=w-2||c.y1>=h-2))return null;
 const lines=[];
 for(const a of [...comps].sort((a,b)=>(b.y1-b.y0)-(a.y1-a.y0))){
   let line=lines.find(l=>Math.min(l.y1,a.y1)-Math.max(l.y0,a.y0)>=-maxH*.035&&Math.abs((l.y0+l.y1-a.y0-a.y1)/2)<maxH*.68);
   if(line)merge(line,a);else if(a.y1-a.y0+1>=Math.max(8,maxH*.28))lines.push(makeGroup(a));
 }
 if(!lines.length||lines.length>2)return null;
 let output=[],confidence=1;
 for(const line of lines.sort((a,b)=>a.y0-b.y0)){
  const hs=line.y1-line.y0+1,groups=[];
  for(const a of [...line.cs].sort((a,b)=>a.x0-b.x0)){
   let last=groups.at(-1);
   if(last&&a.x0<=last.x1+Math.max(1,Math.round(hs*.025)))merge(last,a);else groups.push(makeGroup(a));
  }
  if(groups.length>9)return null;
  let str='';
  for(const group of groups){
   if(group.y1-group.y0+1<hs*.25&&group.x1-group.x0+1<hs*.16)return null;
   const bw=group.x1-group.x0+1,bh=group.y1-group.y0+1;
   if(bw>bh*2.85)return null;
   const hit=classifyGroup(labels,w,group);if(!hit)return null;
   str+=hit.ch;confidence=Math.min(confidence,hit.confidence);
  }
  output.push(str);
 }
 const text=output.join('\n');
 // Never automatically ignore unrecognized glyphs or invent a missing percent sign.
 const complete=output.every(l=>/^\d{1,8}(?:円|%)?$/.test(l));
 if(complete&&ScanCalc.signature(ScanCalc.analyze(text)))return{text,confidence,complete:true,high:confidence>=THRESH};
 // A trailing unknown may be a unit; suggest only, never automatically accept.
 
 return null;
}
window.HandRead={read,classify};
})();
