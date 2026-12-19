/* SCAN CALC: pure recognition parser and deferred-expression calculator. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.ScanCalc=api})(globalThis,function(){
'use strict';
const num='(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]+)?';
const val=s=>Number(s.replace(/,/g,''));
const valid=n=>Number.isFinite(n)&&Math.abs(n)<=1e12;
const round=n=>Number(n.toPrecision(13));
function normal(s){return String(s||'').normalize('NFKC').replace(/[−‐–—]/g,'-').replace(/¥/g,'￥').replace(/(?<=\d)[ \t]+(?=\d)/g,'|').replace(/[ \t]/g,'').replace(/稅/g,'税').replace(/半[ \t\r\n]+([額値])/g,'半$1').replace(/税[ \t\r\n]+込/g,'税込').replace(/税込み|税込価格|税こみ|税コミ/g,'税込').replace(/税抜き/g,'税抜').replace(/(?:パーセント|パーセン卜)/gi,'%').replace(/％/g,'%').replace(/\r/g,'').trim()}
function repairNumerals(s){
 return s.replace(/(^|[^0-9A-Za-z])([0-9IlOoO]+)(?=(?:円|%|割|$))/g,(all,lead,token)=>{
   if(!/[0-9]/.test(token)||!/[IlOoO]/.test(token))return all;
   if(token.length>8)return all;
   return lead+token.replace(/[Il]/g,'1').replace(/[Oo]/g,'0');
 });
}
// Discard code fields and unmarked barcode-length numbers, never currency-marked prices.
function removeNoise(input){
 return String(input||'').normalize('NFKC').split(/\r?\n/).map(line=>{
   let s=line.replace(/(?:軽減税率|消費税率|税率|消費税)\s*[:：]?\s*\d+(?:\.\d+)?\s*[%％]/g,' ').replace(/(?:JAN(?:コード)?|バーコード|商品(?:番号|コード)|品番|品目コード|型番|CODE|SKU)\s*[:：#]?\s*[A-Z0-9]+(?:[- ]+[A-Z0-9]+)*/gi,m=>{
     // Do not eat a neighboring monetary amount or discount starting after a space.
     return m.replace(/(?:JAN(?:コード)?|バーコード|商品(?:番号|コード)|品番|品目コード|型番|CODE|SKU)\s*[:：#]?\s*[A-Z0-9-]+/i,' ');
   });
   const compact=s.trim().replace(/[ \t-]/g,'');
   if(/^\d{8}$|^\d{12,14}$/.test(compact))return '';
   return s.replace(/(^|[^0-9.,])(\d{8}|\d{12,14})(?![0-9.,])(?!(?:\s*)(?:円|%|％|割|税込))/g,(all,lead,digits,at,src)=>{
      const before=src.slice(0,at+lead.length);
      return /(?:税込|価格|売価|[￥¥])\s*[:：()]*\s*$/.test(before)?all:lead+' ';
   });
 }).join('\n');
}
function analyze(input){
 const s=repairNumerals(normal(removeNoise(input))).replace(/([一二三四五六七八九])割/g,(_,n)=>('一二三四五六七八九'.indexOf(n)+1)+'割'),flat=s.replace(/(税込|￥)\n+/g,'$1').replace(/\n+(?=円|%|引き?|OFF)/gi,'').replace(/\n+/g,'|').replace(/オフ/gi,'OFF').replace(/(^|[|:：])OFF[:：]?(\d+(?:\.\d+)?)(%|円)/gi,'$1$2$3OFF');if(!s)return null;
 const discounts=[];
 function d(type,n){if(valid(n)&&n>=0&&(type!=='percent'||n<=100))discounts.push({type,n})}
 for(const m of flat.matchAll(new RegExp('('+num+')%(?:引き?|OFF|割引|値引き?)','gi')))d('percent',val(m[1]));
 for(const m of flat.matchAll(new RegExp('('+num+')割(?:引き?|OFF)?','gi')))d('percent',val(m[1])*10);
 for(const m of flat.matchAll(new RegExp('('+num+')円(?:引き?|OFF|値引き?)','gi')))d('amount',val(m[1]));
 if(/半額|半値/.test(flat))d('percent',50);
 // A bare percentage on a sticker is a discount when isolated, or when paired with an explicit price.
 if(!discounts.length){
   const bare=[...flat.matchAll(new RegExp('('+num+')%','g'))];
   if(bare.length>1)return {kind:'ambiguous',reason:'複数の割合が見えています'};
   if(bare.length===1){
     const rest=flat.replace(bare[0][0],'').replace(/^\|+|\|+$/g,'');
     const priceLike=new RegExp('^(?:(?:税込|価格|売価)[:：()]*)?(?:￥)?'+num+'円?(?:\\(?税込\\)?)?$').test(rest);
     if(!rest||priceLike||/税込|円|￥/.test(rest)){
       const n=val(bare[0][1]);if(n>100)return {kind:'ambiguous',reason:'割引率を確認してください'};d('percent',n);
     }
   }
 }
 const unique=[...new Map(discounts.map(x=>[x.type+':'+x.n,x])).values()];if(unique.length>1)return {kind:'ambiguous',reason:'複数の割引が見えています'};
 if(/(?:税抜|税別|本体価格)/.test(flat)&&!/税込/.test(flat))return {kind:'ambiguous',reason:'税込価格をスキャンしてください'};
 // Remove discount expressions before extracting prices.
 let clean=flat.replace(new RegExp(num+'%(?:引き?|OFF|割引|値引き?)?','gi'),'|').replace(new RegExp(num+'割(?:引き?|OFF)?','gi'),'|').replace(new RegExp(num+'円(?:引き?|OFF|値引き?)','gi'),'|').replace(/半額|半値/g,'|');
 // OCR sometimes inserts spaces between each glyph of a price. Rejoin only short
 // digit groups with explicit currency context, never two complete prices.
 let joined=false,splitAmbiguous=false;
 const joinDigits=(all,lead,digits,tail)=>{
   const bits=digits.split('|');
   if(bits.length<2)return all;
   if(bits.every(b=>/^\d+$/.test(b))&&bits.join('').length<=8&&
      (bits.every(b=>b.length===1)||(bits.length===2&&bits.some(b=>b.length===1)&&bits.every(b=>b.length<=2)))){
     joined=true;return lead+bits.join('')+tail;
   }
   splitAmbiguous=true;return all;
 };
 clean=clean.replace(/((?:税込|価格|売価|￥)[:：()]*(?:￥)?)(\d+(?:\|\d+)+)(円|(?=\|*$))/g,joinDigits);
 clean=clean.replace(/(^|[^\d|])(\d+(?:\|\d+)+)(円)/g,joinDigits);
 if(splitAmbiguous)return {kind:'ambiguous',reason:'金額が複数に分かれて見えています'};
 let prices=[],priceExplicit=!joined;
 for(const m of clean.matchAll(new RegExp('税込[:：()]*(?:￥)?('+num+')(?:円)?','g')))prices.push(val(m[1]));
 if(!prices.length)for(const m of clean.matchAll(new RegExp('('+num+')円?\\(?税込\\)?','g')))prices.push(val(m[1]));
 if(!prices.length&&!/税込/.test(clean)){
   for(const m of clean.matchAll(new RegExp('(?:価格|売価)[:：()]*(?:￥)?('+num+')(?:円)?','g')))prices.push(val(m[1]));
   if(!prices.length)for(const m of clean.matchAll(new RegExp('(?:￥('+num+')|('+num+')円)','g')))prices.push(val(m[1]||m[2]));
   if(!prices.length){priceExplicit=false;const isolated=clean.replace(/^\|+|\|+$/g,'');if(new RegExp('^'+num+'$').test(isolated)&&isolated.replace(/\D/g,'').length<=8)prices.push(val(isolated));}
 }
 prices=[...new Set(prices.filter(n=>valid(n)&&n>=0))];
 if(prices.length>1)return {kind:'ambiguous',reason:'複数の価格が見えています'};
 if(prices.length===1&&unique.length)return {kind:'combined',n:prices[0],discount:unique[0],priceExplicit};
 if(prices.length===1)return {kind:'number',n:prices[0]};
 if(unique.length)return {kind:'discount',discount:unique[0]};
 return null;
}
// For an imperfect OCR line, recover only a unique sufficiently long number as a
// manual-confirmation candidate; never guess a tax-exclusive price or discount.
function recoverPrice(input){
 const s=repairNumerals(normal(removeNoise(input))),flat=s.replace(/\n+/g,'|');
 if(!flat||flat.length>50||/(?:%|割|半|額|OFF|オフ|引き?|税抜|税別|本体価格|年|月|日|点|個|本|[0-9]:[0-9])/i.test(flat))return null;
 const groups=[...flat.matchAll(new RegExp(num,'g'))];
 if(groups.length!==1)return null;
 const m=groups[0],n=val(m[0]);
 if(!valid(n)||n<10||m[0].replace(/\D/g,'').length>8)return null;
 // A single number with a garbled short label is a candidate, not an automatic result.
 if(!/(?:税込|税|価格|売価|円|￥|門|圓)/.test(flat)&& (flat.length>m[0].length+4||!/[一-龯ぁ-んァ-ン]/.test(flat)))return null;
 return {kind:'number',n,recovered:true};
}
// Strict arithmetic parser for an optional manually entered parenthesized expression.
 // No eval; only numbers, arithmetic operators, parentheses and postfix percent are accepted.
 function parseFormula(input){
   const normalized=String(input||'').normalize('NFKC');if(/\d\s+\d/.test(normalized))return null;
   const raw=normalized.replace(/[−‐–—]/g,'-').replace(/×/g,'*').replace(/÷/g,'/').replace(/\s+/g,'');
   if(!raw||raw.length>2000)return null;
   const a=raw.match(/(?:\d+(?:\.\d*)?|\.\d+)|[+*/()%\-]/g)||[];
   if(a.join('')!==raw||a.length>500)return null;
   let i=0,depth=0;
   const check=n=>{if(!valid(n))throw Error('range');return round(n)};
   function atom(){
     if(++depth>80)throw Error('depth');
     let n;const x=a[i++];
     if(x==='+'||x==='-')n=(x==='-'?-1:1)*atom();
     else if(x==='('){n=add();if(a[i++]!==')')throw Error('parentheses')}
     else if(x&&/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(x))n=check(Number(x));
     else throw Error('number');
     if(a[i]==='%'){i++;n=check(n/100)}
     depth--;return check(n);
   }
   function mul(){let n=atom();while(a[i]==='*'||a[i]==='/'){const op=a[i++],b=atom();n=check(op==='*'?n*b:n/b)}return n}
   function add(){let n=mul();while(a[i]==='+'||a[i]==='-'){const op=a[i++],b=mul();n=check(op==='+'?n+b:n-b)}return n}
   try{const n=add();return i===a.length?{n,source:raw.replace(/\*/g,'×').replace(/\//g,'÷').replace(/-/g,'−').replace(/%/g,'％')}:null}catch{return null}
 }
function create(){
 let s={tokens:[],answer:null,solved:false,discounts:[]},history=[],calculationMode='sequential';
 function setMode(mode){
   if(!['sequential','precedence'].includes(mode))return {ok:false,message:'演算順序を確認してください'};
   if(hasValue()&&mode!==calculationMode)return {ok:false,message:'演算順序を変えるときは先にクリアしてください'};
   if(calculationMode!==mode)history=[];calculationMode=mode;return {ok:true,message:'演算順序を変更しました'};
 }
 const save=()=>{history.push(JSON.parse(JSON.stringify(s)));if(history.length>100)history.shift()};
 const fail=message=>({ok:false,message});
 const ok=message=>({ok:true,message});
 const hasValue=()=>s.tokens.some(t=>t.kind==='number');
 const pending=()=>s.tokens.at(-1)?.kind==='op'?s.tokens.at(-1).op:null;
 const format=n=>String(n).replace(/-/g,'−');
 function expression(full=false){
   return s.tokens.map((t,i)=>{
     if(t.kind==='op')return t.op==='-'?'−':t.op;
     if(t.kind==='number'){
       if(full&&t.source)return '('+t.source+')';
       if(t.item)return '('+format(t.item.price)+'円 '+t.item.discount.n+(t.item.discount.type==='percent'?'％割引':'円引き')+')';
       const prev=s.tokens[i-1],next=s.tokens[i+1];
       return format(t.n)+((prev?.kind==='op'&&['×','÷'].includes(prev.op))||next?.kind==='percent'?'':'円');
     }
     if(t.kind==='discount')return t.n+(t.type==='percent'?'％割引':'円引き');
     if(t.kind==='percent')return '％';
     return '';
   }).join(' ').replace(/ (?=％)/g,'');
 }
 function resume(){
   if(s.solved){const source=expression(true);s.tokens=[{kind:'number',n:s.answer,...(s.tokens.length>1||s.tokens[0]?.source||s.tokens[0]?.item?{source}:{})}];s.solved=false;s.answer=null}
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
 function acceptFormula(input){
   const x=parseFormula(input);
   if(!x)return fail('計算式を確認してください（括弧・四則演算・％）');
   if(hasValue()&&!pending())return fail('先に演算キーを押すかクリアしてください');
   save();s.tokens.push({kind:'number',n:x.n,source:x.source});
   s.discounts=[];s.solved=false;s.answer=null;
   return ok('計算式を確定しました。＝で計算');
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
 function evaluatePrecedence(){
   const t=s.tokens;let term=t[0]?.n;if(!valid(term))return null;
   let sum=0,sign=1,i=1;
   const total=()=>sum+sign*term;
   if(t[i]?.kind==='percent'){term/=100;i++}
   while(i<t.length){
     const k=t[i++];
     if(k.kind==='discount'||k.kind==='percent'){
       // A separately scanned discount retains the established rule: apply to the full expression so far.
       term=k.kind==='percent'?total()/100:k.type==='percent'?total()*(1-k.n/100):total()-k.n;
       sum=0;sign=1;
     }else if(k.kind==='op'){
       const bToken=t[i++];if(bToken?.kind!=='number')return null;
       let b=bToken.n;
       if(t[i]?.kind==='percent'){b=k.op==='+'||k.op==='-'?total()*b/100:b/100;i++}
       if(k.op==='+'||k.op==='-'){sum=total();sign=k.op==='+'?1:-1;term=b}
       else{term=binary(term,k.op,b)}
     }else return null;
     if(!valid(sum)||!valid(term)||!valid(total()))return null;
     term=round(term);sum=round(sum);
   }
   return valid(total())?round(total()):null;
 }
 function evaluate(){
   if(calculationMode==='precedence')return evaluatePrecedence();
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

 // One same-frame price + discount is a single item, not a discount on the running total.
 // Commit the whole transaction and its answer atomically so undo restores the previous expression.
 function autoCombined(x){
   if(x?.kind!=='combined'||!valid(x.n)||x.n<0)return fail('価格を確認してください');
   const d=x.discount;
   if(!d||!valid(d.n)||d.n<0||!['percent','amount'].includes(d.type)||(d.type==='percent'&&d.n>100))return fail('割引を確認してください');
   if(hasValue()&&!pending())return fail('次の演算キーを押してください');
   const discounted=round(d.type==='percent'?x.n*(1-d.n/100):x.n-d.n);
   if(!valid(discounted)||discounted<0)return fail('割引後の価格を確認してください');
   const before=JSON.parse(JSON.stringify(s)),wasPending=!!pending();
   if(wasPending)s.tokens.push({kind:'number',n:discounted,item:{price:x.n,discount:{...d}}});
   else s.tokens=[{kind:'number',n:x.n},{kind:'discount',type:d.type,n:d.n}];
   s.discounts=[d.type+':'+d.n];s.solved=false;s.answer=null;
   const answer=evaluate();
   if(answer===null){s=before;return fail('計算できません。式を確認してください')}
   s.answer=answer;s.solved=true;history.push(before);if(history.length>100)history.shift();
   return ok('価格と割引を同時確定しました。続けて演算できます');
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
 return {accept,acceptFormula,autoCombined,key,undo,clear,replaceNumber,setMode,get state(){return {...JSON.parse(JSON.stringify(s)),mode:calculationMode,hasValue:hasValue(),pending:pending(),expr:expression(),fullExpr:expression(true),total:s.solved?s.answer:null}}};
}
function signature(x){return x?.kind==='number'?'n:'+x.n:x?.kind==='discount'?'d:'+x.discount.type+':'+x.discount.n:x?.kind==='combined'?'c:'+x.n+':'+x.discount.type+':'+x.discount.n:''}
return {analyze,recoverPrice,removeNoise,create,signature,normal,parseFormula};
});
