'use strict';
const $=id=>document.getElementById(id),engine=ScanCalc.create(),video=$('video'),scanner=$('scanner'),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
const OCR_URL='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', WORKER_URL='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js', CORE_URL='https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1';
let stream=null,worker=null,workerPromise=null,scriptPromise=null,active=false,session=0,timer=0,busy=false,stable='',hits=0,empty=0,locked='',lastPrice=null,blockedPrice=null,pass=0,manualCandidate=null,readEpoch=0,numericWorker=null,numericPromise=null,numericFailures=0,numericEmpty=0,numericTimer=0,candidateRetries=0,focusPoint=null,focusReads=[];
let photoCanvas=null,photoURL=null,photoRevision=0,photoTask=Promise.resolve(),photoRegion=null;
let selectionDrag=null,dragClickUntil=0;
try{engine.setMode(localStorage.getItem('scan-calc-mode')||'sequential')}catch{}
function status(t,type=''){const e=$('status');e.textContent=t;e.className='status '+type}
function render(){
 const s=engine.state,shown=s.answer===null?'0':s.answer.toLocaleString('ja-JP',{maximumFractionDigits:10,useGrouping:true});
 const expression=$('expression'),full=s.fullExpr||'0円';
 expression.classList.toggle('long',full.length>24);
 if(expression.textContent!==full){expression.textContent=full;expression.scrollTop=expression.scrollHeight;}
$('fullExpression').value=full+(s.solved?' ＝ '+shown+'円':'');
 $('calcMode').value=s.mode;
 $('answerLine').hidden=!s.solved;$('display').classList.toggle('solved',s.solved);
 $('result').textContent=shown;$('result').classList.toggle('small',shown.length>9);
 $('formula').textContent=(s.solved?'計算結果':(s.hasValue?'計算式（＝で計算）':'最初の金額をスキャン'))+(s.mode==='precedence'?' ・ ×÷優先':'');
 $('hint').textContent=s.solved?'タップで手動入力・取消':'未計算 ・ タップで手動入力・取消';
 document.querySelectorAll('[data-key]').forEach(b=>b.classList.toggle('selected',b.dataset.key===s.pending));
}
function clearScanBadge(){scanner.classList.remove('success');$('scanOk').hidden=true}
function resultLabel(x){return x.kind==='number'?x.n+'円':x.kind==='discount'?(x.discount.n+(x.discount.type==='percent'?'%引':'円引')):x.kind==='combined'?x.n+'円 / '+x.discount.n+(x.discount.type==='percent'?'%引':'円引'):''}
function feedback(r,scanResult=null){
 render();status(r.message,r.ok?'good':'warn');
 if(r.ok&&scanResult){scanner.classList.add('success');$('scanOk').textContent='SCAN OK · '+resultLabel(scanResult);$('scanOk').hidden=false}
 else if(!scanResult)clearScanBadge();
}
function fetchScript(){
 if(window.Tesseract)return Promise.resolve();
 if(!scriptPromise)scriptPromise=new Promise((resolve,reject)=>{
   const s=document.createElement('script');s.src=OCR_URL;s.async=true;
   const timeout=setTimeout(()=>{s.remove();reject(Error('認識エンジンの取得に時間がかかっています'))},25000);
   s.onload=()=>{clearTimeout(timeout);resolve()};s.onerror=()=>{clearTimeout(timeout);s.remove();reject(Error('認識エンジンを読み込めません'))};document.head.append(s)
 }).catch(e=>{scriptPromise=null;throw e});
 return scriptPromise;
}
function initWorker(){
 if(worker)return Promise.resolve(worker);
 if(!workerPromise)workerPromise=(async()=>{
   await fetchScript();
   const w=await Tesseract.createWorker(['eng','jpn'],1,{
      workerPath:WORKER_URL,corePath:CORE_URL,
      logger:m=>{if(active&&!worker&&m.status&&$('scanOk').hidden&&!manualCandidate){const n=Math.round((m.progress||0)*100);status('文字認識を準備中… '+n+'%')}},
      errorHandler:e=>console.warn('OCR error',e)
   });
   try{await w.setParameters({tessedit_pageseg_mode:'11',preserve_interword_spaces:'1'});}catch(e){await w.terminate();throw e}
   worker=w;return w;
 })().catch(e=>{workerPromise=null;throw e});
 return workerPromise;
}
function initNumeric(){
 if(numericWorker)return Promise.resolve(numericWorker);
 if(!numericPromise)numericPromise=(async()=>{
   await fetchScript();
   const w=await Tesseract.createWorker('eng',1,{workerPath:WORKER_URL,corePath:CORE_URL,errorHandler:e=>console.warn('numeric OCR error',e)});
   try{await w.setParameters({tessedit_char_whitelist:'0123456789.,%',tessedit_pageseg_mode:'8'});}catch(e){await w.terminate();throw e}
   numericWorker=w;if(!active)idleNumeric();return w;
 })().catch(()=>{numericPromise=null;return null});
 return numericPromise;
}
function idleNumeric(){
 clearTimeout(numericTimer);
 numericTimer=setTimeout(async()=>{if(active||busy)return;const w=numericWorker;numericWorker=null;numericPromise=null;try{await w?.terminate()}catch{}},3000);
}
function numericCandidate(text){
 const raw=String(text||'').normalize('NFKC').replace(/\s+/g,'').trim();
 if(!/^(?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,3})?%?$/.test(raw))return null;
 return ScanCalc.analyze(raw);
}
function presentNumeric(full,trim){
 const a=numericCandidate(full?.text),b=trim?numericCandidate(trim.text):null,sa=ScanCalc.signature(a),sb=ScanCalc.signature(b);
 if(sa&&sa===sb&&a.kind==='number'&&b.kind==='number'&&Number(trim.confidence)>=45){
   if(sa!==locked){status('数字専用OCR：候補を確認してください','good');submitCandidate(a,sa)}
   return true;
 }
 // Restricted OCR can mistake a unit for a digit or ignore a character. Never auto-confirm the uncorroborated value.
 const best=b&&Number(trim.confidence)>=35?b:a;
 const sig=ScanCalc.signature(best);
 if(sig){if(sig!==locked){status('数字を読み取りました。候補を確認してください。');preview('数字候補 '+resultLabel(best)+' をタップで採用',best)}return true}
 return false;
}
async function readNumeric(views,token,epoch){
 const w=numericWorker||worker;if(!w||!views||views.blocked)return false;
 const current=()=>active&&token===session&&epoch===readEpoch&&!manualCandidate;
 const countOK=x=>!views.glyphCount||x?.kind==='number'&&Number.isInteger(x.n)&&String(x.n).length===views.glyphCount;
 try{
  if(views.price){
    if(offerLocalDigit(views.price,views.glyphCount))return true;
    // The expanded local model is fast on isolated glyphs. Offer only a strong
    // digit candidate, never calculate until the user confirms it.
    let hand=null;try{hand=window.HandRead?.read(views.price)||null}catch{}
    const hx=hand?.complete?ScanCalc.analyze(hand.text):null;
    if(hx?.kind==='number'&&hx.n>=10&&countOK(hx)&&(hand.high||views.glyphCount&&hand.confidence>=.88)){
      preview('手書き数字候補：'+resultLabel(hx),hx);if(manualCandidate)return true;
    }
    await w.setParameters({tessedit_pageseg_mode:numericFailures%2===1?'8':'13',tessedit_char_whitelist:'0123456789.,%'});
    const focused=(await w.recognize(views.price)).data;if(!current())return false;
    const x=numericCandidate(focused.text),nc=Number(focused.confidence);
    if(hx?.kind==='number'&&hx.n>=10&&countOK(hx)&&hand.confidence>=.70&&(!x||!countOK(x)||nc<45)){
      preview('手書き数字候補：'+resultLabel(hx),hx);if(manualCandidate)return true;
    }
    if(x?.kind==='number'&&x.n>=10&&countOK(x)&&nc>=35){
      preview('数字部分の読取候補：'+resultLabel(x),x);return !!manualCandidate;
    }
    if(views.glyphCount){status('数字の桁数を再確認しています。少しだけ枠を合わせてください');return false}
    if(views.price)return false;
  }
  await w.setParameters({tessedit_pageseg_mode:'7',tessedit_char_whitelist:'0123456789.,%'});
  const full=(await w.recognize(views.full)).data;if(!current())return false;
  // If the single-line full view is clear, avoid an unnecessary second OCR pass.
  const fast=numericCandidate(full.text);
  if(fast?.kind==='number'&&fast.n>=10&&Number(full.confidence)>=75&&!views.trim){
    preview('数字専用OCR：'+resultLabel(fast),fast);return !!manualCandidate;
  }
  // Compare the two views before presenting a stable candidate.
  let trim=null;
  if(views.trim){
    await w.setParameters({tessedit_pageseg_mode:'7',tessedit_char_whitelist:'0123456789.,%'});
    trim=(await w.recognize(views.trim)).data;
  }
  if(!active||token!==session||epoch!==readEpoch)return false;
  return presentNumeric(full,trim);
 }catch(e){if(w===numericWorker){numericWorker=null;numericPromise=null;try{await w.terminate()}catch{}}return false}
}
function clearCandidate(){
 manualCandidate=null;candidateRetries=0;$('ocrPreview').disabled=true;$('candidateRow').hidden=true;
}
function resetDetection(){++readEpoch;stable='';hits=0;empty=0;focusReads=[];clearCandidate();}
const FOCUS_W=.14,FOCUS_H=.20;
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
function focusBounds(x,y){
 x=Math.max(FOCUS_W/2,Math.min(1-FOCUS_W/2,x));y=Math.max(FOCUS_H/2,Math.min(1-FOCUS_H/2,y));
 return {left:x-FOCUS_W/2,top:y-FOCUS_H/2,width:FOCUS_W,height:FOCUS_H};
}
function selectionBounds(x1,y1,x2,y2,minW=.035,minH=.045){
 const w=clamp(Math.abs(x2-x1),minW,1),h=clamp(Math.abs(y2-y1),minH,1);
 return {left:clamp((x1+x2-w)/2,0,1-w),top:clamp((y1+y2-h)/2,0,1-h),width:w,height:h};
}
function applyFocus(point){
 focusPoint=point;if(point)pass=1;const f=$('focus'),style=f.style;
 scanner.classList.toggle('focused',!!point);
 $('wideScan').hidden=false;$('wideScan').textContent=point?'全体':'数字枠';$('focusGuide').textContent=point?'価格だけ枠内へ':'数字をタップ・囲む';
 if(style){
   if(point){style.left=(point.left*100)+'%';style.top=(point.top*100)+'%';style.width=(point.width*100)+'%';style.height=(point.height*100)+'%';style.right='auto';style.bottom='auto'}
   else{for(const k of ['left','top','width','height','right','bottom'])style[k]=''}
 }
 resetDetection();clearScanBadge();
 if(active)status(point?'小さい枠に価格の数字だけを合わせてください':'全体スキャン：価格や割引シールにかざしてください');
}

