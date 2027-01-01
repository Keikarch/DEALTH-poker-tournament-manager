/* ペイアウト */
import {$, copyText, esc, toast, yen} from "./util.js?v=4";
import {save, state} from "./state.js?v=4";
import {entriesCount} from "./tournament.js?v=4";
import {renderResults} from "./results.js?v=4";
import {renderAll, renderStats} from "./app.js?v=4";

/* 標準配分（%）。10位までは定番の形、それ以上は緩やかな減衰で生成 */
var STANDARD_PERCENTS = {
  1:[100], 2:[65,35], 3:[50,30,20], 4:[40,27,20,13],
  5:[35,24,17,14,10], 6:[32,22,16,12,10,8],
  7:[30,20,15,12,9,8,6], 8:[28,19,14,11,9,7,6,6],
  9:[26,18,13,11,9,7,6,5,5], 10:[24,16,12,10,9,7,6,6,5,5]
};
export function standardPercents(paid){
  if(paid <= 0) return [];
  if(STANDARD_PERCENTS[paid]) return STANDARD_PERCENTS[paid].slice();
  /* 11位以上: 1位から幾何級数的に減らし、合計100に正規化 */
  var weights = [], w = 1;
  for(var i=0;i<paid;i++){ weights.push(w); w *= 0.88; }
  var sum = weights.reduce(function(a,b){return a+b;},0);
  var pcts = weights.map(function(x){ return Math.round(x/sum*1000)/10; });
  var diff = Math.round((100 - pcts.reduce(function(a,b){return a+b;},0))*10)/10;
  pcts[0] = Math.round((pcts[0]+diff)*10)/10;
  return pcts;
}
function prizePool(){
  return Math.max(0, Number(state.payout.pool) || 0);
}
/* 入賞人数・%が手入力でなければ標準値に追随させる（入賞人数は参加者数の約15%） */
export function refreshPayoutPercents(){
  var po = state.payout;
  if(!po.paidManual && entriesCount() > 0)
    po.paidPlaces = Math.max(1, Math.round(entriesCount() * 0.15));
  if(!po.paidPlaces) po.paidPlaces = 3;
  if(!po.percentsManual)
    po.percents = standardPercents(po.paidPlaces);
  else if(po.percents.length !== po.paidPlaces){
    /* 入賞人数が変わったら長さだけ合わせる */
    var next = standardPercents(po.paidPlaces);
    for(var i=0;i<Math.min(next.length, po.percents.length);i++) next[i] = po.percents[i];
    po.percents = next;
  }
}
/* 各順位の金額。合計が%通り100なら丸め端数を1位に寄せて総額と一致させる */
export function payoutAmounts(){
  var po = state.payout, pool = prizePool(), unit = po.roundUnit || 1;
  var amounts = po.percents.map(function(pct){
    return Math.round(pool * (Number(pct)||0) / 100 / unit) * unit;
  });
  var pctSum = po.percents.reduce(function(a,b){ return a + (Number(b)||0); }, 0);
  if(amounts.length && Math.abs(pctSum - 100) < 0.05){
    var total = amounts.reduce(function(a,b){return a+b;},0);
    amounts[0] += pool - total;
    if(amounts[0] < 0) amounts[0] = 0;
  }
  return amounts;
}
export function renderPayout(){
  var po = state.payout;
  /* 入力中は欄の値を書き戻さない（打っている途中で消えないように） */
  var poolInput = $("po-pool-input");
  if(document.activeElement !== poolInput) poolInput.value = po.pool || "";
  $("po-paid").value = po.paidPlaces || "";
  $("po-round").value = String(po.roundUnit);
  $("po-pool").textContent = yen(prizePool());

  var amounts = payoutAmounts();
  var box = $("payout-table");
  if(!po.percents.length){
    box.innerHTML = '<div class="empty">賞金総額を入れると配分が表示されます</div>';
  }else{
    var rows = po.percents.map(function(pct,i){
      return '<tr><td>' + (i+1) + '位</td>' +
        '<td><input type="number" inputmode="decimal" min="0" step="0.1" value="' + esc(pct) +
        '" data-pct="' + i + '" aria-label="' + (i+1) + '位の割合（%）" /></td>' +
        '<td>' + yen(amounts[i]||0) + '</td></tr>';
    }).join("");
    var pctSum = po.percents.reduce(function(a,b){return a+(Number(b)||0);},0);
    var amtSum = amounts.reduce(function(a,b){return a+b;},0);
    box.innerHTML = '<table><thead><tr><th>順位</th><th>割合 %</th><th>金額</th></tr></thead>' +
      '<tbody>' + rows +
      '<tr class="total"><td>合計</td><td>' + (Math.round(pctSum*10)/10) + '%</td><td>' + yen(amtSum) + '</td></tr>' +
      '</tbody></table>';
    box.querySelectorAll("[data-pct]").forEach(function(input){
      input.addEventListener("change", function(){
        var i = Number(input.dataset.pct);
        state.payout.percents[i] = Number(input.value) || 0;
        state.payout.percentsManual = true;
        save(); renderAll();
      });
    });
  }
  var warn = $("payout-warn");
  var sum = po.percents.reduce(function(a,b){return a+(Number(b)||0);},0);
  if(po.percents.length && Math.abs(sum-100) >= 0.05){
    warn.textContent = "割合の合計が" + (Math.round(sum*10)/10) + "%です（100%にしてください）";
    warn.hidden = false;
  }else warn.hidden = true;
}

export function bindPayoutControls(){
  /* ペイアウト */
  /* 打っている途中から配分金額を更新する */
  $("po-pool-input").addEventListener("input", function(){
    state.payout.pool = Math.max(0, Number(this.value)||0);
    save(); renderStats(); renderPayout(); renderResults();
  });
  $("po-pool-input").addEventListener("change", function(){
    state.payout.pool = Math.max(0, Number(this.value)||0);
    save(); renderAll();
  });
  $("po-pool-input").addEventListener("keydown", function(e){
    if(e.key === "Enter") this.blur();
  });
  $("po-paid").addEventListener("change", function(){
    state.payout.paidPlaces = Math.max(1, Number(this.value)||1);
    state.payout.paidManual = true;
    refreshPayoutPercents(); save(); renderAll();
  });
  $("po-round").addEventListener("change", function(){
    state.payout.roundUnit = Number(this.value)||1;
    save(); renderAll();
  });
  $("po-standard").addEventListener("click", function(){
    state.payout.paidManual = false;
    state.payout.percentsManual = false;
    refreshPayoutPercents(); save(); renderAll();
    toast("標準配分に戻しました");
  });
  $("copy-payout").addEventListener("click", function(){
    var amounts = payoutAmounts();
    var lines = ["賞金総額 " + yen(prizePool())];
    state.payout.percents.forEach(function(pct,i){
      lines.push((i+1) + "位\t" + pct + "%\t" + yen(amounts[i]||0));
    });
    copyText(lines.join("\n"), "配分表をコピーしました");
  });
}
