/* 順位の記録と結果 */
import {$, armButton, copyText, esc, toast, yen} from "./util.js?v=4";
import {save, state} from "./state.js?v=4";
import {
  displayName, entryClosed, nextPlace, playerById, recordedPlaces, unrecordedIds, winnerId
} from "./tournament.js?v=4";
import {payoutAmounts} from "./payout.js?v=4";
import {renderAll} from "./app.js?v=4";

/* 飛んだ人を下位から記録する。結果タブのタップでも、
   参加者・席決めのBUSTでも、締切後はここを通る */
export function recordFinish(id){
  var p = playerById(id);
  if(!p || !entryClosed()) return false;
  var left = unrecordedIds();
  if(left.indexOf(id) < 0) return false;
  if(left.length <= 1){ toast("最後の1人は優勝です"); return false; }
  var place = nextPlace();
  if(!p.busted){ p.busted = true; p.busts = (p.busts||0) + 1; }
  state.finishOrder.push(id);
  save(); renderAll();
  var rest = unrecordedIds();
  toast(displayName(p) + " " + place + "位" +
    (rest.length === 1
      ? "（優勝は" + displayName(playerById(rest[0])) + "）"
      : "（残り" + rest.length + "人）"));
  return true;
}
/* 記録を取り消して生存に戻す（席はそのまま残っている） */
function unrecordFinish(id){
  var p = playerById(id);
  if(p && p.busted){
    p.busted = false;
    p.busts = Math.max(0, (p.busts||1) - 1);
  }
}
function undoFinish(){
  if(!state.finishOrder.length) return;
  var id = state.finishOrder.pop();
  unrecordFinish(id);
  save(); renderAll();
  var p = playerById(id);
  toast((p ? displayName(p) : "") + "の記録を取り消しました（次は" + nextPlace() + "位）");
}
export function resetFinishes(){
  state.finishOrder.forEach(unrecordFinish);
  state.finishOrder = [];
}
export function renderResults(){
  var amounts = payoutAmounts();
  var undoBtn = $("undo-result"), clearBtn = $("clear-results"), copyBtn = $("copy-results");
  if(!entryClosed()){
    $("results-next").textContent = "";
    $("results-candidates").innerHTML =
      '<div class="empty" style="flex:1">NO MORE ENTRY前です</div>';
    $("results-list").innerHTML = '<div class="empty">まだ記録がありません</div>';
    undoBtn.disabled = true; clearBtn.disabled = true; copyBtn.disabled = true;
    return;
  }
  var snap = state.noMoreEntry;
  var aliveN = snap.aliveIds.length;
  var left = unrecordedIds();
  var winner = winnerId();
  $("results-next").textContent = winner != null
    ? "優勝 " + displayName(playerById(winner))
    : "残り" + left.length + "人 / 次は" + nextPlace() + "位";
  $("results-candidates").innerHTML = left.length > 1
    ? left.map(function(id){
        var p = playerById(id);
        return '<button data-place="' + esc(id) + '">' + esc(p ? displayName(p) : "?") + '</button>';
      }).join("")
    : '<div class="empty" style="flex:1">' +
      (winner != null ? "優勝 " + esc(displayName(playerById(winner)))
                      : "全員の順位を記録しました") + '</div>';

  var rows = recordedPlaces();
  var pre = snap.preBustedIds || [];
  undoBtn.disabled = !state.finishOrder.length;
  clearBtn.disabled = !state.finishOrder.length;
  copyBtn.disabled = !rows.length && !pre.length;
  if(!rows.length && !pre.length){
    $("results-list").innerHTML = '<div class="empty">まだ記録がありません</div>';
    return;
  }
  var html = rows.map(function(r){
    var p = playerById(r.id);
    var prize = amounts[r.place-1] ? yen(amounts[r.place-1]) : "—";
    return '<li><span class="place">' + r.place + '位</span>' +
      '<span class="name">' + esc(p ? displayName(p) : "?") + '</span>' +
      '<span class="prize">' + prize + '</span></li>';
  }).join("");
  /* 締切前に飛んでいた人は、残っていた全員より下位（順序は未記録） */
  html += pre.map(function(id){
    var p = playerById(id);
    return '<li class="pre"><span class="place">' + (aliveN+1) + '位以下</span>' +
      '<span class="name">' + esc(p ? displayName(p) : "?") + '</span>' +
      '<span class="prize">—</span></li>';
  }).join("");
  $("results-list").innerHTML = '<ol class="results">' + html + "</ol>";
}

export function bindResultControls(){
  /* 結果: 下位からタップして記録 */
  $("results-candidates").addEventListener("click", function(e){
    var btn = e.target.closest("[data-place]");
    if(!btn) return;
    recordFinish(Number(btn.dataset.place));
  });
  $("undo-result").addEventListener("click", undoFinish);
  $("clear-results").addEventListener("click", function(){
    armButton(this, "全て消す", function(){
      resetFinishes(); save(); renderAll();
      toast("順位記録を消しました（次は" + nextPlace() + "位）");
    });
  });
  $("copy-results").addEventListener("click", function(){
    if(!entryClosed()){ toast("NO MORE ENTRY後に記録できます"); return; }
    var amounts = payoutAmounts();
    var lines = recordedPlaces().map(function(r){
      var p = playerById(r.id);
      return r.place + "位\t" + (p ? displayName(p) : "?") +
        (amounts[r.place-1] ? "\t" + yen(amounts[r.place-1]) : "");
    });
    var aliveN = state.noMoreEntry.aliveIds.length;
    (state.noMoreEntry.preBustedIds || []).forEach(function(id){
      var p = playerById(id);
      lines.push((aliveN+1) + "位以下\t" + (p ? displayName(p) : "?"));
    });
    if(!lines.length){ toast("結果がまだありません"); return; }
    copyText(lines.join("\n"), "結果をコピーしました");
  });
}
