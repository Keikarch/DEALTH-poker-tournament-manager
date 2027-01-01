/* 新しいテーブルへの移動 */
import {$, esc, range, shuffle, toast} from "./util.js?v=4";
import {save, state} from "./state.js?v=4";
import {displayName, playerById} from "./tournament.js?v=4";
import {aliveCounts, renderSeats} from "./seats.js?v=4";
import {renderAll} from "./app.js?v=4";

export var newTableOpen = false;
var moverSelection = {};   // playerId -> true

function openNewTablePanel(){
  newTableOpen = true;
  moverSelection = {};
  renderSeats();
  var panel = $("new-table-panel");
  if(panel) panel.scrollIntoView({block:"start"});
}
export function closeNewTablePanel(){
  newTableOpen = false;
  moverSelection = {};
}
/* バスト・削除などで座っていない人は選択から外す */
function pruneMoverSelection(){
  var seatedAlive = {};
  state.tables.forEach(function(t){
    t.forEach(function(s){
      var p = playerById(s.playerId);
      if(p && !p.busted) seatedAlive[p.id] = true;
    });
  });
  Object.keys(moverSelection).forEach(function(id){
    if(!seatedAlive[id]) delete moverSelection[id];
  });
}
/* 移動人数の目安: 着席人数を新しい台数で割った人数。
   新テーブルの席数と「各テーブルに最低1人残す」上限で頭打ちにする */
export function suggestedMoverCount(){
  if(!state.tables.length) return 0;
  var seatedN = aliveCounts().reduce(function(a,b){ return a+b; }, 0);
  var keepOneCap = seatedN - state.tables.length;
  if(keepOneCap < 1) return 0;
  var seats = Math.max(2, state.seatsPerTable || 9);
  var suggested = Math.round(seatedN / (state.tables.length + 1));
  return Math.max(1, Math.min(suggested, seats, keepOneCap));
}
/* 選択が配席できない理由。問題なければ空文字 */
function moverSelectionIssue(){
  var ids = Object.keys(moverSelection);
  if(!ids.length) return "";
  var seats = Math.max(2, state.seatsPerTable || 9);
  if(ids.length > seats)
    return "新しいテーブルは最大" + seats + "人までです（いま" + ids.length + "人選択中）。";
  for(var ti=0; ti<state.tables.length; ti++){
    var entries = state.tables[ti].filter(function(s){
      var p = playerById(s.playerId); return p && !p.busted;
    });
    if(entries.length && entries.every(function(s){ return moverSelection[s.playerId]; }))
      return "Table " + (ti+1) + "の全員は移動できません。最低1人残してください。";
  }
  return "";
}
/* 抽選で選ぶ: 目安の人数を、各テーブルからなるべく均等にランダムで選ぶ。
   どのテーブルも最低1人は残す */
