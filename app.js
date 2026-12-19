'use strict';
const $=id=>document.getElementById(id),engine=ScanCalc.create(),video=$('video'),scanner=$('scanner'),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
const OCR_URL='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', WORKER_URL='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js', CORE_URL='https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1';
let stream=null,worker=null,workerPromise=null,scriptPromise=null,active=false,session=0,timer=0,busy=false,stable='',hits=0,empty=0,locked='',lastPrice=null,blockedPrice=null,pass=0;
function status(t,type=''){const e=$('status');e.textContent=t;e.className='status '+type}
function render(){
 const s=engine.state,n=s.total,shown=n===null?'0':n.toLocaleString('ja-JP',{maximumFractionDigits:10,useGrouping:true});
 $('result').textContent=shown;$('result').classList.toggle('small',shown.length>9);$('formula').textContent=s.expr||' ';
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
   const w=await Tesseract.createWorker(['jpn','eng'],1,{
      workerPath:WORKER_URL,corePath:CORE_URL,
      logger:m=>{if(active&&!worker&&m.status){const n=Math.round((m.progress||0)*100);status('文字認識を準備中… '+n+'%')}},
      errorHandler:e=>console.warn('OCR error',e)
   });
   try{await w.setParameters({tessedit_pageseg_mode:'11',preserve_interword_spaces:'1'});}catch(e){await w.terminate();throw e}
   worker=w;return w;
 })().catch(e=>{workerPromise=null;throw e});
 return workerPromise;
}
function resetDetection(){stable='';hits=0;empty=0}
function stopCamera(message='スキャン停止中。タップで再開できます。'){
 active=false;++session;clearTimeout(timer);if(stream){stream.getTracks().forEach(t=>t.stop());stream=null}video.srcObject=null;scanner.classList.remove('active','success');$('scanOk').hidden=true;$('cover').hidden=false;$('live').hidden=true;resetDetection();status(message);
}
async function startCamera(){
 if(active)return;
 if(!navigator.mediaDevices?.getUserMedia){status('HTTPSの公開URLで開いてください。手動入力も利用できます。','warn');return}
 active=true;clearScanBadge();$('ocrPreview').textContent='読取文字：―';const token=++session;status('カメラの使用を許可してください');
 $('cover').hidden=true;scanner.classList.add('active');$('live').hidden=false;
 try{
   const s=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}}});
   if(!active||token!==session){s.getTracks().forEach(t=>t.stop());return}stream=s;video.srcObject=s;await video.play();
   if(!active||token!==session)return;
   status('文字認識を準備中… 初回は通信が必要です');
   await initWorker();if(!active||token!==session)return;
   status('枠内に数字または割引シールを入れてください');
   schedule(token,100);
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
 const factor=Math.min(1.8,1000/sw,740/sh);canvas.width=Math.max(1,Math.round(sw*factor));canvas.height=Math.max(1,Math.round(sh*factor));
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
function schedule(token,delay=300){clearTimeout(timer);timer=setTimeout(()=>scan(token),delay)}
function onOCR(data){
 const raw=String(data.text||'').trim().replace(/\s+/g,' ').slice(0,65),x=ScanCalc.analyze(data.text),confidence=Number(data.confidence||0),sig=ScanCalc.signature(x);
 $('ocrPreview').textContent='読取文字：'+(raw||'―')+(raw?' ('+Math.round(confidence)+'%)':'');
 if(!sig||confidence<42){
   stable='';hits=0;
   if(++empty>=2){locked='';blockedPrice=null}
   if(x?.kind==='ambiguous'&&confidence>=42)status(x.reason,'warn');
   else if(empty>=2&&$('scanOk').hidden)status('読み取り中…枠に文字を大きく入れてください');
   return;
 }
 empty=0;
 if(sig===stable)hits++;else{stable=sig;hits=1}
 if(sig===locked)return;
 if(hits<2){status('認識候補：'+resultLabel(x)+'（確認中）');return;}
 locked=sig;
 const s=engine.state;
 // When the price was already recognized, a combined label with the same price adds only the discount.
 let candidate=x;
 if(x.kind==='combined'&&s.pending&&blockedPrice===x.n){status('次の商品へカメラを移してください','warn');return}
 if(x.kind==='number'&&s.pending&&blockedPrice===x.n){status('同じ価格です。いったんカメラを離してください','warn');return}
 if(x.kind==='combined'&&!s.pending&&s.total!==null&&lastPrice===x.n)candidate={kind:'discount',discount:x.discount};
 if(x.kind==='number'&&s.pending&&blockedPrice!==x.n)blockedPrice=null;
 const r=engine.accept(candidate);
 if(r.ok&&(candidate.kind==='number'||candidate.kind==='combined')){lastPrice=candidate.n;blockedPrice=null}
 feedback(r,candidate);
}
async function scan(token){
 if(!active||token!==session||document.hidden)return;
 if(busy||!worker||!getFrame()){schedule(token,350);return}
 busy=true;
 try{
    const mode=pass%3;enhanceFrame(mode);
    await worker.setParameters({tessedit_pageseg_mode:mode===1?'6':'11',preserve_interword_spaces:'1'});
    const {data}=await worker.recognize(canvas);
    if(active&&token===session){onOCR(data);if(hits!==1||stable===locked)pass++;}
 }catch(e){
    if(active&&token===session){stopCamera('読み取りエラー。タップして再試行してください。');try{await worker?.terminate()}catch{}worker=null;workerPromise=null}
 }finally{
   busy=false;if(active&&token===session)schedule(token,250);
 }
}
scanner.onclick=()=>active?stopCamera():startCamera();
document.querySelectorAll('[data-key]').forEach(b=>b.onclick=()=>{
 const op=b.dataset.key;
 if(['+','-','×','÷'].includes(op))blockedPrice=lastPrice;
 feedback(engine.key(op));resetDetection();
});
$('display').onclick=()=>{
 stopCamera('手動入力モード');$('manual').value='';$('entryStatus').textContent='';$('entry').showModal();
};
$('manualApply').onclick=()=>{
 const raw=$('manual').value.normalize('NFKC').replace(/,/g,'').trim();
 if(!/^\d+(?:\.\d+)?$/.test(raw)){ $('entryStatus').textContent='数字を入力してください';return }
 const n=Number(raw),r=engine.accept({kind:'number',n});
 if(r.ok){lastPrice=n;blockedPrice=null;locked='';$('entry').close();feedback(r)}else $('entryStatus').textContent=r.message+'（新しい計算はクリア）';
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
