/* 抽選と席の移動 */
import {$, esc, range, shuffle, toast} from "./util.js?v=4";
import {save, state} from "./state.js?v=4";
import {
  addonWindowOpen, alivePlayers, displayName, entriesCount, entryClosed, playerById,
  syncAutoCounts, winnerId
} from "./tournament.js?v=4";
import {
  closeNewTablePanel, newTableOpen, renderNewTablePanel, suggestedMoverCount
} from "./new-table.js?v=4";
import {addAddon, toggleBust} from "./players.js?v=4";
import {renderAll} from "./app.js?v=4";

/* 「全員で抽選」はBUSTをリセットするので、BUSTがいる間は2回押しで確定させる */
var drawAllArmed = false, drawAllTimer = null;
function disarmDrawAll(){
  drawAllArmed = false;
  clearTimeout(drawAllTimer);
}
/* 対象者をシャッフルし、テーブル人数が均等（差1以内）になるよう配る。
   対象者の決め方（全員か残りだけか）は呼び出し側の責任。配った台数を返す */
function drawSeats(targets){
  var seats = Math.max(2, state.seatsPerTable || 9);
  if(!targets.length){ toast("対象者がいません"); return 0; }
  var tableCount = Math.ceil(targets.length / seats);
  var base = Math.floor(targets.length / tableCount);
  var extra = targets.length % tableCount; // 先頭 extra 台が1人多い
  var shuffled = shuffle(targets);
  var tables = [], idx = 0;
  for(var t=0;t<tableCount;t++){
    var size = base + (t < extra ? 1 : 0);
    var members = shuffled.slice(idx, idx+size); idx += size;
    /* 席番号もランダムに（空席が散らばる実際の抽選らしく） */
    var seatNos = shuffle(range(1, seats)).slice(0, size).sort(function(a,b){return a-b;});
    tables.push(members.map(function(p,i){ return {playerId:p.id, seat:seatNos[i]}; }));
  }
  state.tables = tables;
  save(); renderAll();
  return tableCount;
}

/* 席のない生存者（遅刻・追加・リエントリー）。BUSTした人は対象にしない */
function unseatedAlivePlayers(){
  var seated = {};
  state.tables.forEach(function(t){ t.forEach(function(s){ seated[s.playerId] = true; }); });
  return alivePlayers().filter(function(p){ return !seated[p.id]; });
}
/* 未配席を配席: 既に座っている人は動かさず、席のない人だけを
   一番空いているテーブルから順に入れる。テーブルがなければ作る */