function stopCamera(message='スキャン停止中。タップで再開できます。'){
 idleNumeric();
 active=false;selectionDrag=null;++session;clearTimeout(timer);if(stream){stream.getTracks().forEach(t=>t.stop());stream=null}video.srcObject=null;applyFocus(null);scanner.classList.remove('active','success');$('scanOk').hidden=true;$('cover').hidden=false;$('live').hidden=true;resetDetection();status(message);
}
async function startCamera(){
 if(active)return;
 const rev=photoRevision;await photoTask;if(photoCanvas||photoURL||rev!==photoRevision||active)return;
 if(!navigator.mediaDevices?.getUserMedia){status('HTTPSの公開URLで開いてください。手動入力も利用できます。','warn');return}
 active=true;clearTimeout(numericTimer);numericFailures=0;clearScanBadge();$('ocrRaw').textContent='読取文字：―';const token=++session;status('カメラの使用を許可してください');
 $('cover').hidden=true;scanner.classList.add('active');$('live').hidden=false;
 // Start OCR downloads and camera permission concurrently; retain the worker for later scans.
 const preparing=initWorker();preparing.catch(()=>{});
 try{
   const s=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080}}});
   if(!active||token!==session){s.getTracks().forEach(t=>t.stop());return}stream=s;video.srcObject=s;await video.play();
   if(!active||token!==session)return;
   status('文字認識を準備中… 初回は通信が必要です');
   schedule(token,100);
   try{await preparing}catch(e){if(active&&token===session){if(window.HandRead){status('通常OCRを準備できません。数字の簡易認識で続行します。','warn');return}throw e}}
   if(!active||token!==session)return;
   if($('scanOk').hidden&&!manualCandidate)status(focusPoint?'小さい枠に価格の数字だけを合わせてください':'枠内に数字または割引シールを入れてください');
 }catch(e){
   if(token!==session)return;stopCamera(e.name==='NotAllowedError'?'カメラの許可がありません。ブラウザ設定を確認してください。':'認識を開始できません。通信・カメラを確認し再試行してください。');
   $('status').classList.add('warn');
 }
}
function getFrame(){
 const vw=video.videoWidth,vh=video.videoHeight,r=scanner.getBoundingClientRect();
 if(!vw||!vh||!r.width||!r.height)return false;
 // Match the visible object-fit:cover preview and its aqua scan frame.
 const scale=Math.max(r.width/vw,r.height/vh),visibleW=r.width/scale,visibleH=r.height/scale;
 const f=focusPoint||{left:.08,top:.13,width:.84,height:.74};
 const sx=(vw-visibleW)/2+visibleW*f.left,sy=(vh-visibleH)/2+visibleH*f.top,sw=visibleW*f.width,sh=visibleH*f.height;
 const quick=pass%3===0&&!!worker&&numericFailures===0;
 const factor=focusPoint?Math.min(8,Math.max(1,650/sw),900/sh):Math.min(1.8,(quick?760:1000)/sw,(quick?560:740)/sh);canvas.width=Math.max(1,Math.round(sw*factor));canvas.height=Math.max(1,Math.round(sh*factor));
 ctx.drawImage(video,sx,sy,sw,sh,0,0,canvas.width,canvas.height);return true;
}
// Local luminance preprocessing: normalize shadows before OCR. No image is saved.
function enhanceFrame(mode){
 if(mode===0)return;
 const w=canvas.width,h=canvas.height,img=ctx.getImageData(0,0,w,h),p=img.data;
 const gray=new Uint8Array(w*h),sat=new Uint32Array((w+1)*(h+1)),stride=w+1;
 for(let y=0;y<h;y++){let sum=0;for(let x=0;x<w;x++){let i=y*w+x,j=i*4;let v=(p[j]*77+p[j+1]*150+p[j+2]*29)>>8;gray[i]=v;sum+=v;sat[(y+1)*stride+x+1]=sat[y*stride+x+1]+sum}}
 const radius=Math.max(12,Math.round(Math.min(w,h)/11));
 for(let y=0;y<h;y++){const top=Math.max(0,y-radius),bottom=Math.min(h,y+radius+1);for(let x=0;x<w;x++){
  const left=Math.max(0,x-radius),right=Math.min(w,x+radius+1),i=y*w+x,j=i*4;
  const mean=(sat[bottom*stride+right]-sat[top*stride+right]-sat[bottom*stride+left]+sat[top*stride+left])/((bottom-top)*(right-left));
  const v=mode===2?(gray[i]<mean-13?0:255):Math.min(255,Math.max(0,210+(gray[i]-mean)*1.65));
  p[j]=p[j+1]=p[j+2]=v;p[j+3]=255;
 }}
 ctx.putImageData(img,0,0);
}
function focusImage(source,mode){
 const w=source.width,h=source.height,ctx=source.getContext('2d'),img=ctx.getImageData(0,0,w,h),d=img.data,gray=new Uint8Array(w*h),hist=new Uint32Array(256);
 for(let i=0;i<gray.length;i++){const k=i*4,v=(d[k]*77+d[k+1]*150+d[k+2]*29)>>8;gray[i]=v;hist[v]++}
 const pct=p=>{let n=0;for(let k=0;k<256;k++){n+=hist[k];if(n>=w*h*p)return k}return 255};
 const lo=pct(.008),hi=pct(.992),range=Math.max(30,hi-lo);
 const cut=mode===1?115:140;
 for(let i=0;i<gray.length;i++){const k=i*4,v=Math.max(0,Math.min(255,Math.round((gray[i]-lo)*255/range))),out=mode===0?v:(v<cut?0:255);d[k]=d[k+1]=d[k+2]=out;d[k+3]=255}
 ctx.putImageData(img,0,0);
 const pad=Math.max(10,Math.round(h*.10)),out=document.createElement('canvas');out.width=w+2*pad;out.height=h+2*pad;const ox=out.getContext('2d');ox.fillStyle='white';ox.fillRect(0,0,out.width,out.height);ox.drawImage(source,pad,pad);return out;
}
// Local digit AI is used first only inside a deliberately selected number region,
 // not on general packaging or stickers. All candidates still require user confirmation.
