/* Local price-digit OCR. Model is evaluated on-device; nothing is sent or stored. */
(function(){
'use strict';
let network=null;
function unpack(x){
 const s=atob(x.b64),out=new Float32Array(s.length/2);
 for(let i=0;i<out.length;i++){let v=s.charCodeAt(i*2)|(s.charCodeAt(i*2+1)<<8);if(v>=32768)v-=65536;out[i]=v*x.scale}
 return out;
}
function predict(input){
 if(!network){const m=window.DigitModel;if(!m)return null;network={labels:m.labels,layers:m.layers.map(l=>({n:l.n,w:unpack(l.w),b:unpack(l.b)}))}}
 let a=input;
 for(let k=0;k<network.layers.length;k++){
   const l=network.layers[k],z=new Float32Array(l.n);
   z.set(l.b);
   for(let i=0;i<a.length;i++){const v=a[i];if(!v)continue;const start=i*l.n;for(let j=0;j<l.n;j++)z[j]+=v*l.w[start+j]}
   if(k!==network.layers.length-1)for(let j=0;j<z.length;j++)z[j]=Math.max(0,z[j]);
   a=z;
 }
 let best=0,second=-Infinity;for(let i=1;i<a.length;i++)if(a[i]>a[best])best=i;
 let sum=0;for(let i=0;i<a.length;i++){sum+=Math.exp(a[i]-a[best]);if(i!==best)second=Math.max(second,a[i])}
 return {ch:network.labels[best],confidence:1/sum,margin:a[best]-second};
}
function otsu(hist,total){
 let sum=0;for(let i=0;i<256;i++)sum+=i*hist[i];let c=0,s=0,score=-1,best=127;
 for(let t=0;t<255;t++){c+=hist[t];s+=hist[t]*t;if(!c||c===total)continue;const d=s/c-(sum-s)/(total-c),v=c*(total-c)*d*d;if(v>score){score=v;best=t}}
 return best;
}
function glyph(mask,w,x0,y0,x1,y1){
 const bw=x1-x0+1,bh=y1-y0+1,scale=17/Math.max(bw,bh),nw=Math.max(1,Math.round(bw*scale)),nh=Math.max(1,Math.round(bh*scale)),ox=(20-nw)>>1,oy=(20-nh)>>1,out=new Float32Array(400);
 for(let y=0;y<nh;y++)for(let x=0;x<nw;x++){
   let n=0;for(let yy=0;yy<4;yy++)for(let xx=0;xx<4;xx++){
     const sx=Math.min(x1,Math.floor(x0+(x+(xx+.5)/4)*bw/nw)),sy=Math.min(y1,Math.floor(y0+(y+(yy+.5)/4)*bh/nh));n+=mask[sy*w+sx]?1:0
   }
   out[(oy+y)*20+ox+x]=n/16;
 }
 return predict(out);
}
function components(mask,w,h){
 const visited=new Uint8Array(w*h),queue=new Int32Array(w*h),out=[];
 for(let i=0;i<mask.length;i++){
   if(!mask[i]||visited[i])continue;
   let head=0,tail=0,x0=w,y0=h,x1=0,y1=0;queue[tail++]=i;visited[i]=1;
   while(head<tail){const p=queue[head++],x=p%w,y=(p/w)|0;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
     for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const X=x+dx,Y=y+dy;if(X<0||X>=w||Y<0||Y>=h)continue;const q=Y*w+X;if(mask[q]&&!visited[q]){visited[q]=1;queue[tail++]=q}}
   }
   if(tail>=Math.max(4,w*h*.00005))out.push({x0,y0,x1,y1,ink:tail});
   if(out.length>140)return [];
 }
 return out;
}
function segment(mask,w,h){
 const cs=components(mask,w,h);if(!cs.length)return null;
 const plausible=cs.filter(c=>{const H=c.y1-c.y0+1,W=c.x1-c.x0+1;return H>=Math.max(11,h*.22)&&H<=h*.97&&W<=H*2.9&&c.ink>=H*.8});
 if(!plausible.length)return null;
 const tallest=Math.max(...plausible.map(c=>c.y1-c.y0+1)),big=plausible.filter(c=>c.y1-c.y0+1>=tallest*.58);
 const top=Math.min(...big.map(c=>c.y0)),bottom=Math.max(...big.map(c=>c.y1)),H=bottom-top+1;
 if(H>tallest*1.42||big.some(c=>c.x0===0||c.y0===0||c.x1===w-1||c.y1===h-1))return null;
 // A second text line, barcode, or visibly clipped glyph makes this a non-numeric region.
 if(cs.some(c=>c.ink>tallest*1.5&&(c.y1<top-2||c.y0>bottom+2)))return null;
 const active=cs.filter(c=>c.y1>=top-1&&c.y0<=bottom+H*.13&&(c.y1-c.y0+1>=H*.30||c.ink>=H*.20));
 if(!active.length)return null;
 const groups=[];
 for(const c of active.sort((a,b)=>a.x0-b.x0)){
   const g=groups.at(-1);
   if(g&&c.x0<=g.x1){g.x1=Math.max(g.x1,c.x1);g.y0=Math.min(g.y0,c.y0);g.y1=Math.max(g.y1,c.y1)}
   else groups.push({...c});
 }
 if(groups.length>10)return null;
 let str='',confidence=1;
 function classify(g){
   const ht=g.y1-g.y0+1,wd=g.x1-g.x0+1;
   if(ht<H*.24&&wd<H*.24&&g.y1>=top+H*.72)return {ch:'.',confidence:.96};
   if(ht<H*.50||wd>ht*1.4||wd<ht*.10||g.x0<1||g.x1>=w-1)return null;
   const p=glyph(mask,w,g.x0,g.y0,g.x1,g.y1);
   return p&&p.ch!=='?'&&p.confidence>=.65?p:null;
 }
 for(const g of groups){
   const ht=g.y1-g.y0+1,wd=g.x1-g.x0+1;
   let p=classify(g);
   // A wide joined shape might be a percent sign or two touching digits.
   // Leave those cases to the general recognizer rather than guessing two digits.
   if(wd>ht*1.12)return null;
   if(!p)return null;str+=p.ch;confidence=Math.min(confidence,p.confidence);
 }
 if(!/^\d{1,8}(?:\.\d{1,3})?$/.test(str))return null;
 return {text:str,confidence};
}
function read(source){
 if(!window.DigitModel||!source.width||!source.height)return null;
 const sc=Math.min(1,480/source.width,300/source.height),w=Math.round(source.width*sc),h=Math.round(source.height*sc);if(w<30||h<20)return null;
 const c=document.createElement('canvas');c.width=w;c.height=h;const cx=c.getContext('2d',{willReadFrequently:true});cx.drawImage(source,0,0,w,h);
 const d=cx.getImageData(0,0,w,h).data,g=new Uint8Array(w*h),hist=new Uint32Array(256),edges=[];
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x,k=i*4,v=(d[k]*77+d[k+1]*150+d[k+2]*29)>>8;g[i]=v;hist[v]++;if(x===0||y===0||x===w-1||y===h-1)edges.push(v)}
 let lo=0,hi=255,n=0;while(lo<255&&(n+=hist[lo])<w*h*.01)lo++;n=0;while(hi>0&&(n+=hist[hi])<w*h*.01)hi--;if(hi-lo<28)return null;
 edges.sort((a,b)=>a-b);const reverse=edges[edges.length>>1]<(lo+hi)/2;
 const t=otsu(hist,w*h),delta=Math.max(8,Math.round((hi-lo)*.085)),votes=[];
 for(const off of [0,-delta,delta]){
   const threshold=Math.max(lo+6,Math.min(hi-6,t+off)),mask=new Uint8Array(w*h);let count=0;
   for(let i=0;i<g.length;i++)if(reverse?g[i]>=threshold:g[i]<=threshold){mask[i]=1;count++}
   if(count<15||count>mask.length*.48)continue;
   const r=segment(mask,w,h);if(r)votes.push(r);
 }
 const groups=new Map();for(const v of votes){let a=groups.get(v.text);if(a){a.count++;a.confidence=Math.min(a.confidence,v.confidence)}else groups.set(v.text,{...v,count:1})}
 const sorted=[...groups.values()].sort((a,b)=>b.count-a.count||b.confidence-a.confidence),a=sorted[0],b=sorted[1];
 if(!a||b&&a.count===b.count)return null;
 return {...a,high:a.count>=2&&a.confidence>=.90,conflict:!!b};
}
window.DigitRead={read,predict};
})();