/* 今のテーブルにある空き席の数（BUSTした人の席は空きとして数える） */
export function freeSeatCount(){
  var seats = Math.max(2, state.seatsPerTable || 9);
  return aliveCounts().reduce(function(sum, n){
    return sum + Math.max(0, seats - n);
  }, 0);
}
function seatUnseated(){
  var waiting = unseatedAlivePlayers();
  if(!waiting.length){ toast("未配席の人はいません"); return; }
  var seats = Math.max(2, state.seatsPerTable || 9);
  if(!state.tables.length){
    var created = drawSeats(waiting);
    if(created) toast("未配席" + waiting.length + "人を" + created + "テーブルに配席しました");
    return;
  }
  /* 満席なら配席しない。新しいテーブルは勝手に作らず、運営が明示的に追加する。
     空きが一部だけなら、入れる分だけ座らせて残りは未配席のままにする */
  var freeSeats = freeSeatCount();
  if(freeSeats === 0){
    toast("満席のため配席できません。「新しくテーブルを作る」から移動する人を選んでください");
    return;
  }
  var targets = shuffle(waiting).slice(0, freeSeats);
  var leftWaiting = waiting.length - targets.length;

  targets.forEach(function(p){
    /* 一番空いている（生存者が少ない）テーブルへ。
       同数なら席の記録が少ない方、それも同数なら若い番号の方 */
    var counts = aliveCounts();
    var best = 0;
    for(var i=1;i<state.tables.length;i++){
      if(counts[i] < counts[best] ||
         (counts[i] === counts[best] && state.tables[i].length < state.tables[best].length))
        best = i;
    }
    var table = state.tables[best];
    var used = {};
    table.forEach(function(s){ used[s.seat] = true; });
    var free = [];
    for(var n=1;n<=seats;n++) if(!used[n]) free.push(n);
    var seatNo;
    if(free.length){
      seatNo = free[Math.floor(Math.random() * free.length)];
    }else{
      /* 空き番号がなければBUSTした人の席を引き継ぐ（その人は席なしへ移る） */
      var bustedEntries = table.filter(function(s){
        var q = playerById(s.playerId); return q && q.busted;
      });
      if(bustedEntries.length){
        var taken = bustedEntries[Math.floor(Math.random() * bustedEntries.length)];
        seatNo = taken.seat;
        state.tables[best] = table = table.filter(function(s){ return s !== taken; });
      }else{
        seatNo = table.length + 1;
      }
    }
    table.push({playerId:p.id, seat:seatNo});
    table.sort(function(a,b){ return a.seat - b.seat; });
  });
  closeNewTablePanel();
  save(); renderAll();
  toast(leftWaiting > 0
    ? "未配席" + waiting.length + "人のうち" + targets.length +
      "人を配席しました（残り" + leftWaiting + "人は未配席のまま）"
    : "未配席" + targets.length + "人を配席しました（今の席はそのまま）");
}
export function isSeated(id){
  return state.tables.some(function(t){
    return t.some(function(s){ return s.playerId === id; });
  });
}
/* 離席: バストした人の席を空にする。参加者としては残り、
   参加者タブ（と席決めの「席なし」）からREBUYできる */