function localDigit(source,glyphCount=0){
 let r;try{r=window.DigitRead?.read(source)}catch{return null}
 if(!r?.high||r.conflict||r.count<2||r.confidence<.90)return null;
 const x=numericCandidate(r.text);
 if(x?.kind!=='number'||(x.n<10&&r.confidence<.98)||glyphCount&&String(x.n).replace(/\D/g,'').length!==glyphCount)return null;
 return {x,confidence:r.confidence};
}
function offerLocalDigit(source,glyphCount=0){
 const r=localDigit(source,glyphCount);if(!r)return false;
 preview('数字AI候補：'+resultLabel(r.x)+'（確認してください）',r.x);
 return !!manualCandidate;
}
function onFocusedOCR(data){
 const text=String(data.text||'').trim(),x=numericCandidate(text),c=Number(data.confidence||0),sig=ScanCalc.signature(x);
 if(manualCandidate)return;
 $('ocrRaw').textContent='価格拡大：'+(text||'―')+(text?' ('+Math.round(c)+'%)':'');
 if(!sig||x.kind!=='number'||c<25){focusReads.push('');if(focusReads.length>3)focusReads.shift();status('数字だけを小さい枠へ。反射を避けてください');return}
 focusReads.push(sig);if(focusReads.length>3)focusReads.shift();const hits=focusReads.filter(v=>v===sig).length;
 if(c>=75&&x.n>=10||hits>=2&&c>=30&&(x.n>=10||c>=75)){
   preview('拡大読取候補：'+resultLabel(x),x);
 }else status('価格を再確認しています…');
}
function schedule(token,delay=180){clearTimeout(timer);timer=setTimeout(()=>scan(token),delay)}
// A recognized discount must apply to the existing total, never to a stray digit in its image.
function contextual(x){
 if(!x)return x;
 const s=engine.state;
 if(x.kind==='combined'&&s.hasValue&&!s.pending)return {kind:'discount',discount:x.discount};
 return x;
}
function canOffer(x){
 const s=engine.state;
 if(!x||!ScanCalc.signature(x))return false;
 if(x.kind==='discount')return s.hasValue&&!s.pending&&!s.discounts.includes(x.discount.type+':'+x.discount.n);
 return !s.hasValue||!!s.pending;
}
function preview(text,candidate=null){
 $('ocrRaw').textContent=text;
 if(!candidate)return;
 const x=contextual(candidate),sig=ScanCalc.signature(x);if(!canOffer(x)||sig===locked)return;
 if(manualCandidate)return;
 manualCandidate=JSON.parse(JSON.stringify(x));candidateRetries=(x.kind==='number'||x.kind==='combined')?2:0;$('ocrPreview').textContent=resultLabel(x)+' をタップで確定';
 $('ocrPreview').disabled=false;$('candidateRow').hidden=false;
 status('候補を確認してタップしてください','good');
}
function submitCandidate(x,sig,{manual=false}={}){
 const candidate=contextual(x);sig=ScanCalc.signature(candidate);
 if(!sig)return false;
 const s=engine.state;
 if(!manual){preview('読取候補：'+resultLabel(candidate),candidate);return false}
 if((candidate.kind==='number'||candidate.kind==='combined')&&s.pending&&blockedPrice===candidate.n){
   status('同じ価格です。いったんカメラを離してください','warn');clearCandidate();return false;
 }
 if(!canOffer(candidate)){status('次の演算キー、またはクリアを選んでください','warn');clearCandidate();return false}
 const isBundle=candidate.kind==='combined';
 const r=isBundle?engine.autoCombined(candidate):engine.accept(candidate);
 if(r.ok){
   ++readEpoch;locked=sig;clearCandidate();
   if(candidate.kind==='number'||candidate.kind==='combined'){lastPrice=candidate.n;blockedPrice=null}
   feedback(r,candidate);$('ocrRaw').textContent='読取確定：'+resultLabel(candidate);
   status(isBundle?'価格と割引を確定しました。続けて演算できます':'計算式に確定。続けてスキャン、または＝で計算','good');
 }else{feedback(r,candidate);$('ocrRaw').textContent='未確定：'+resultLabel(candidate);clearCandidate()}
 return r.ok;
}
$('ocrPreview').onclick=()=>{
 const x=manualCandidate;if(!x)return;const sig=ScanCalc.signature(x);if(!sig)return;
 ++readEpoch;submitCandidate(x,sig,{manual:true});
};
$('rejectCandidate').onclick=()=>{
 const x=manualCandidate;resetDetection();if(x)locked=ScanCalc.signature(x);
 status(photoCanvas?'候補を取り消しました。写真の数字をタップするかPHOTOで撮り直してください':'候補を取り消しました。枠を合わせ直してください');
};
function tryAutoCombined(x,confidence){
 if(x?.kind!=='combined'||x.manualOnly)return false;
 const s=engine.state,sig=ScanCalc.signature(x);
 if(s.hasValue&&!s.pending||sig===locked||locked==='n:'+x.n||s.pending&&blockedPrice===x.n)return false;
 if(manualCandidate&&(manualCandidate.n!==x.n||manualCandidate.kind==='combined'&&ScanCalc.signature(manualCandidate)!==sig))return false;
 if(confidence<30)return false;
 if(stable===sig)hits++;else{stable=sig;hits=1}
 // Clear price evidence can resolve on the first frame; weaker evidence needs matching frames.
 const fast=x.priceExplicit&&x.n>=10&&confidence>=70;
 if(!fast&&(hits<2||confidence<45))return false;
 const r=engine.autoCombined(x);
 if(!r.ok){status(r.message,'warn');return false}
 ++readEpoch;locked=sig;lastPrice=x.n;blockedPrice=null;empty=0;clearCandidate();
 feedback(r,x);$('ocrRaw').textContent='同時確定：'+resultLabel(x);
 return true;
}
function analyzeOCR(data){
 const strict=ScanCalc.analyze(data.text),info=window.NumberView?.inspect?.(data);
 // A clear textual price, or tax/discount ambiguity, keeps its existing meaning.
 if(strict?.kind==='number'||strict?.kind==='combined')return strict;
 if(strict?.kind==='ambiguous'&&!/複数の価格|金額が複数/.test(strict.reason||''))return strict;
 const p=info?.candidate;
 if(p){
   if(p.n<10)return {kind:'ambiguous',reason:'数字をタップして価格部分だけを絞ってください'};
   // Recombine only a discount read on this same OCR frame, never a leftover sticker.
   let d=strict?.kind==='discount'?strict.discount:null;
   if(!d&&strict?.kind==='ambiguous'){
      const synthetic=ScanCalc.analyze(String(data.text||'').replace(/(?:税込|価格|売価)?\s*[￥¥]?\d[\d,.]*\s*円(?!引|OFF|値引)/g,' '));
      if(synthetic?.kind==='discount')d=synthetic.discount;
   }
   if(d)return {kind:'combined',n:p.n,discount:d,priceExplicit:!!p.explicit,manualOnly:strict?.kind==='ambiguous'};
   return {kind:'number',n:p.n,geometry:true,wordConfidence:p.confidence};
 }
 if(info?.ambiguous)return {kind:'ambiguous',reason:'同じくらいの大きさの数字が複数あります'};
 if(info?.blocked&&!strict)return {kind:'ambiguous',reason:'価格の数字を枠内に入れてください'};
 return strict;
}
function onOCR(data,handSuggestion=null,deferUnlock=false){
 const strict=analyzeOCR(data),parsed=strict||ScanCalc.recoverPrice(data.text),confidence=Number(data.confidence||0);
 if(tryAutoCombined(parsed,confidence))return;
 // Keep a manual candidate fixed while briefly checking for a same-price combined label.
 if(manualCandidate)return;
 const raw=String(data.text||'').trim().replace(/\s+/g,' ').slice(0,65),x=contextual(parsed),sig=ScanCalc.signature(x);
 const display='読取文字：'+(raw||'―')+(raw?' ('+Math.round(confidence)+'%)':'');
 preview(display);
 const state=engine.state;
 if(x?.kind==='number'&&state.hasValue&&!state.pending){
   status(resultLabel(x)+' を認識。追加は＋、新しい計算は計算欄からクリア');return;
 }
 if(x?.kind==='number'&&state.pending&&blockedPrice===x.n){
   status('同じ価格です。一度カメラを離して再スキャンしてください');return;
 }
 // Standalone OCR always remains user-confirmed. Combined labels are handled above.
 const handParsed=handSuggestion?.complete?contextual(ScanCalc.analyze(handSuggestion.text)):null,handSig=ScanCalc.signature(handParsed);
 const agreed=!!(sig&&handSig===sig&&handSuggestion.confidence>=.80);
 const conflict=!!(sig&&handSig&&handSig!==sig&&handSuggestion.high);
 const threshold=agreed?20:25;
 if(x?.geometry&&Math.max(confidence,x.wordConfidence||0)>=25){preview('大きな数字の候補：'+resultLabel(x),x);return}
 if(x?.recovered&&confidence>=12){preview('数字候補：'+resultLabel(x),x);return}
 if(!sig||confidence<threshold){
   stable='';hits=0;
   if(++empty>=2&&!deferUnlock){locked='';blockedPrice=null}
   if(x?.kind==='ambiguous'&&confidence>=25)status(x.reason,'warn');
   else if(empty>=2&&$('scanOk').hidden)status('読み取り中…枠に文字を大きく入れてください');
   const fallback=handSuggestion&&handSuggestion.confidence>=.48?ScanCalc.analyze(handSuggestion.text):null;
   if(sig&&confidence>=12&&sig!==locked&&!(x.kind==='number'&&x.n<10&&!engine.state.hasValue))preview('候補 '+resultLabel(x)+' をタップで採用',x);
   else if(ScanCalc.signature(fallback)&&ScanCalc.signature(fallback)!==locked)preview('手書き候補 '+resultLabel(fallback)+' をタップで採用',fallback);
   return;
 }
 empty=0;
 if(x.kind!=='combined'){if(sig===stable)hits++;else{stable=sig;hits=1}}
 if(sig===locked)return;
 if(conflict){
   const preferred=x.kind==='number'&&handParsed?.kind==='number'&&handParsed.n>=10&&confidence<45?handParsed:x;
   status('読み取り候補が異なります。表示を確認してください。','warn');preview('候補 '+resultLabel(preferred)+' をタップで採用',preferred);return
 }
 const bareSmall=x.kind==='number'&&x.n<10&&!engine.state.hasValue;
 const required=(agreed||confidence>=55)?1:2;
 if(bareSmall&&!agreed){if(confidence>=85)preview('1桁の価格を確認',x);status('価格を確認してください');return}
 if(hits<required){status('認識候補：'+resultLabel(x));preview('候補 '+resultLabel(x)+' をタップで採用',x);return}
 submitCandidate(x,sig);
}
async function scan(token){
 if(!active||token!==session||document.hidden)return;
 if(manualCandidate&&(focusPoint||candidateRetries<=0)){schedule(token,180);return}
 if(selectionDrag?.moved||busy||!getFrame()){schedule(token,140);return}
 busy=true;
 try{
    let handwritten=null;
    if(!worker&&!focusPoint){try{handwritten=window.HandRead?.read(canvas)||null}catch{}}
    if(!worker&&handwritten?.complete&&handwritten.high){
      const suggestion=ScanCalc.analyze(handwritten.text),sig=ScanCalc.signature(suggestion);
      if(sig&&sig!==locked)preview('手書き候補 '+resultLabel(suggestion)+' をタップで採用',suggestion);
    }
    if(focusPoint&&!manualCandidate&&offerLocalDigit(canvas)){pass++;return}
    if(!worker)return;
    const epoch=readEpoch,mode=pass%3;
    if(focusPoint){
      if(manualCandidate)return;
      const w=numericWorker||worker,view=focusImage(canvas,mode);pass++;
      await w.setParameters({tessedit_pageseg_mode:'8',tessedit_char_whitelist:'0123456789.,'});
      const {data}=await w.recognize(view);
      if(active&&token===session&&epoch===readEpoch)onFocusedOCR(data);
      return;
    }
    if(manualCandidate)candidateRetries--;
    let rawCanvas=canvas;
    if(mode!==0&&!manualCandidate){rawCanvas=document.createElement('canvas');rawCanvas.width=canvas.width;rawCanvas.height=canvas.height;rawCanvas.getContext('2d').drawImage(canvas,0,0)}
    enhanceFrame(mode);
    await worker.setParameters({tessedit_pageseg_mode:mode===1?'7':mode===2?(engine.state.hasValue&&!engine.state.pending?'8':'6'):'11',preserve_interword_spaces:'1',tessedit_char_whitelist:''});
    const {data}=await worker.recognize(canvas,{}, {text:true,blocks:true});
    if(active&&token===session&&epoch===readEpoch){
      const parsed=analyzeOCR(data),sig=ScanCalc.signature(parsed),conf=Number(data.confidence||0);
      pass++;
      // Use the general recognizer first. If a price cannot be extracted, retry the
      // same frame with a numeric-only pass without waiting for another OCR engine.
      let failed=!sig||conf<25;
      const state=engine.state,needsPrice=!state.hasValue||!!state.pending;
      const discountLike=/(?:[%％]|割|半|額|OFF|オフ|引き?|税抜|税別|本体価格)/i.test(String(data.text||'').normalize('NFKC'));
      let views=null;
      if(needsPrice&&!discountLike&&parsed?.kind!=='ambiguous'&&!manualCandidate&&(!sig||conf<75)){
        try{views=window.NumberView?.makeViews(rawCanvas,data)}catch{}
        // When text OCR is uncertain, use the same isolated digits as a corroborating vote.
        if(views?.price&&sig){try{handwritten=window.HandRead?.read(views.price)||null}catch{}}
      }
      const handwrittenPrice=handwritten?.complete?ScanCalc.analyze(handwritten.text):null;
      if(views?.glyphCount&&parsed?.kind==='number'&&handwrittenPrice?.kind==='number'&&handwrittenPrice.n>=10&&String(handwrittenPrice.n).length===views.glyphCount&&handwritten.confidence>=.88&&conf<75&&handwrittenPrice.n!==parsed.n){
        preview('桁ごとの手書き数字候補：'+resultLabel(handwrittenPrice),handwrittenPrice);
        if(manualCandidate)return;
      }
      const digitMismatch=!!(views?.glyphCount&&parsed?.kind==='number'&&Number.isInteger(parsed.n)&&String(parsed.n).length!==views.glyphCount);
      if(digitMismatch){failed=true;status('数字の桁数を再確認しています')}
      else onOCR(data,handwritten,failed);
      if(epoch!==readEpoch||manualCandidate)return;
      if(failed&&needsPrice&&parsed?.kind!=='ambiguous'&&!discountLike){
        numericFailures++;
        if(!views){try{views=window.NumberView?.makeViews(rawCanvas,data)}catch{}}
        if(views?.blocked){status('バーコードなどを除き、価格を枠に入れてください');return}
        if(views&&await readNumeric(views,token,epoch)){numericEmpty=0;return}
        if(!active||token!==session||epoch!==readEpoch)return;
        if(numericFailures>=2&&!numericWorker&&!numericPromise)initNumeric();
        try{handwritten=window.HandRead?.read(views?.price||rawCanvas)||null}catch{}
        if(handwritten?.confidence>=.48){const candidate=ScanCalc.analyze(handwritten.text);if(candidate?.kind==='number'&&candidate.n>=10&&(!views?.glyphCount||String(candidate.n).length===views.glyphCount))preview('手書き候補：'+resultLabel(candidate),candidate)}
        if(++numericEmpty>=2){locked='';blockedPrice=null}
      }else if(!failed){numericFailures=0;numericEmpty=0}

    }
 }catch(e){
    if(active&&token===session){stopCamera('読み取りエラー。タップして再試行してください。');try{await worker?.terminate()}catch{}worker=null;workerPromise=null}
 }finally{
   busy=false;if(active&&token===session)schedule(token,80);
 }
}
// Still photos are decoded into memory only; the native camera supplies its full-resolution image.
function closePhoto(){
 ++photoRevision;photoCanvas=null;photoRegion=null;
 if(photoURL){URL.revokeObjectURL(photoURL);photoURL=null}
 $('photoImage').removeAttribute?.('src');$('photoImage').hidden=true;$('photoBar').hidden=true;
 scanner.classList.remove('photo-mode');$('photoOpen').classList.remove('selected');
 applyFocus(null);$('cover').hidden=false;
}
function photoLayout(){
 const r=scanner.getBoundingClientRect(),scale=Math.min(r.width/photoCanvas.width,r.height/photoCanvas.height);
 const w=photoCanvas.width*scale,h=photoCanvas.height*scale;
 return {rect:r,w,h,left:(r.width-w)/2,top:(r.height-h)/2};
}
function setPhotoRegion(region){
 photoRegion=region;scanner.classList.toggle('focused',!!region);
 $('photoWide').hidden=!region;
 const f=$('focus').style;
 if(region&&f){const l=photoLayout();f.left=(l.left+region.left*l.w)+'px';f.top=(l.top+region.top*l.h)+'px';f.width=(region.width*l.w)+'px';f.height=(region.height*l.h)+'px';f.right='auto';f.bottom='auto'}
 else if(f)for(const k of ['left','top','width','height','right','bottom'])f[k]='';
}
function photoCopy(source,region,maxSize=1800){
 const b=region||{left:0,top:0,width:1,height:1},w=source.width*b.width,h=source.height*b.height;
 const scale=Math.min(maxSize/Math.max(w,h),region?5:1),c=document.createElement('canvas');
 c.width=Math.max(1,Math.round(w*scale));c.height=Math.max(1,Math.round(h*scale));
 c.getContext('2d').drawImage(source,source.width*b.left,source.height*b.top,w,h,0,0,c.width,c.height);return c;
}
function photoVote(data,region){
 const info=window.NumberView?.inspect?.(data),raw=String(data.text||'').normalize('NFKC');
 const x=region?numericCandidate(raw):analyzeOCR(data),sig=ScanCalc.signature(x);
 if(!sig)return null;
 const n=x.n,confidence=Math.max(Number(data.confidence)||0,info?.candidate?.n===n?Number(info.candidate.confidence)||0:0);
 const tax=!!(x.kind!=='discount'&&(info?.candidate?.tax&&info.candidate.n===n||new RegExp('税込(?:み|価格)?[\\s:：￥¥(]*'+String(n).replace('.','\\.')+'(?![0-9])').test(raw)));
 const explicit=tax||!!(info?.candidate?.explicit&&info.candidate.n===n)||x.kind==='discount'||!!x.priceExplicit||new RegExp(String(n).replace('.','\\.')+'\\s*円').test(raw);
 if(confidence<25||(!region&&x.kind==='number'&&n<10&&!explicit))return null;
 return {x,sig,confidence,tax,explicit};
}
function photoBest(votes){
 const groups=new Map();
 for(const v of votes){const g=groups.get(v.sig);if(g){g.count++;if(v.tax&&!g.tax||v.explicit&&!g.explicit||v.confidence>g.confidence){g.x=v.x}g.tax||=v.tax;g.explicit||=v.explicit;g.confidence=Math.max(g.confidence,v.confidence)}else groups.set(v.sig,{...v,count:1})}
 const ranked=[...groups.values()].map(v=>({...v,score:(v.tax?150:0)+(v.explicit?55:0)+v.confidence+Math.min(2,v.count-1)*32})).sort((a,b)=>b.score-a.score);
 const a=ranked[0],b=ranked[1];
 if(!a||a.confidence<40&&a.count<2||b&&a.score-b.score<22)return null;
 return a;
}
async function analyzePhoto(source,region,rev,epoch){
 const current=()=>photoCanvas===source&&photoRevision===rev&&readEpoch===epoch;
 try{
   while(busy&&current())await new Promise(r=>setTimeout(r,60));
   if(!current())return;
   if(region&&offerLocalDigit(photoCopy(source,region,1050)))return;
   const w=await initWorker();if(!current())return;
   const votes=[];
   for(let p=0;p<3;p++){
     if(!current())return;
     let image=photoCopy(source,region,region?1050:2000);
     if(p)image=focusImage(image,p===1?0:2);
     await w.setParameters({tessedit_pageseg_mode:region?'8':p===1?'6':'11',tessedit_char_whitelist:region?'0123456789.,':'',preserve_interword_spaces:'1'});
     const {data}=await w.recognize(image,{}, {text:true,blocks:true});
     if(!current())return;
     const v=photoVote(data,region);if(v)votes.push(v);
     $('ocrRaw').textContent='静止画解析 '+(p+1)+'/3：'+String(data.text||'').trim().replace(/\s+/g,' ').slice(0,50);
     const best=photoBest(votes);
     if(best&&best.count>=2&&best.confidence>=75)break;
   }
   if(!current())return;
   const best=photoBest(votes);
   if(!best){status('価格を特定できません。写真の数字をタップして絞るか、撮り直してください','warn');return}
   const x=contextual(best.x);
   if(!canOffer(x)){status('追加は演算キーを押してPHOTOで次の撮影へ','warn');return}
   if(best.count>=2&&best.confidence>=70&&x.kind==='combined'&&!x.manualOnly&&best.explicit){
     stable=ScanCalc.signature(x);hits=1;if(tryAutoCombined(x,best.confidence))return;
   }
   preview('静止画の読取候補：'+resultLabel(x),x);
   if(!manualCandidate)status('確定済みです。次の操作へ進んでください');
 }catch(e){if(current())status('写真の解析に失敗しました。通信を確認して撮り直してください','warn')}
}
function requestPhotoAnalysis(){
 const source=photoCanvas,region=photoRegion,rev=++photoRevision;
 resetDetection();clearScanBadge();const epoch=readEpoch;
 status('静止画の文字を解析中…');$('ocrRaw').textContent='読取文字：―';
 photoTask=photoTask.catch(()=>{}).then(()=>analyzePhoto(source,region,rev,epoch));
}
$('photoOpen').onclick=()=>{
 if(manualCandidate){status('先に候補を確定するか、×で取り消してください','warn');return}
 if(photoCanvas||photoURL)closePhoto();
 stopCamera('撮影してください。撮影後に写真を解析します。');
 $('photoFile').click();
};
$('photoFile').onchange=()=>{
 const input=$('photoFile'),file=input.files?.[0];input.value='';if(!file)return;
 closePhoto();const rev=++photoRevision,url=URL.createObjectURL(file);photoURL=url;
 status('写真を読み込んでいます…');const im=new Image();
 im.onload=()=>{
   if(rev!==photoRevision)return;
   try{
     im.width=im.naturalWidth;im.height=im.naturalHeight;photoCanvas=im;
     $('photoImage').src=url;$('photoImage').hidden=false;$('photoBar').hidden=false;$('cover').hidden=true;
     scanner.classList.add('photo-mode');$('photoOpen').classList.add('selected');
     locked='';blockedPrice=null;setPhotoRegion(null);requestPhotoAnalysis();
   }catch{closePhoto();status('写真を読み込めません。撮り直してください','warn')}
 };
 im.onerror=()=>{if(rev===photoRevision){closePhoto();status('写真を開けませんでした','warn')}};
 im.src=url;
};
function photoTap(e){
 if(e?.target?.id==='photoBack'){
   closePhoto();const rev=photoRevision;photoTask.then(()=>{if(rev===photoRevision&&!photoCanvas)startCamera()});return;
 }
 if(e?.target?.id==='photoWide'){setPhotoRegion(null);locked='';blockedPrice=null;requestPhotoAnalysis();return}
 if(e?.target?.id==='photoGuide'||e?.target?.id==='photoBar'||!Number.isFinite(e?.clientX))return;
 const {rect,w,h,left,top}=photoLayout(),x=(e.clientX-rect.left-left)/w,y=(e.clientY-rect.top-top)/h;
 if(x<0||x>1||y<0||y>1)return;
 // The crop includes neighboring digits but avoids most surrounding packaging.
 const rw=.14,rh=Math.min(.30,Math.max(.045,photoCanvas.width*rw/photoCanvas.height/2.1));
 setPhotoRegion({left:Math.max(0,Math.min(1-rw,x-rw/2)),top:Math.max(0,Math.min(1-rh,y-rh/2)),width:rw,height:rh});
 locked='';blockedPrice=null;requestPhotoAnalysis();
}
function selectionCoords(e,photo){
 if(photo){
   const {rect,w,h,left,top}=photoLayout();
   return {x:clamp((e.clientX-rect.left-left)/w,0,1),y:clamp((e.clientY-rect.top-top)/h,0,1)};
 }
 const r=scanner.getBoundingClientRect();
 return {x:clamp((e.clientX-r.left)/r.width,0,1),y:clamp((e.clientY-r.top)/r.height,0,1)};
}
function isScanControl(e){
 return ['stopScan','wideScan','focusGuide','live','photoBack','photoWide','photoGuide','photoBar'].includes(e.target?.id);
}
scanner.addEventListener('pointerdown',e=>{
 if((!active&&!photoCanvas)||isScanControl(e)||e.button!==0||!e.isPrimary)return;
 const photo=!!photoCanvas,r=scanner.getBoundingClientRect();
 if(!r.width||!r.height)return;
 const a=selectionCoords(e,photo);
 selectionDrag={photo,a,x:e.clientX,y:e.clientY,id:e.pointerId,moved:false};
});
scanner.addEventListener('pointermove',e=>{
 const d=selectionDrag;if(!d||d.id!==e.pointerId)return;
 if(!d.moved&&Math.hypot(e.clientX-d.x,e.clientY-d.y)<10)return;
 if(!d.moved){
   d.moved=true;resetDetection();clearScanBadge();++photoRevision;
   try{scanner.setPointerCapture(e.pointerId)}catch{}
 }
 const b=selectionCoords(e,d.photo),region=selectionBounds(d.a.x,d.a.y,b.x,b.y);
 if(d.photo)setPhotoRegion(region);else applyFocus(region);
 status('数字だけを囲んで指を離してください');
});
function finishSelection(e,cancel=false){
 const d=selectionDrag;if(!d||d.id!==e.pointerId)return;
 selectionDrag=null;
 if(!d.moved)return;
 dragClickUntil=Date.now()+450;
 try{scanner.releasePointerCapture(e.pointerId)}catch{}
 if(d.photo&&photoCanvas){
   if(!cancel){const b=selectionCoords(e,true);setPhotoRegion(selectionBounds(d.a.x,d.a.y,b.x,b.y))}
   locked='';blockedPrice=null;requestPhotoAnalysis();
 }else if(active){
   if(!cancel){const b=selectionCoords(e,false);applyFocus(selectionBounds(d.a.x,d.a.y,b.x,b.y))}
   status('小さい枠の数字だけを解析しています');
 }
}
scanner.addEventListener('pointerup',e=>finishSelection(e));
scanner.addEventListener('pointercancel',e=>finishSelection(e,true));
scanner.addEventListener('pointerleave',e=>{if(selectionDrag&&!selectionDrag.moved)selectionDrag=null});
scanner.onclick=e=>{
 if(Date.now()<dragClickUntil&&!isScanControl(e||{}))return;
 if(photoCanvas){photoTap(e);return}
 if(!active){startCamera();return}
 if(!e||e.target?.id==='stopScan'||!Number.isFinite(e.clientX)||!Number.isFinite(e.clientY)){stopCamera();return}
 if(e.target?.id==='wideScan'){applyFocus(focusPoint?null:focusBounds(.5,.5));return}
 if(e.target?.id==='focusGuide'||e.target?.id==='live')return;
 const r=scanner.getBoundingClientRect();
 if(r.width&&r.height)applyFocus(focusBounds((e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height));
};
document.querySelectorAll('[data-key]').forEach(b=>b.onclick=()=>{
 const op=b.dataset.key;
 if(manualCandidate){if(op==='='&&engine.state.hasValue&&!engine.state.pending){resetDetection()}else{status('先に読み取り候補を確定するか、×で取り消してください','warn');return}}
 if(['+','-','×','÷'].includes(op))blockedPrice=lastPrice;
 feedback(engine.key(op));resetDetection();
});
$('display').onclick=()=>{
 if(photoCanvas||photoURL)closePhoto();stopCamera('手動入力モード');$('manual').value='';$('manualFormula').value='';$('advancedStatus').textContent='';render();$('entryStatus').textContent='';$('entry').showModal();
};
$('manualApply').onclick=()=>{
 const raw=$('manual').value.normalize('NFKC').replace(/,/g,'').trim();
 if(!/^\d+(?:\.\d+)?$/.test(raw)){ $('entryStatus').textContent='数字を入力してください';return }
 const n=Number(raw),r=engine.accept({kind:'number',n});
 if(r.ok){lastPrice=n;blockedPrice=null;locked='';$('entry').close();feedback(r)}else $('entryStatus').textContent=r.message+'（新しい計算はクリア）';
};
$('formulaApply').onclick=()=>{
 const r=engine.acceptFormula($('manualFormula').value);
 if(r.ok){lastPrice=null;blockedPrice=null;locked='';$('entry').close();feedback(r)}else $('advancedStatus').textContent=r.message;
};
$('calcMode').onchange=()=>{
 const r=engine.setMode($('calcMode').value);$('advancedStatus').textContent=r.message;
 if(r.ok){try{localStorage.setItem('scan-calc-mode',engine.state.mode)}catch{}}
 render();
};
$('undo').onclick=()=>{const r=engine.undo();render();$('entryStatus').textContent=r.message;lastPrice=null;locked='';blockedPrice=null};
$('clear').onclick=()=>{feedback(engine.clear());lastPrice=null;locked='';blockedPrice=null;resetDetection();$('entry').close()};
$('entry').addEventListener('close',()=>{render()});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&active)stopCamera('カメラを停止しました。タップで再開。')});
window.addEventListener('pagehide',()=>{if(active)stopCamera();if(photoCanvas||photoURL)closePhoto()});
if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});
window.addEventListener('offline',()=>{$('connection').textContent='・オフライン'});
window.addEventListener('online',()=>{$('connection').textContent='';});
render();