function drawMovers(){
  var suggested = suggestedMoverCount();
  if(!suggested){ toast("移動できる人がいません"); return; }
  var pools = state.tables.map(function(table){
    return shuffle(table.filter(function(s){
      var p = playerById(s.playerId); return p && !p.busted;
    }).map(function(s){ return s.playerId; }));
  });
  var caps = pools.map(function(pool){ return Math.max(0, pool.length - 1); });
  var taken = pools.map(function(){ return 0; });
  var order = shuffle(range(0, state.tables.length - 1));
  moverSelection = {};
  var picked = 0;
  while(picked < suggested){
    var progressed = false;
    for(var oi=0; oi<order.length && picked < suggested; oi++){
      var ti = order[oi];
      if(taken[ti] < caps[ti]){
        moverSelection[pools[ti][taken[ti]++]] = true;
        picked++; progressed = true;
      }
    }
    if(!progressed) break;
  }
  renderSeats();
  toast("抽選で" + picked + "人を選びました");
}
/* 選んだ人を新しいテーブルに配席する。席番号はランダム、他の人はそのまま */
function seatMoversOnNewTable(){
  pruneMoverSelection();
  var ids = Object.keys(moverSelection).map(Number);
  if(!ids.length || moverSelectionIssue()) return;
  var seats = Math.max(2, state.seatsPerTable || 9);
  var idSet = {};
  ids.forEach(function(id){ idSet[id] = true; });
  state.tables = state.tables.map(function(table){
    return table.filter(function(s){ return !idSet[s.playerId]; });
  });
  var movers = shuffle(ids);
  var seatNos = shuffle(range(1, seats)).slice(0, movers.length)
    .sort(function(a,b){ return a-b; });
  state.tables.push(movers.map(function(id, i){
    return {playerId:id, seat:seatNos[i]};
  }));
  var tableNo = state.tables.length;
  closeNewTablePanel();
  save(); renderAll();
  toast("Table " + tableNo + "を作り、" + ids.length + "人を配席しました");
}
export function renderNewTablePanel(){
  var panel = $("new-table-panel");
  if(!newTableOpen){ panel.innerHTML = ""; return; }
  pruneMoverSelection();
  var suggested = suggestedMoverCount();
  var selectedN = Object.keys(moverSelection).length;
  var issue = moverSelectionIssue();
  var groups = state.tables.map(function(table, ti){
    var entries = table.filter(function(s){
      var p = playerById(s.playerId); return p && !p.busted;
    }).sort(function(a,b){ return a.seat - b.seat; });
    if(!entries.length) return "";
    var rows = entries.map(function(s){
      var p = playerById(s.playerId);
      var checked = !!moverSelection[p.id];
      return '<label class="mover-row' + (checked ? " selected" : "") + '">' +
        '<input type="checkbox" class="mover-check" data-mover="' + esc(p.id) + '"' +
        (checked ? " checked" : "") +
        ' aria-label="' + esc(displayName(p)) + 'を新しいテーブルに移動" />' +
        '<span class="seat">Seat ' + esc(s.seat) + '</span>' +
        '<span class="name">' + esc(displayName(p)) + '</span></label>';
    }).join("");
    return '<div class="mover-group" role="group" aria-label="Table ' + (ti+1) + '">' +
      '<div class="mover-head"><b>TABLE ' + (ti+1) + '</b><span>' + entries.length + '人</span></div>' +
      rows + '</div>';
  }).join("");
  panel.innerHTML = '<div class="box">' +
    '<h2>新しいテーブル</h2>' +
    '<p class="new-table-guide">next big blind の人を選択してください</p>' +
    '<div class="row mt">' +
    '<button id="draw-movers"' + (suggested ? "" : " disabled") + '>抽選で選ぶ（目安' + suggested + '人）</button>' +
    '<div class="mover-count">選択中 <b>' + selectedN + '</b>人</div></div>' +
    (groups || '<div class="empty mt">座っている人がいません</div>') +
    (issue ? '<p class="warn">' + esc(issue) + '</p>' : '') +
    '<div class="row mt">' +
    '<button class="ghost" id="cancel-new-table">キャンセル</button>' +
    '<button class="primary" id="confirm-new-table" style="flex:1 1 100%"' +
    ((selectedN && !issue) ? "" : " disabled") + '>新しいテーブルに配席' +
    (selectedN ? "（" + selectedN + "人）" : "") + '</button></div>' +
    '</div>';
}

export function bindNewTableControls(){
  /* 新しいテーブル: 移動する人を選ぶパネルを開く */
  $("open-new-table").addEventListener("click", openNewTablePanel);
  $("new-table-panel").addEventListener("click", function(e){
    if(e.target.closest("#draw-movers")) drawMovers();
    else if(e.target.closest("#cancel-new-table")){ closeNewTablePanel(); renderSeats(); }
    else if(e.target.closest("#confirm-new-table")) seatMoversOnNewTable();
  });
  $("new-table-panel").addEventListener("change", function(e){
    var check = e.target.closest("[data-mover]");
    if(!check) return;
    var id = Number(check.dataset.mover);
    if(check.checked) moverSelection[id] = true;
    else delete moverSelection[id];
    renderSeats();
  });
}