export function leaveSeat(id){
  var p = playerById(id);
  if(!p || !p.busted || !isSeated(id)) return;
  var tablesBefore = state.tables.length;
  state.tables = state.tables.map(function(t){
    return t.filter(function(s){ return s.playerId !== id; });
  }).filter(function(t){ return t.length > 0; });
  closeNewTablePanel();
  save(); renderAll();
  toast(displayName(p) + " 離席（席が空きました" +
    (state.tables.length < tablesBefore ? "。空になったテーブルは閉じました" : "") + "）");
}
/* テーブルごとの生存人数 */
export function aliveCounts(){
  return state.tables.map(function(t){
    return t.filter(function(s){ var p=playerById(s.playerId); return p && !p.busted; }).length;
  });
}
function lowestFreeSeat(table){
  var used = {};
  table.forEach(function(s){ used[s.seat] = true; });
  for(var i=1;i<=state.seatsPerTable;i++) if(!used[i]) return i;
  return state.seatsPerTable;
}
/* テーブルを1台閉じて、生存者を他テーブルへ振り分ける */
function breakTable(tableIndex){
  var members = state.tables[tableIndex].filter(function(s){
    var p=playerById(s.playerId); return p && !p.busted;
  });
  state.tables.splice(tableIndex, 1);
  members.forEach(function(s){
    /* 一番空いているテーブルへ */
    var counts = aliveCounts();
    var target = counts.indexOf(Math.min.apply(null, counts));
    s.seat = lowestFreeSeat(state.tables[target]);
    state.tables[target].push(s);
    state.tables[target].sort(function(a,b){ return a.seat - b.seat; });
  });
  closeNewTablePanel();
  save(); renderAll();
  toast("テーブルを閉じました");
}
export function renderSeats(){
  $("seats-per-table").value = state.seatsPerTable;
  if(seatMenuId != null && (!playerById(seatMenuId) || !seatOf(seatMenuId))) seatMenuId = null;
  renderMoveBar();
  var total = state.players.length;
  var aliveN = alivePlayers().length;
  var bustedN = total - aliveN;
  $("remaining-big").textContent = aliveN + " / " + entriesCount();

  /* 2つのボタンの対象人数を常に出す */
  if(bustedN === 0 || entryClosed()) disarmDrawAll();
  var allBtn = $("draw-all"), unseatedBtn = $("draw-unseated");
  var unseatedN = unseatedAlivePlayers().length;
  allBtn.disabled = total === 0 || entryClosed();
  allBtn.textContent = entryClosed()
    ? "全員で抽選（NO MORE ENTRY済み）"
    : drawAllArmed
      ? "もう一度押すとリセットして全員抽選"
      : "全員で抽選（" + total + "人）";
  allBtn.classList.toggle("danger", drawAllArmed);
  allBtn.classList.toggle("primary", !drawAllArmed);
  var freeSeats = state.tables.length ? freeSeatCount() : 0;
  var isFull = state.tables.length > 0 && freeSeats === 0;
  unseatedBtn.disabled = unseatedN === 0 || isFull;
  unseatedBtn.textContent = "未配席を配席（" + unseatedN + "人）";
  /* 新しいテーブルは勝手には作らず、移動する人を選んでから作る */
  var canOpenNewTable = state.tables.length > 0 && suggestedMoverCount() > 0;
  $("open-new-table").disabled = !canOpenNewTable;
  $("new-table-row").hidden = newTableOpen;
  renderNewTablePanel();

  /* テーブルを閉じる提案 */
  var alertBox = $("table-alert");
  var counts = aliveCounts();
  var remaining = alivePlayers().length;
  var html = "";
  if(state.tables.length >= 2 && counts.length){
    var min = Math.min.apply(null, counts);
    /* 1台減らしても全員座れるなら、最小テーブルを閉じる提案 */
    if(remaining > 0 && remaining <= (state.tables.length-1) * state.seatsPerTable){
      var smallest = counts.indexOf(min);
      html += '<div class="alert">残り' + remaining + '人。Table ' + (smallest+1) + ' を閉じて' +
        (state.tables.length-1) + 'テーブルにできます。' +
        '<div class="row"><button id="do-break">Table ' + (smallest+1) + ' を閉じる</button></div></div>';
    }
  }
  alertBox.innerHTML = html;
  var brk = $("do-break");
  if(brk) brk.onclick = function(){ breakTable(counts.indexOf(Math.min.apply(null, counts))); };

  /* 席にいないBUSTは消えたままにせず、席なしとして明示する。
     REBUYすると未配席の生存者になり、「未配席を配席」で座れる */
  var seated = {};
  state.tables.forEach(function(t){ t.forEach(function(s){ seated[s.playerId] = true; }); });
  var unseatedBusted = state.players.filter(function(p){ return p.busted && !seated[p.id]; });
  var unseatedHtml = unseatedBusted.length
    ? '<div class="unseated"><b>離席・席なし（BUST ' + unseatedBusted.length + '人）</b>' +
      unseatedBusted.map(function(p){
        return '<div class="unseated-row"><span class="name">' + esc(displayName(p)) + '</span>' +
          (p.rebuys ? '<span class="tag">REBUY ×' + esc(p.rebuys) + '</span>' : '') +
          '<span class="tag">BUST・離席</span>' +
          '<button class="mini" data-bust="' + esc(p.id) + '"' +
          (entryClosed() ? " disabled" : "") + '>REBUY</button></div>';
      }).join("") + '</div>'
    : "";

  var view = $("tables-view");
  if(!state.tables.length){
    view.innerHTML = '<div class="empty">抽選するとここに席が表示されます</div>' + unseatedHtml;
    return;
  }
  var menuSeat = seatMenuId != null ? seatOf(seatMenuId) : null;
  view.innerHTML = state.tables.map(function(table, ti){
    var alive = table.filter(function(s){ var p=playerById(s.playerId); return p && !p.busted; }).length;
    var menuHtml = (menuSeat && menuSeat.ti === ti)
      ? seatMenuHtml(playerById(seatMenuId), ti, menuSeat.entry.seat)
      : "";
    return '<div class="tablebox"><header><b>TABLE ' + (ti+1) + '</b>' +
      '<span>' + alive + ' / ' + table.length + '人</span></header>' +
      renderOvalTable(table, ti) + menuHtml + '</div>';
  }).join("") + unseatedHtml;
}
/* ---- 席決め: ポーカーテーブル表示・プレイヤーメニュー・席移動 ---- */
var seatMove = null;   /* null | {playerId} 移動先の空席を選ぶ待ち */
var seatMenuId = null; /* プレイヤー名をタップして開いたメニューの対象 */
export function seatOf(playerId){
  for(var ti=0; ti<state.tables.length; ti++){
    for(var i=0; i<state.tables[ti].length; i++){
      if(state.tables[ti][i].playerId === playerId) return {ti:ti, entry:state.tables[ti][i]};
    }
  }
  return null;
}
export function seatSinglePlayerRandom(playerId){
  var p = playerById(playerId);
  if(!p || p.busted || seatOf(playerId)) return;
  if(!state.tables.length || freeSeatCount() === 0){
    toast("空き席がないため配席できません");
    return;
  }
  var seats = Math.max(2, state.seatsPerTable || 9);
  var empties = [];
  for(var ti=0; ti<state.tables.length; ti++){
    var used = {};
    state.tables[ti].forEach(function(s){ used[s.seat] = true; });
    for(var n=1; n<=seats; n++){
      if(!used[n]) empties.push({ti:ti, seat:n});
    }
  }
  var chosen;
  if(empties.length){
    chosen = empties[Math.floor(Math.random() * empties.length)];
  }else{
    var bustedSeats = [];
    for(var bti=0; bti<state.tables.length; bti++){
      state.tables[bti].forEach(function(s){
        var q = playerById(s.playerId);
        if(q && q.busted) bustedSeats.push({ti:bti, entry:s, seat:s.seat});
      });
    }
    if(!bustedSeats.length){
      toast("空き席がないため配席できません");
      return;
    }
    chosen = bustedSeats[Math.floor(Math.random() * bustedSeats.length)];
    state.tables[chosen.ti] = state.tables[chosen.ti].filter(function(s){ return s !== chosen.entry; });
  }
  state.tables[chosen.ti].push({playerId:p.id, seat:chosen.seat});
  state.tables[chosen.ti].sort(function(a,b){ return a.seat - b.seat; });
  save(); renderAll();
  toast(displayName(p) + " を " + (chosen.ti + 1) + "-" + chosen.seat + "（Table " + (chosen.ti + 1) + " Seat " + chosen.seat + "）に配席しました");
}
/* 上下が平行な直線・左右が外に凸の半円のテーブル外周を弧長で等分し、
   ディーラー(真上)から時計回りに座席を並べる。座標は幅100×高さ56の枠内 */
