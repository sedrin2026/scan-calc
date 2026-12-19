/* Numeric OCR fallback views. The full view is always retained; a trimmed view only provides corroboration or a suggestion. */
(function(){
'use strict';
function canvasOf(w,h){const c=document.createElement('canvas');c.width=w;c.height=h;return c}
function makeViews(source){
 const w=source.width,h=source.height;if(w<40||h<30)return null;
 // Contrast normalize in the scan area. Keep all of the text for primary numeric OCR.
 const full=canvasOf(w,h),cx=full.getContext('2d',{willReadFrequently:true});cx.drawImage(source,0,0);
 const img=cx.getImageData(0,0,w,h),d=img.data,gray=new Uint8Array(w*h),hist=new Uint32Array(256);
 for(let i=0;i<gray.length;i++){const k=i*4,v=(d[k]*77+d[k+1]*150+d[k+2]*29)>>8;gray[i]=v;hist[v]++}
 function percentile(p){let n=0;for(let i=0;i<256;i++){n+=hist[i];if(n>=w*h*p)return i}return 255}
 const lo=percentile(.007),hi=percentile(.99);if(hi-lo<26)return null;
 const col=new Uint32Array(w),row=new Uint32Array(h);
 for(let i=0;i<gray.length;i++){const v=Math.max(0,Math.min(255,Math.round((gray[i]-lo)*255/(hi-lo)))),k=i*4;d[k]=d[k+1]=d[k+2]=v;d[k+3]=255;if(v<105){col[i%w]++;row[(i/w)|0]++}}
 cx.putImageData(img,0,0);
 // A single line with separated glyphs can be re-read with the possible rightmost unit omitted.
 // Never trust an omitted digit on its own; it must agree with full-frame OCR.
 const groups=[],gap=Math.max(2,Math.round(w*.006)),minInk=Math.max(2,Math.round(h*.017));
 for(let x=0;x<w;x++)if(col[x]>=minInk){let g=groups.at(-1);if(g&&x-g.end<=gap+1)g.end=x;else groups.push({start:x,end:x})}
 const gs=groups.filter(g=>g.end-g.start>=Math.max(3,w*.008));
 let top=row.findIndex(v=>v>=Math.max(3,w*.012)),bot=-1;for(let y=h-1;y>=0;y--)if(row[y]>=Math.max(3,w*.012)){bot=y;break}
 if(gs.length<2||gs.length>9||top<0||bot<=top)return{full,trim:null};
 const last=gs.at(-1),prev=gs.at(-2),widths=gs.slice(0,-1).map(g=>g.end-g.start+1).sort((a,b)=>a-b),med=widths[Math.floor(widths.length/2)],height=bot-top+1;
 if(last.end-last.start+1<med*1.13&&last.end<w*.95)return{full,trim:null};
 const left=Math.max(0,gs[0].start-Math.round(height*.19)),right=Math.min(last.start-1,prev.end+Math.round(height*.19)),y0=Math.max(0,top-Math.round(height*.19)),y1=Math.min(h,bot+Math.round(height*.19));
 if(right-left<15||y1-y0<15)return{full,trim:null};
 const pad=Math.max(8,Math.round(height*.08)),trim=canvasOf(right-left+2*pad,y1-y0+2*pad),tx=trim.getContext('2d');tx.fillStyle='white';tx.fillRect(0,0,trim.width,trim.height);tx.drawImage(full,left,y0,right-left,y1-y0,pad,pad,right-left,y1-y0);
 return{full,trim};
}
window.NumberView={makeViews};
})();
