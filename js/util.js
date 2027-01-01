/* 画面とデータの共通の処理 */

export function isPlainObject(v){
  return !!v && typeof v === "object" && !Array.isArray(v);
}
/* 保存データの数値欄は、画面に出す前に必ず数値へそろえる */
export function wholeNumber(value, min, fallback){
  var n = Number(value);
  return Number.isSafeInteger(n) && n >= min ? n : fallback;
}

export function sanitizeFilenamePart(raw){
  var s=String(raw||"").trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g,"_").replace(/\s+/g,"_");
  return s.slice(0,40)||"tournament";
}
export function downloadBlobFile(blob,filename){
  var url=URL.createObjectURL(blob);
  var a=document.createElement("a");
  a.href=url;
  a.download=filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function(){URL.revokeObjectURL(url);},1000);
}

export function $(id){ return document.getElementById(id); }
export function esc(s){
  return String(s).replace(/[&<>"']/g, function(c){
    return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
  });
}
export function yen(n){ return "¥" + Math.round(n).toLocaleString("ja-JP"); }
export function shuffle(arr){
  var a = arr.slice();
  for(var i=a.length-1;i>0;i--){
    var j = Math.floor(Math.random()*(i+1));
    var t=a[i]; a[i]=a[j]; a[j]=t;
  }
  return a;
}
var toastTimer = null;
export function toast(msg){
  var el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ el.classList.remove("show"); }, 2200);
}
export function copyText(text, doneMsg){
  function fallback(){
    var ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try{
      if(document.execCommand("copy")) toast(doneMsg);
      else toast("コピーできませんでした");
    }
    catch(e){ toast("コピーできませんでした"); }
    document.body.removeChild(ta);
  }
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(function(){ toast(doneMsg); }, fallback);
  }else fallback();
}
/* 破壊的操作は2回押しで確定（ダイアログが使えない環境のため） */
export function armButton(btn, label, action){
  if(btn.dataset.armed === "1"){
    btn.dataset.armed = ""; btn.textContent = label; btn.classList.remove("danger");
    action();
  }else{
    btn.dataset.armed = "1"; btn.textContent = "もう一度押すと実行"; btn.classList.add("danger");
    setTimeout(function(){
      if(btn.dataset.armed === "1"){ btn.dataset.armed=""; btn.textContent=label; btn.classList.remove("danger"); }
    }, 3000);
  }
}
export function range(a,b){ var r=[]; for(var i=a;i<=b;i++) r.push(i); return r; }