var OV_W = 100, OV_H = 56, OV_R = 21, OV_L = 42;
function ovalPoint(s){
  var L = OV_L, r = OV_R, cy = OV_H / 2, cx1 = 50 - L / 2, cx2 = 50 + L / 2;
  var P = 2 * L + 2 * Math.PI * r;
  s = ((s % P) + P) % P;
  var x, y, t;
  if(s < L / 2){ x = 50 + s; y = cy - r; }
  else if(s < L / 2 + Math.PI * r){ t = (s - L / 2) / r; x = cx2 + r * Math.sin(t); y = cy - r * Math.cos(t); }
  else if(s < 3 * L / 2 + Math.PI * r){ x = cx2 - (s - L / 2 - Math.PI * r); y = cy + r; }
  else if(s < 3 * L / 2 + 2 * Math.PI * r){ t = (s - 3 * L / 2 - Math.PI * r) / r; x = cx1 - r * Math.sin(t); y = cy + r * Math.cos(t); }
  else { x = cx1 + (s - 3 * L / 2 - 2 * Math.PI * r); y = cy - r; }
  return {x: x / OV_W * 100, y: y / OV_H * 100};
}
function renderOvalTable(table, ti){
  var n = Math.max(2, state.seatsPerTable || 9);
  var P = 2 * OV_L + 2 * Math.PI * OV_R;
  var bySeat = {};
  table.forEach(function(s){ bySeat[s.seat] = s; });
  var seatsHtml = "";
  for(var k=1; k<=n; k++){
    var pt = ovalPoint(P * k / (n + 1));
    var s = bySeat[k], p = s ? playerById(s.playerId) : null;
    var label = (ti + 1) + "-" + k;
    var cls = "oseat", attr = "";
    if(p){
      cls += " taken" + (p.busted ? " busted" : "");
      if(seatMove && seatMove.playerId === p.id) cls += " picked";
      else if(!seatMove && seatMenuId === p.id) cls += " menu-open";
      attr = ' data-seat-player="' + esc(p.id) + '"';
    }else{
      cls += " empty";
      if(seatMove){ cls += " target"; attr = ' data-move-to="' + ti + ':' + k + '"'; }
    }
    var tag = attr ? "button" : "div";
    seatsHtml += '<' + tag + (attr ? ' type="button"' : '') + ' class="' + cls + '"' + attr +
      ' style="left:' + pt.x.toFixed(2) + '%;top:' + pt.y.toFixed(2) + '%">' +
      '<span class="ono">' + label + '</span>' +
      (p ? '<span class="on">' + esc(displayName(p)) + '</span>' : '') +
      '</' + tag + '>';
  }
  var dp = ovalPoint(0);
  return '<div class="oval-wrap"><div class="oval">' +
    '<div class="oval-felt"><span class="oval-name">Table ' + (ti+1) + '</span></div>' +
    '<div class="oseat dealer" style="left:' + dp.x.toFixed(2) + '%;top:' + dp.y.toFixed(2) + '%">D</div>' +
    seatsHtml + '</div></div>';
}
function renderMoveBar(){
  var hint = $("move-hint"), bar = $("move-bar");
  if(seatMove && !seatOf(seatMove.playerId)) seatMove = null;
  if(seatMove){
    var p = playerById(seatMove.playerId);
    bar.hidden = false;
    hint.textContent = (p ? displayName(p) : "") + " の移動先の空席を選んでください";
  }else{
    bar.hidden = true;
  }
}
function seatMenuHtml(p, ti, seatNo){
  if(!p) return "";
  var closed = entryClosed();
  var bustDisabled = (closed && p.busted) || p.id === winnerId();
  return '<div class="seat-menu">' +
    '<div class="seat-menu-name"><span class="tag seat-tag">' + (ti + 1) + '-' + esc(seatNo) + '</span>' +
    esc(displayName(p)) +
    (p.busted ? '<span class="tag">BUST</span>' : '') + (p.rebuys ? '<span class="tag">REBUY ×' + esc(p.rebuys) + '</span>' : '') +
    (p.addons ? '<span class="tag">ADD-ON ×' + esc(p.addons) + '</span>' : '') + '</div>' +
    '<div class="seat-menu-btns">' +
    '<button data-sm="move">席移動</button>' +
    '<button data-sm="bust"' + (bustDisabled ? ' disabled' : '') + '>' + (p.busted ? 'REBUY' : 'BUST') + '</button>' +
    '<button data-sm="addon"' + (p.busted || !addonWindowOpen() ? ' disabled' : '') + '>ADD-ON</button>' +
    '<button data-sm="leave"' + (p.busted ? '' : ' disabled') + '>離席</button>' +
    '<button class="ghost" data-sm="close">閉じる</button></div></div>';
}
function movePlayerTo(playerId, ti, seatNo){
  var from = seatOf(playerId);
  var table = state.tables[ti];
  if(!from || !table) return;
  if(table.some(function(s){ return s.seat === seatNo; })) return;
  if(from.ti === ti){
    from.entry.seat = seatNo;
  }else{
    state.tables[from.ti] = state.tables[from.ti].filter(function(s){ return s !== from.entry; });
    from.entry.seat = seatNo;
    table.push(from.entry);
    if(!state.tables[from.ti].length) state.tables.splice(from.ti, 1);
  }
  state.tables.forEach(function(t){ t.sort(function(a,b){ return a.seat - b.seat; }); });
  seatMove = null; seatMenuId = null;
  save(); renderAll();
  var p = playerById(playerId);
  toast((p ? displayName(p) : "プレイヤー") + "を移動しました");
}

