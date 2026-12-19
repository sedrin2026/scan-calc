'use strict';
const $=id=>document.getElementById(id),engine=ScanCalc.create(),video=$('video'),scanner=$('scanner'),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
const OCR_URL='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', WORKER_URL='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js', CORE_URL='https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1';
let stream=null,worker=null,workerPromise=null,scriptPromise=null,active=false,session=0,timer=0,busy=false,stable='',hits=0,empty=0,locked='',lastPrice=null,blockedPrice=null,pass=0,manualCandidate=null,readEpoch=0,numericWorker=null,numericPromise=null,numericFailures=0,numericEmpty=0,numericTimer=0,candidateRetries=0;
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
 if(!numericWorker||!views)return false;
 try{
  await numericWorker.setParameters({tessedit_pageseg_mode:'8',tessedit_char_whitelist:'0123456789.,%'});
  const full=(await numericWorker.recognize(views.full)).data;if(!active||token!==session||epoch!==readEpoch)return false;
  // Compare the two views before presenting a stable candidate.
  let trim=null;
  if(views.trim){
    await numericWorker.setParameters({tessedit_pageseg_mode:'7',tessedit_char_whitelist:'0123456789.,%'});
    trim=(await numericWorker.recognize(views.trim)).data;
  }
  if(!active||token!==session||epoch!==readEpoch)return false;
  return presentNumeric(full,trim);
 }catch(e){const w=numericWorker;numericWorker=null;numericPromise=null;try{await w?.terminate()}catch{}return false}
}
function clearCandidate(){
 manualCandidate=null;candidateRetries=0;$('ocrPreview').disabled=true;$('candidateRow').hidden=true;
}
function resetDetection(){++readEpoch;stable='';hits=0;empty=0;clearCandidate();}
function stopCamera(message='スキャン停止中。タップで再開できます。'){
 idleNumeric();
 active=false;++session;clearTimeout(timer);if(stream){stream.getTracks().forEach(t=>t.stop());stream=null}video.srcObject=null;scanner.classList.remove('active','success');$('scanOk').hidden=true;$('cover').hidden=false;$('live').hidden=true;resetDetection();status(message);
}
async function startCamera(){
 if(active)return;
 if(!navigator.mediaDevices?.getUserMedia){status('HTTPSの公開URLで開いてください。手動入力も利用できます。','warn');return}
 active=true;clearTimeout(numericTimer);numericFailures=0;clearScanBadge();$('ocrRaw').textContent='読取文字：―';const token=++session;status('カメラの使用を許可してください');
 $('cover').hidden=true;scanner.classList.add('active');$('live').hidden=false;
 // Start OCR downloads and camera permission concurrently; retain the worker for later scans.
 const preparing=initWorker();preparing.catch(()=>{});
 try{
   const s=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}}});
   if(!active||token!==session){s.getTracks().forEach(t=>t.stop());return}stream=s;video.srcObject=s;await video.play();
   if(!active||token!==session)return;
   status('文字認識を準備中… 初回は通信が必要です');
   schedule(token,100);
   try{await preparing}catch(e){if(active&&token===session){if(window.HandRead){status('通常OCRを準備できません。数字の簡易認識で続行します。','warn');return}throw e}}
   if(!active||token!==session)return;
   if($('scanOk').hidden)status('枠内に数字または割引シールを入れてください');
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
 const sx=(vw-visibleW)/2+visibleW*.08,sy=(vh-visibleH)/2+visibleH*.13,sw=visibleW*.84,sh=visibleH*.74;
 const quick=pass%3===0&&!!worker;
 const factor=Math.min(1.8,(quick?760:1000)/sw,(quick?560:740)/sh);canvas.width=Math.max(1,Math.round(sw*factor));canvas.height=Math.max(1,Math.round(sh*factor));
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
 status('候補を取り消しました。枠を合わせ直してください');
};
function tryAutoCombined(x,confidence){
 if(x?.kind!=='combined')return false;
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
function onOCR(data,handSuggestion=null,deferUnlock=false){
 const parsed=ScanCalc.analyze(data.text),confidence=Number(data.confidence||0);
 if(tryAutoCombined(parsed,confidence))return;
 // Keep a manual candidate fixed while briefly checking for a same-price combined label.
 if(manualCandidate)return;
 const raw=String(data.text||'').trim().replace(/\s+/g,' ').slice(0,65),x=contextual(parsed),sig=ScanCalc.signature(x);
 const display='読取文字：'+(raw||'―')+(raw?' ('+Math.round(confidence)+'%)':'');
 preview(display);
 // Standalone OCR always remains user-confirmed. Combined labels are handled above.
 const handParsed=handSuggestion?.complete?contextual(ScanCalc.analyze(handSuggestion.text)):null,handSig=ScanCalc.signature(handParsed);
 const agreed=!!(sig&&handSig===sig&&handSuggestion.confidence>=.80);
 const conflict=!!(sig&&handSig&&handSig!==sig&&handSuggestion.high);
 const threshold=agreed?20:25;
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
 if(conflict){status('読み取り候補が異なります。表示を確認してください。','warn');preview('候補 '+resultLabel(x)+' をタップで採用',x);return}
 const bareSmall=x.kind==='number'&&x.n<10&&!engine.state.hasValue;
 const required=(agreed||confidence>=55)?1:2;
 if(bareSmall&&!agreed){if(confidence>=55)preview('1桁の価格を確認',x);status('価格を確認してください');return}
 if(hits<required){status('認識候補：'+resultLabel(x));preview('候補 '+resultLabel(x)+' をタップで採用',x);return}
 submitCandidate(x,sig);
}
async function scan(token){
 if(!active||token!==session||document.hidden)return;
 if(manualCandidate&&candidateRetries<=0){schedule(token,180);return}
 if(busy||!getFrame()){schedule(token,140);return}
 busy=true;
 try{
    let handwritten=null;
    if(!worker){try{handwritten=window.HandRead?.read(canvas)||null}catch{}}
    if(!worker&&handwritten?.complete&&handwritten.confidence>=.65){
      const suggestion=ScanCalc.analyze(handwritten.text),sig=ScanCalc.signature(suggestion);
      if(sig&&sig!==locked)preview('手書き候補 '+resultLabel(suggestion)+' をタップで採用',suggestion);
    }
    if(!worker)return;
    const epoch=readEpoch,mode=pass%3;let numericViews=null;
    if(manualCandidate)candidateRetries--;
    if(numericFailures>=1&&numericWorker){try{numericViews=window.NumberView?.makeViews(canvas)}catch{}}
    let rawCanvas=canvas;
    if(mode!==0&&!manualCandidate){rawCanvas=document.createElement('canvas');rawCanvas.width=canvas.width;rawCanvas.height=canvas.height;rawCanvas.getContext('2d').drawImage(canvas,0,0)}
    enhanceFrame(mode);
    await worker.setParameters({tessedit_pageseg_mode:mode===1?'6':'11',preserve_interword_spaces:'1'});
    const {data}=await worker.recognize(canvas);
    if(active&&token===session&&epoch===readEpoch){
      const parsed=ScanCalc.analyze(data.text),sig=ScanCalc.signature(parsed),conf=Number(data.confidence||0);
      // Run expensive handwritten preprocessing only if the full OCR did not give a useful candidate.
      if(!manualCandidate&&(!sig||conf<45)){try{handwritten=window.HandRead?.read(rawCanvas)||null}catch{}}
      pass++;onOCR(data,handwritten,!!numericViews);if(epoch!==readEpoch||manualCandidate)return;
      if(!sig||conf<25){
        numericFailures++;
        if(!numericWorker&&!numericPromise){status('数字専用OCRを準備中…');initNumeric()}
        else if(numericWorker&&numericViews){const seen=await readNumeric(numericViews,token,epoch);if(active&&token===session&&epoch===readEpoch){if(seen)numericEmpty=0;else if(++numericEmpty>=2){locked='';blockedPrice=null}}}
      }else {numericFailures=0;numericEmpty=0;}
    }
 }catch(e){
    if(active&&token===session){stopCamera('読み取りエラー。タップして再試行してください。');try{await worker?.terminate()}catch{}worker=null;workerPromise=null}
 }finally{
   busy=false;if(active&&token===session)schedule(token,80);
 }
}
scanner.onclick=()=>active?stopCamera():startCamera();
document.querySelectorAll('[data-key]').forEach(b=>b.onclick=()=>{
 const op=b.dataset.key;
 if(manualCandidate){if(op==='='&&engine.state.hasValue&&!engine.state.pending){resetDetection()}else{status('先に読み取り候補を確定するか、×で取り消してください','warn');return}}
 if(['+','-','×','÷'].includes(op))blockedPrice=lastPrice;
 feedback(engine.key(op));resetDetection();
});
$('display').onclick=()=>{
 stopCamera('手動入力モード');$('manual').value='';$('manualFormula').value='';$('advancedStatus').textContent='';render();$('entryStatus').textContent='';$('entry').showModal();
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
window.addEventListener('pagehide',()=>{if(active)stopCamera()});
if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});
window.addEventListener('offline',()=>{$('connection').textContent='・オフライン'});
window.addEventListener('online',()=>{$('connection').textContent='';});
render();
