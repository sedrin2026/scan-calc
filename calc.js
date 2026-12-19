/* SCAN CALC: pure recognition parser and deferred-expression calculator. */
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
 let s={tokens:[],answer:null,solved:false,discounts:[]},history=[];
 const save=()=>{history.push(JSON.parse(JSON.stringify(s)));if(history.length>100)history.shift()};
 const fail=message=>({ok:false,message});
 const ok=message=>({ok:true,message});
 const hasValue=()=>s.tokens.some(t=>t.kind==='number');
 const pending=()=>s.tokens.at(-1)?.kind==='op'?s.tokens.at(-1).op:null;
 const format=n=>String(n).replace(/-/g,'−');
 function expression(){
   return s.tokens.map((t,i)=>{
     if(t.kind==='op')return t.op==='-'?'−':t.op;
     if(t.kind==='number'){
       const prev=s.tokens[i-1],next=s.tokens[i+1];
       return format(t.n)+((prev?.kind==='op'&&['×','÷'].includes(prev.op))||next?.kind==='percent'?'':'円');
     }
     if(t.kind==='discount')return t.n+(t.type==='percent'?'％割引':'円引き');
     if(t.kind==='percent')return '％';
     return '';
   }).join(' ').replace(/ (?=％)/g,'');
 }
 function resume(){
   if(s.solved){s.tokens=[{kind:'number',n:s.answer}];s.solved=false;s.answer=null}
 }
 function addNumber(n){
   if(!valid(n)||n<0)return fail('数字を確認してください');
   if(hasValue()&&!pending())return fail('次の演算キーを押してください');
   s.tokens.push({kind:'number',n});s.discounts=[];s.solved=false;s.answer=null;
   return ok('金額を計算式に確定しました');
 }
 function addDiscount(d){
   if(!hasValue())return fail('先に価格を読み取ってください');
   if(pending())return fail('先に次の数字を読み取ってください');
   if(!d||!valid(d.n)||d.n<0||(d.type==='percent'&&d.n>100)||!['percent','amount'].includes(d.type))return fail('割引を確認してください');
   const key=d.type+':'+d.n;if(s.discounts.includes(key))return fail('この割引は入力済みです');
   resume();s.tokens.push({kind:'discount',type:d.type,n:d.n});s.discounts.push(key);
   return ok('割引を計算式に確定しました。＝で計算');
 }
 function accept(x){
   if(!x||x.kind==='ambiguous')return fail(x?.reason||'数字が見つかりません');
   const before=JSON.stringify(s);let r;
   if(x.kind==='number')r=addNumber(x.n);
   else if(x.kind==='discount')r=addDiscount(x.discount);
   else if(x.kind==='combined'){
     if(hasValue()&&!pending())r=addDiscount(x.discount);
     else{r=addNumber(x.n);if(r.ok)r=addDiscount(x.discount)}
   }else r=fail('読み取れません');
   if(!r.ok){s=JSON.parse(before);return r}
   history.push(JSON.parse(before));if(history.length>100)history.shift();return r;
 }
 function binary(a,op,b){return op==='+'?a+b:op==='-'?a-b:op==='×'?a*b:a/b}
 function evaluate(){
   const t=s.tokens;let a=t[0]?.n;if(!valid(a))return null;let i=1;
   if(t[i]?.kind==='percent'){a/=100;i++}
   while(i<t.length){
     const k=t[i++];
     if(k.kind==='discount')a=k.type==='percent'?a*(1-k.n/100):a-k.n;
     else if(k.kind==='percent')a/=100;
     else if(k.kind==='op'){
       const bToken=t[i++];if(bToken?.kind!=='number')return null;let b=bToken.n;
       if(t[i]?.kind==='percent'){b=k.op==='+'||k.op==='-'?a*b/100:b/100;i++}
       a=binary(a,k.op,b);
     }else return null;
     if(!valid(a))return null;
     a=round(a);
   }
   return valid(a)?round(a):null;
 }
 function key(op){
   if(!hasValue())return fail('先に数字を読み取ってください');
   if(['+','-','×','÷'].includes(op)){
     save();resume();if(pending())s.tokens[s.tokens.length-1]={kind:'op',op};else s.tokens.push({kind:'op',op});
     return ok('次の数字をスキャンして採用');
   }
   if(op==='='){
     if(pending())return fail('次の数字を読み取ってください');
     if(s.solved)return ok('計算結果');
     const n=evaluate();if(n===null)return fail('計算できません。式を確認してください');
     save();s.answer=n;s.solved=true;return ok('計算結果を表示しました');
   }
   if(op==='%'){
     if(pending())return fail('割合の数字を読み取ってください');
     if(!s.solved&&s.tokens.at(-1)?.kind==='percent')return fail('％は入力済みです');
     save();resume();s.tokens.push({kind:'percent'});return ok('％を入力しました。＝で計算');
   }
   return fail('演算を選択してください');
 }
 function replaceNumber(n){if(!valid(n)||n<0)return fail('数字を確認してください');save();s={tokens:[{kind:'number',n}],answer:null,solved:false,discounts:[]};return ok('新しい価格を確定しました')}
 function undo(){if(!history.length)return fail('戻せる計算がありません');s=history.pop();return ok('1つ前に戻しました')}
 function clear(){save();s={tokens:[],answer:null,solved:false,discounts:[]};return ok('クリアしました')}
 return {accept,key,undo,clear,replaceNumber,get state(){return {...JSON.parse(JSON.stringify(s)),hasValue:hasValue(),pending:pending(),expr:expression(),total:s.solved?s.answer:null}}};
}
function signature(x){return x?.kind==='number'?'n:'+x.n:x?.kind==='discount'?'d:'+x.discount.type+':'+x.discount.n:x?.kind==='combined'?'c:'+x.n+':'+x.discount.type+':'+x.discount.n:''}
return {analyze,create,signature,normal};
});
