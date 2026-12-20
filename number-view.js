/* Numeric OCR fallback views. The full view is always retained; a trimmed view only provides corroboration or a suggestion. */
(function(){
'use strict';
function canvasOf(w,h){const c=document.createElement('canvas');c.width=w;c.height=h;return c}
// OCR geometry provides the size of each numeric token, independently of the text order.
function inspect(data){
 const own=data?.words;
 const words=Array.isArray(own)&&own.length?own:(data?.blocks||[]).flatMap(b=>(b.paragraphs||[]).flatMap(p=>(p.lines||[]).flatMap(l=>l.words||[])));
 const tokens=words.filter(w=>w?.bbox&&[w.bbox.x0,w.bbox.y0,w.bbox.x1,w.bbox.y1].every(Number.isFinite)).map(w=>({text:String(w.text||'').normalize('NFKC'),box:w.bbox,h:w.bbox.y1-w.bbox.y0,confidence:Number(w.confidence||0)})).filter(w=>w.h>=5&&w.box.x1>w.box.x0);
 const lines=[];
 for(const t of tokens.sort((a,b)=>a.box.y0-b.box.y0||a.box.x0-b.box.x0)){
   let row=lines.find(l=>Math.min(l.y1,t.box.y1)-Math.max(l.y0,t.box.y0)>=.48*Math.min(t.h,l.y1-l.y0));
   if(!row){row={y0:t.box.y0,y1:t.box.y1,tokens:[]};lines.push(row)}
   row.tokens.push(t);row.y0=Math.min(row.y0,t.box.y0);row.y1=Math.max(row.y1,t.box.y1);
 }
 const candidates=[];let rejected=false;
 for(const row of lines){
   const sorted=row.tokens.sort((a,b)=>a.box.x0-b.box.x0),line=sorted.map(t=>t.text).join(' '),compact=line.replace(/[ \t-]/g,'');
   if(/^\d{8}$|^\d{12,14}$/.test(compact)){rejected=true;continue}
   for(let i=0;i<sorted.length;i++){
     const t=sorted[i],prev=sorted[i-1]?.text||'',next=sorted[i+1]?.text||'',next2=sorted[i+2]?.text||'';
     const ns=[...t.text.matchAll(/(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g)];
     if(ns.length!==1)continue;
     const m=ns[0],before=t.text.slice(0,m.index),after=t.text.slice(m.index+m[0].length),digits=m[0].replace(/\D/g,'');
     const left=prev+before,right=after+next+next2;
     const local=before+after;
     const tax=/税込(?:み|価格)?[:：￥¥()]*$/.test(left)||/^(?:円)?\(?税込/.test(right);
     const explicit=tax||/(?:価格|売価|[￥¥])[:：()]*$/.test(left)||/^円(?!引|OFF|値引)/i.test(right);
     if(/(?:JAN(?:コード)?|バーコード|商品(?:番号|コード)|品番|型番|CODE|SKU)[:：#]*$/i.test(left)||/(?:税抜|税別|本体価格)[:：()￥¥]*$/.test(left)&&!tax||/^(?:%|割|円(?:引|OFF|値引)|g|kg|ml|l|個|点|本|枚|袋|年|月|日|号)/i.test(right)||/[年月日]|[A-Za-z]{2,}/.test(local)&&!explicit){rejected=true;continue}
     if(digits.length>=8&&!explicit){rejected=true;continue}
     if(!explicit&&/[^0-9,.]/.test(t.text)){rejected=true;continue}
     const n=Number(m[0].replace(/,/g,''));if(!Number.isFinite(n)||n<0||n>1e12)continue;
     candidates.push({n,box:t.box,h:t.h,explicit,tax,confidence:t.confidence});
   }
 }
 if(!candidates.length)return {candidate:null,blocked:rejected};
 const priority=candidates.some(c=>c.tax)?2:candidates.some(c=>c.explicit)?1:0;
 const eligible=candidates.filter(c=>(c.tax?2:c.explicit?1:0)===priority).sort((a,b)=>b.h-a.h);
 const first=eligible[0],second=eligible.find(c=>c.n!==first.n);
 if(second&&first.h<second.h*1.36)return {candidate:null,ambiguous:true,blocked:true};
 // Large numbers inferred from geometry are always manual candidates unless an explicit price is present.
 return {candidate:first,blocked:false};
}
function priceBox(data,w,h){
 const selected=inspect(data).candidate;if(!selected)return null;
 const a=selected.box;
 if(a.x1-a.x0<8||a.y1-a.y0<8||a.x0<0||a.y0<0||a.x1>w||a.y1>h)return null;
 return a;
}
function paddedCrop(source,b){
 const w=source.width,h=source.height,p=Math.max(8,Math.round((b.y1-b.y0)*.14));
 const x0=Math.max(0,b.x0-p),y0=Math.max(0,b.y0-p),x1=Math.min(w,b.x1+p),y1=Math.min(h,b.y1+p);
 if(x1-x0<10||y1-y0<10)return null;
 const scale=Math.min(2,Math.max(1,64/(y1-y0))),cw=Math.ceil((x1-x0)*scale),ch=Math.ceil((y1-y0)*scale),pad=10;
 const c=canvasOf(cw+2*pad,ch+2*pad),ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);
 ctx.drawImage(source,x0,y0,x1-x0,y1-y0,pad,pad,cw,ch);return c;
}
function largeRegion(gray,w,h,lo,hi){
 // Segment the dark ink at a reduced resolution for speed; reject tall repeated barcode bars.
 const scale=Math.min(1,480/w,380/h),W=Math.max(1,Math.round(w*scale)),H=Math.max(1,Math.round(h*scale)),mask=new Uint8Array(W*H),labels=new Int32Array(W*H),queue=new Int32Array(W*H);
 const threshold=lo+(hi-lo)*.43;
 for(let y=0;y<H;y++)for(let x=0;x<W;x++)if(gray[Math.min(h-1,Math.floor(y/scale))*w+Math.min(w-1,Math.floor(x/scale))]<threshold)mask[y*W+x]=1;
 let comps=[],id=0;
 for(let i=0;i<mask.length;i++){
   if(!mask[i]||labels[i])continue;
   let a=0,b=0,x0=W,x1=0,y0=H,y1=0;queue[b++]=i;labels[i]=++id;
   while(a<b){
     const p=queue[a++],x=p%W,y=(p/W)|0;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
     for(const q of [x>0?p-1:-1,x<W-1?p+1:-1,y>0?p-W:-1,y<H-1?p+W:-1])if(q>=0&&mask[q]&&!labels[q]){labels[q]=id;queue[b++]=q}
   }
   const hh=y1-y0+1,ww=x1-x0+1;
   if(b>=8&&hh>=6&&ww>=1&&x0>0&&y0>0&&x1<W-1&&y1<H-1)comps.push({x0,x1,y0,y1,h:hh,w:ww,ink:b});
   if(comps.length>400)return {box:null,barcode:true};
 }
 const bars=comps.filter(c=>c.h>=12&&c.w/c.h<=.22&&c.ink/(c.w*c.h)>.65);
 let barcode=false;const banned=new Set();
 for(const a of bars){
   const group=bars.filter(b=>Math.abs(a.y0-b.y0)<=a.h*.16&&Math.abs(a.y1-b.y1)<=a.h*.16&&Math.abs(a.x0-b.x0)<a.h*8);
   if(group.length>=8){barcode=true;for(const b of group)banned.add(b)}
 }
 // Remove a barcode band, including wider bars and the small digits immediately below it.
 const barBands=[...banned];
 const good=comps.filter(c=>!banned.has(c)&&!barBands.some(b=>(Math.abs(c.y0-b.y0)<b.h*.17&&Math.abs(c.y1-b.y1)<b.h*.17)||
   (c.y0>=b.y1-2&&c.y0<=b.y1+b.h*.38&&c.h<b.h*.65&&c.x0<=b.x1+b.h*.35&&c.x1>=b.x0-b.h*.35))&&c.h>=10&&c.w/c.h<3.4&&c.h<H*.88);
 let rows=[];
 for(const c of good.sort((a,b)=>b.h-a.h)){
   let row=rows.find(r=>Math.min(r.y1,c.y1)-Math.max(r.y0,c.y0)>=Math.min(r.h,c.h)*.60&&Math.abs((r.y0+r.y1-c.y0-c.y1)/2)<r.h*.45);
   if(!row){row={h:c.h,y0:c.y0,y1:c.y1,cs:[]};rows.push(row)}
   row.cs.push(c);
 }
 let runs=[];
 for(const row of rows){
   const tall=row.cs.filter(c=>c.h>=row.h*.70).sort((a,b)=>a.x0-b.x0);
   let group=[];
   function flush(){
     if(group.length>=2||group.length===1&&group[0].w>group[0].h*1.2){
       const x0=group[0].x0,x1=group.at(-1).x1,y0=Math.min(...group.map(c=>c.y0)),y1=Math.max(...group.map(c=>c.y1));
       runs.push({x0,x1,y0,y1,h:y1-y0+1});
     }
     group=[];
   }
   for(const c of tall){if(group.length&&c.x0-group.at(-1).x1>row.h*.62)flush();group.push(c)}flush();
 }
 runs.sort((a,b)=>b.h-a.h);
 const a=runs[0],b=runs[1];
 if(!a||b&&a.h<b.h*1.40||a.h<15||(!barcode&&!comps.some(c=>c.h<a.h*.60)))return {box:null,barcode};
 return {box:{x0:a.x0/scale,y0:a.y0/scale,x1:(a.x1+1)/scale,y1:(a.y1+1)/scale},barcode};
}
function digitBand(groups,topByCol,bottomByCol,h){
 const stats=groups.map(g=>{
   let y0=h,y1=-1;
   for(let x=g.start;x<=g.end;x++){y0=Math.min(y0,topByCol[x]);y1=Math.max(y1,bottomByCol[x])}
   return {...g,y0,y1,height:y1-y0+1,width:g.end-g.start+1};
 });
 if(stats.length<3||stats.length>16)return null;
 const max=Math.max(...stats.map(g=>g.height)),runs=[];let run=[];
 const plausible=g=>g.height>=max*.78&&g.width/g.height>=.15&&g.width/g.height<=.82;
 function flush(){
   if(run.length>=2&&run.length<=8){
     const a=run[0],b=run.at(-1),i=stats.indexOf(a),j=stats.indexOf(b);
     const before=stats[i-1],after=stats[j+1];
     // A wider leading label (e.g. tax-inclusive) or wider/shorter final unit
     // separates the numeric run. Do not silently trim an ordinary digit.
     const lead=before&&before.width/before.height>1.45;
     const tail=after&&after.width/after.height>.85&&after.height<max*.85;
     if((lead||tail)&&(!before||lead)&&(!after||tail)){
       runs.push({x0:a.start,x1:b.end+1,y0:Math.min(...run.map(g=>g.y0)),y1:Math.max(...run.map(g=>g.y1))+1,count:run.length});
     }
   }
   run=[];
 }
 for(const g of stats){
   if(!plausible(g)){flush();continue}
   if(run.length&&g.start-run.at(-1).end>max*.55)flush();run.push(g);
 }
 flush();
 return runs.length===1?runs[0]:null;
}
function makeViews(source,data){

 const w=source.width,h=source.height;if(w<40||h<30)return null;
 // Contrast normalize in the scan area. Keep all of the text for primary numeric OCR.
 const full=canvasOf(w,h),cx=full.getContext('2d',{willReadFrequently:true});cx.drawImage(source,0,0);
 const img=cx.getImageData(0,0,w,h),d=img.data,gray=new Uint8Array(w*h),hist=new Uint32Array(256);
 for(let i=0;i<gray.length;i++){const k=i*4,v=(d[k]*77+d[k+1]*150+d[k+2]*29)>>8;gray[i]=v;hist[v]++}
 function percentile(p){let n=0;for(let i=0;i<256;i++){n+=hist[i];if(n>=w*h*p)return i}return 255}
 const lo=percentile(.007),hi=percentile(.99);if(hi-lo<22)return {full,trim:null,price:null};
 const col=new Uint32Array(w),row=new Uint32Array(h),topByCol=new Int32Array(w).fill(h),bottomByCol=new Int32Array(w).fill(-1);
 for(let i=0;i<gray.length;i++){const v=Math.max(0,Math.min(255,Math.round((gray[i]-lo)*255/(hi-lo)))),k=i*4;d[k]=d[k+1]=d[k+2]=v;d[k+3]=255;if(v<105){const x=i%w,y=(i/w)|0;col[x]++;row[y]++;topByCol[x]=Math.min(topByCol[x],y);bottomByCol[x]=Math.max(bottomByCol[x],y)}}
 cx.putImageData(img,0,0);
 // A single line with separated glyphs can be re-read with the possible rightmost unit omitted.
 // Never trust an omitted digit on its own; it must agree with full-frame OCR.
 const groups=[],gap=Math.max(2,Math.round(w*.006)),minInk=Math.max(2,Math.round(h*.017));
 for(let x=0;x<w;x++)if(col[x]>=minInk){let g=groups.at(-1);if(g&&x-g.end<=gap+1)g.end=x;else groups.push({start:x,end:x})}
 const gs=groups.filter(g=>g.end-g.start>=Math.max(3,w*.008));
 let top=row.findIndex(v=>v>=Math.max(3,w*.012)),bot=-1;for(let y=h-1;y>=0;y--)if(row[y]>=Math.max(3,w*.012)){bot=y;break}
 let price=null,box=priceBox(data,w,h),barcode=false,glyphCount=0;
 const info=inspect(data);
 // Prefer a visually complete digit band over an OCR word box that may omit a digit.
 const band=!info.ambiguous?digitBand(gs,topByCol,bottomByCol,h):null;
 if(band&&(!box||String(info.candidate?.n).replace(/\D/g,'').length<=band.count&&(band.x0<=box.x1&&band.x1>=box.x0&&band.y0<=box.y1&&band.y1>=box.y0))){
   price=paddedCrop(full,band);if(price)glyphCount=band.count;
 }
 if(!price&&box)price=paddedCrop(full,box);
 if(!price&&!info.ambiguous){
   const region=largeRegion(gray,w,h,lo,hi);barcode=region.barcode;
   if(region.box)price=paddedCrop(full,region.box);
 }
 if((info.blocked||barcode)&&!price)return {full,trim:null,price:null,blocked:true};
 if(!price&&gs.length>=3&&gs.length<=14){
   const stats=gs.map(g=>{let y0=h,y1=-1;for(let x=g.start;x<=g.end;x++){y0=Math.min(y0,topByCol[x]);y1=Math.max(y1,bottomByCol[x])}return {...g,y0,y1,height:y1-y0+1}});
   const max=Math.max(...stats.map(g=>g.height));
   const tall=stats.filter(g=>g.height>=max*.70&&g.end-g.start+1<=g.height*3.5);
   // Prefer a distinct run only when it is visibly larger than at least one surrounding glyph.
   const ix=tall.map(g=>stats.indexOf(g));
   if(tall.length>=2&&tall.length<=8&&tall.length<stats.length&&ix.at(-1)-ix[0]+1===ix.length&&stats.some(g=>g.height<max*.58)){
      price=paddedCrop(full,{x0:tall[0].start,x1:tall.at(-1).end+1,y0:Math.min(...tall.map(g=>g.y0)),y1:Math.max(...tall.map(g=>g.y1))+1});
   }
 }
 if(gs.length<2||gs.length>9||top<0||bot<=top)return{full,trim:null,price,glyphCount};
 const last=gs.at(-1),prev=gs.at(-2),widths=gs.slice(0,-1).map(g=>g.end-g.start+1).sort((a,b)=>a-b),med=widths[Math.floor(widths.length/2)],height=bot-top+1;
 if(last.end-last.start+1<med*1.13&&last.end<w*.95)return{full,trim:null,price,glyphCount};
 const left=Math.max(0,gs[0].start-Math.round(height*.19)),right=Math.min(last.start-1,prev.end+Math.round(height*.19)),y0=Math.max(0,top-Math.round(height*.19)),y1=Math.min(h,bot+Math.round(height*.19));
 if(right-left<15||y1-y0<15)return{full,trim:null,price,glyphCount};
 const pad=Math.max(8,Math.round(height*.08)),trim=canvasOf(right-left+2*pad,y1-y0+2*pad),tx=trim.getContext('2d');tx.fillStyle='white';tx.fillRect(0,0,trim.width,trim.height);tx.drawImage(full,left,y0,right-left,y1-y0,pad,pad,right-left,y1-y0);
 return{full,trim,price,glyphCount};
}
window.NumberView={makeViews,inspect};
})();
