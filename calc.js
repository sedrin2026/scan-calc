/* SCAN CALC: pure recognition parser and immediate-entry calculator. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.ScanCalc=api})(globalThis,function(){
'use strict';
const num='(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]+)?';
const val=s=>Number(s.replace(/,/g,''));
const valid=n=>Number.isFinite(n)&&Math.abs(n)<=1e12;
const round=n=>Number(n.toPrecision(13));
function normal(s){return String(s||'').normalize('NFKC').replace(/[−‐–—]/g,'-').replace(/¥/g,'￥').replace(/(?<=\d)[ \t]+(?=\d)/g,'|').replace(/[ \t]/g,'').replace(/税込み|税込価格/g,'税込').replace(/税抜き/g,'税抜').replace(/(?:パーセント|パーセン卜)/gi,'%').replace(/％/g,'%').replace(/\r/g,'').trim()}
function repairNumerals(s){
 return s.replace(/(^|[^0-9A-Za-z])([0-9IlOoO]+)(?=(?:円|%|割|$))/g,(all,lead,token)=>{
   if(!/[0-9]/.test(token)||!/[IlOoO]/.test(token))return all;
   if(token.length>8)return all;
   return lead+token.replace(/[Il]/g,'1').replace(/[Oo]/g,'0');
 });
}
function analyze(input){
 const s=repairNumerals(normal(input)),flat=s.replace(/(税込|￥)\n+/g,'$1').replace(/\n+(?=円|%|引き?|OFF)/gi,'').replace(/\n+/g,'|');if(!s)return null;
 const discounts=[];
 function d(type,n){if(valid(n)&&n>=0&&(type!=='percent'||n<=100))discounts.push({type,n})}
 for(const m of flat.matchAll(new RegExp('('+num+')%(?:引き?|OFF|割引)','gi')))d('percent',val(m[1]));
 for(const m of flat.matchAll(new RegExp('('+num+')割(?:引き?|OFF)?','gi')))d('percent',val(m[1])*10);
 for(const m of flat.matchAll(new RegExp('('+num+')円(?:引き?|OFF|値引き?)','gi')))d('amount',val(m[1]));
 if(/半額|半値/.test(flat))d('percent',50);
 // A bare percentage on a sticker is a discount when isolated, or when paired with an explicit price.
 if(!discounts.length){
   const bare=[...flat.matchAll(new RegExp('('+num+')%','g'))];
   if(bare.length>1)return {kind:'ambiguous',reason:'複数の割合が見えています'};
   if(bare.length===1){
     const rest=flat.replace(bare[0][0],'').replace(/^\|+|\|+$/g,'');
     const priceLike=new RegExp('^(?:税込[:：()]*)?(?:￥)?'+num+'円?(?:\\(?税込\\)?)?$').test(rest);
     if(!rest||priceLike||/税込|円|￥/.test(rest)){
       const n=val(bare[0][1]);if(n>100)return {kind:'ambiguous',reason:'割引率を確認してください'};d('percent',n);
     }
   }
 }
 const unique=[...new Map(discounts.map(x=>[x.type+':'+x.n,x])).values()];if(unique.length>1)return {kind:'ambiguous',reason:'複数の割引が見えています'};
 if(/(?:税抜|税別|本体価格)/.test(flat)&&!/税込/.test(flat))return {kind:'ambiguous',reason:'税込価格をスキャンしてください'};
 // Remove discount expressions before extracting prices.
 const clean=flat.replace(new RegExp(num+'%(?:引き?|OFF|割引)?','gi'),'').replace(new RegExp(num+'割(?:引き?|OFF)?','gi'),'').replace(new RegExp(num+'円(?:引き?|OFF|値引き?)','gi'),'').replace(/半額|半値/g,'');
 let prices=[];
 for(const m of clean.matchAll(new RegExp('税込[:：()]*(?:￥)?('+num+')(?:円)?','g')))prices.push(val(m[1]));
 if(!prices.length)for(const m of clean.matchAll(new RegExp('('+num+')円?\\(?税込\\)?','g')))prices.push(val(m[1]));
 if(!prices.length&&!/税込/.test(clean)){
   for(const m of clean.matchAll(new RegExp('(?:￥('+num+')|('+num+')円)','g')))prices.push(val(m[1]||m[2]));
   if(!prices.length){const isolated=clean.replace(/^\|+|\|+$/g,'');if(new RegExp('^'+num+'$').test(isolated)&&isolated.replace(/\D/g,'').length<=8)prices.push(val(isolated));}
 }
 prices=[...new Set(prices.filter(n=>valid(n)&&n>=0))];
 if(prices.length>1)return {kind:'ambiguous',reason:'複数の価格が見えています'};
 if(prices.length===1&&unique.length)return {kind:'combined',n:prices[0],discount:unique[0]};
 if(prices.length===1)return {kind:'number',n:prices[0]};
 if(unique.length)return {kind:'discount',discount:unique[0]};
 return null;
}
function create(){
 let s={total:null,pending:null,last:null,expr:'',discounts:[]},history=[];
 const save=()=>{history.push(JSON.parse(JSON.stringify(s)));if(history.length>100)history.shift()};
 const fail=message=>({ok:false,message});
 const ok=message=>({ok:true,message});
 function binary(a,op,b){return op==='+'?a+b:op==='-'?a-b:op==='×'?a*b:a/b}
 function applyNumber(n){
   if(!valid(n)||n<0)return fail('数字を確認してください');
   if(s.total!==null&&!s.pending)return fail('次の演算キーを押してください');
   let expr=String(n),total=n,last=null;
   if(s.pending){let a=s.total,op=s.pending;total=binary(a,op,n);if(!valid(total))return fail('計算できません（0で割れません）');expr=a+' '+op+' '+n;last={a,op,b:n}}
   save();s={total:round(total),pending:null,last,expr,discounts:[]};return ok('数字を認識しました');
 }
 function discount(d){
   if(s.total===null)return fail('先に価格を読み取ってください');
   if(s.pending)return fail('先に次の数字を読み取ってください');
   const key=d.type+':'+d.n;if(s.discounts.includes(key))return fail('この割引は適用済みです');
   if(!valid(d.n)||d.n<0||(d.type==='percent'&&d.n>100))return fail('割引を確認してください');
   const a=s.total,total=d.type==='percent'?a*(1-d.n/100):a-d.n;
   if(!valid(total))return fail('計算できません');
   save();s={total:round(total),pending:null,last:null,expr:a+' − '+d.n+(d.type==='percent'?'%':'円'),discounts:[...s.discounts,key]};return ok('割引を適用しました');
 }
 function accept(x){
   if(!x||x.kind==='ambiguous')return fail(x?.reason||'数字が見つかりません');
   if(x.kind==='number')return applyNumber(x.n);
   if(x.kind==='discount')return discount(x.discount);
   if(x.kind==='combined'){const first=applyNumber(x.n);if(!first.ok)return first;const next=discount(x.discount);if(next.ok&&history.length>=2){history.splice(history.length-1,1)}return next}
   return fail('読み取れません');
 }
 function key(op){
   if(s.total===null)return fail('先に数字を読み取ってください');
   if(['+','-','×','÷'].includes(op)){save();s.pending=op;s.last=null;s.expr=s.total+' '+op;return ok('次の数字をスキャン')}
   if(op==='='){if(s.pending)return fail('次の数字を読み取ってください');save();s.last=null;s.expr=String(s.total);return ok('計算結果')}
   if(op==='%'){
     if(s.pending)return fail('割合の数字を読み取ってください');
     let a=s.total,total=a/100,expr=a+' %';
     if(s.last){const {a:left,op:prev,b}=s.last;const rhs=prev==='+'||prev==='-'?left*b/100:b/100;total=binary(left,prev,rhs);expr=left+' '+prev+' '+b+'%'}
     if(!valid(total))return fail('計算できません');
     save();s={total:round(total),pending:null,last:null,expr,discounts:[]};return ok('パーセント計算');
   }
   return fail('演算を選択してください');
 }
 function undo(){if(!history.length)return fail('戻せる計算がありません');s=history.pop();return ok('1つ前に戻しました')}
 function clear(){save();s={total:null,pending:null,last:null,expr:'',discounts:[]};return ok('クリアしました')}
 return {accept,key,undo,clear,get state(){return JSON.parse(JSON.stringify(s))}};
}
function signature(x){return x?.kind==='number'?'n:'+x.n:x?.kind==='discount'?'d:'+x.discount.type+':'+x.discount.n:x?.kind==='combined'?'c:'+x.n+':'+x.discount.type+':'+x.discount.n:''}
return {analyze,create,signature,normal};
});