export function bindSeatControls(){
  /* 席決め */
  $("seats-per-table").addEventListener("change", function(){
    state.seatsPerTable = Math.min(10, Math.max(2, Number(this.value)||9));
    save(); renderAll();
  });
  /* 全員で抽選: 登録者全員を配席し直す。BUSTはリセットされる（開始時用）。
     BUSTがいる間は誤操作で復活させないよう、2回押しで確定させる */
  $("draw-all").addEventListener("click", function(){
    if(entryClosed()){
      toast("NO MORE ENTRY後は全員抽選できません。先にNO MORE ENTRYを取り消してください");
      return;
    }
    var bustedN = state.players.length - alivePlayers().length;
    if(bustedN > 0 && !drawAllArmed){
      drawAllArmed = true;
      clearTimeout(drawAllTimer);
      drawAllTimer = setTimeout(function(){ drawAllArmed = false; renderSeats(); }, 4000);
      renderSeats();
      toast("BUST・REBUY回数がリセットされます。よければもう一度押してください");
      return;
    }
    disarmDrawAll();
    closeNewTablePanel();
    state.players.forEach(function(p){ p.busted = false; p.rebuys = 0; p.busts = 0; p.addons = 0; });
    state.timer.addons = 0;
    syncAutoCounts();
    var tables = drawSeats(state.players);
    if(tables) toast("全員" + state.players.length + "人を" + tables + "テーブルに配席しました" +
      (bustedN > 0 ? "（BUST・REBUYをリセット）" : ""));
  });
  /* 未配席を配席: 席のない人だけを、今の席は動かさず空いているテーブルへ入れる */
  $("draw-unseated").addEventListener("click", function(){
    disarmDrawAll();
    seatUnseated();
  });
  $("move-cancel-btn").addEventListener("click", function(){
    seatMove = null;
    renderSeats();
  });
  $("tables-view").addEventListener("click", function(e){
    var smBtn = e.target.closest("[data-sm]");
    if(smBtn){
      if(smBtn.disabled || seatMenuId == null) return;
      var id = seatMenuId, act = smBtn.dataset.sm;
      if(act === "close"){ seatMenuId = null; renderSeats(); }
      else if(act === "move"){ seatMove = {playerId:id}; seatMenuId = null; renderSeats(); }
      else if(act === "bust"){ toggleBust(id); }
      else if(act === "addon"){ addAddon(id); }
      else if(act === "leave"){ seatMenuId = null; leaveSeat(id); }
      return;
    }
    var dest = e.target.closest("[data-move-to]");
    if(dest && seatMove){
      var parts = dest.dataset.moveTo.split(":");
      movePlayerTo(seatMove.playerId, Number(parts[0]), Number(parts[1]));
      return;
    }
    var pl = e.target.closest("[data-seat-player]");
    if(pl){
      var pid = Number(pl.dataset.seatPlayer);
      if(seatMove){ seatMove = {playerId:pid}; }
      else seatMenuId = seatMenuId === pid ? null : pid;
      renderSeats();
      return;
    }
    var leaveBtn = e.target.closest("[data-leave-seat]");
    if(leaveBtn){ leaveSeat(Number(leaveBtn.dataset.leaveSeat)); return; }
    var btn = e.target.closest("[data-bust]");
    if(btn) toggleBust(Number(btn.dataset.bust));
  });
}
