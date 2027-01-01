/* 参加者の追加・削除、BUST・REBUY・ADD-ON、エントリーの締切 */
import {$, armButton, esc, toast} from "./util.js?v=4";
import {save, state, takeNextId} from "./state.js?v=4";
import {
  addonWindowOpen, addonsCount, alivePlayers, displayName, entriesCount, entryClosed,
  playerById, syncAutoCounts, unrecordedIds, winnerId
} from "./tournament.js?v=4";
import {closeNewTablePanel} from "./new-table.js?v=4";
import {recordFinish, resetFinishes} from "./results.js?v=4";
import {freeSeatCount, isSeated, leaveSeat, seatOf, seatSinglePlayerRandom} from "./seats.js?v=4";
import {renderAll} from "./app.js?v=4";

/* 名前を1人ずつ入力して追加する。成功したら入力欄を空にして
   フォーカスを残し、そのまま次の名前を打てるようにする。
   iOSでは、フォーカスが外れた入力欄へプログラムから focus() し直すと
   キーボードは開いたまま変換候補だけ出て入力欄に入らない状態になる。
   そのため追加ボタンではフォーカスを外さず（配線側で mousedown を止める）、
   ここでも既にフォーカスがある入力欄には触らない */
var addNameComposing = false;
function addPlayerByName(){
  var input = $("add-name");
  if(entryClosed()){ toast("NO MORE ENTRY後は追加できません"); return; }
  /* 変換が未確定のまま追加されたら、フォーカスも変換も触らずに確定を促す。
     変換中に value を書き換えたりフォーカスを外して付け直したりすると
     変換セッションが壊れて、次に打っても候補だけ出て入力欄に入らなくなる */
  if(addNameComposing){ toast("変換を確定してから追加してください"); return; }
  var name = input.value.trim();
  if(!name){
    toast("名前を入力してください");
    if(document.activeElement !== input) input.focus();
    return;
  }
  if(state.players.some(function(p){ return displayName(p) === name; })){
    var warn = $("players-warn");
    warn.textContent = "「" + name + "」は既に登録されています";
    warn.hidden = false;
    /* 直せるよう入力は残す。select() は変換を壊すのでしない */
    if(document.activeElement !== input) input.focus();
    return;
  }
  state.players.push({id: takeNextId(), no: state.nextNo++, name: name, busted: false, rebuys: 0, busts: 0, addons: 0});
  syncAutoCounts();
  /* 描画より先に入力欄を空にする（変換は確定済みなので安全） */
  input.value = "";
  save(); renderAll();
  $("players-warn").hidden = true;
  /* 変換確定やボタンタップで外れた場合だけフォーカスを戻す。
     既にある場合は focus() し直さない */
  if(document.activeElement !== input) input.focus();
  toast("「" + name + "」を追加しました");
}
/* 名前を貼り付けて追加する（こちらも通し番号は振る） */
function addPlayers(names){
  if(entryClosed()){ toast("NO MORE ENTRY後は追加できません"); return; }
  var existing = {};
  state.players.forEach(function(p){ existing[displayName(p)] = true; });
  var added = 0, skipped = [];
  names.forEach(function(raw){
    var name = String(raw).trim();
    if(!name) return;
    if(existing[name]){ skipped.push(name); return; }
    existing[name] = true;
    state.players.push({id: takeNextId(), no: state.nextNo++, name: name, busted: false, rebuys: 0, busts: 0, addons: 0});
    added++;
  });
  syncAutoCounts();
  save(); renderAll();
  var warn = $("players-warn");
  if(skipped.length){
    warn.textContent = "重複のため追加しませんでした: " + skipped.join("、");
    warn.hidden = false;
  }else warn.hidden = true;
  if(added) toast(added + "人を追加しました");
}
/* 番号はそのままに、名前だけ後から付け替える。空にすると番号表示に戻る */
var editingId = null;
function renamePlayer(id, raw){
  var p = playerById(id);
  editingId = null;
  if(!p){ renderAll(); return; }
  var name = String(raw).trim();
  if(name === String(p.no)) name = "";
  if(name && state.players.some(function(o){ return o.id !== id && displayName(o) === name; })){
    toast("「" + name + "」は既に使われています");
    renderAll();
    return;
  }
  p.name = name;
  save(); renderAll();
  if(name) toast(p.no + "番を「" + name + "」にしました");
}
function startEditName(id){
  editingId = id;
  renderAll();
  var input = document.querySelector("[data-name-input]");
  if(input){ input.focus(); input.select(); }
}
export function stopEditName(){ editingId = null; }
function removePlayer(id){
  if(entryClosed()){
    toast("NO MORE ENTRY後は削除できません。先にNO MORE ENTRYを取り消してください");
    return;
  }
  if(editingId === id) editingId = null;
  state.players = state.players.filter(function(p){ return p.id !== id; });
  state.tables = state.tables.map(function(t){
    return t.filter(function(s){ return s.playerId !== id; });
  }).filter(function(t){ return t.length > 0; });
  state.finishOrder = state.finishOrder.filter(function(r){ return r !== id; });
  syncAutoCounts();
  save(); renderAll();
}
/* NO MORE ENTRY: その時生きていた人を結果タブの対象として固定する。
   以後は追加・REBUY不可（取り消しで戻せる） */
function closeEntries(){
  if(entryClosed()) return;
  var alive = alivePlayers();
  if(!alive.length){ toast("残っている人がいません"); return; }
  state.noMoreEntry = {
    aliveIds: alive.map(function(p){ return p.id; }),
    preBustedIds: state.players.filter(function(p){ return p.busted; })
      .map(function(p){ return p.id; }),
    entries: entriesCount()
  };
  state.finishOrder = [];
  save(); renderAll();
  document.querySelector('nav.tabs button[data-tab="results"]').click();
  toast(alive.length === 1
    ? "NO MORE ENTRY（優勝は" + displayName(alive[0]) + "）"
    : "NO MORE ENTRY（残り" + alive.length + "人）。飛んだ順に" +
      alive.length + "位からタップしてください");
}
/* 誤って締め切ったとき用。順位記録は消え、記録済みの人は生存に戻る */
function cancelCloseEntries(){
  if(!entryClosed()) return;
  resetFinishes();
  state.noMoreEntry = null;
  save(); renderAll();
  toast("NO MORE ENTRYを取り消しました。追加・REBUYができます");
}

/* ADD-ONは参加者ごとに数える。押すたびその人の回数と合計が1増え、
   タイマーのADD-ON表示と合計チップにも反映される */
export function addAddon(id){
  var p = playerById(id);
  if(!p) return;
  if(!addonWindowOpen()){
    toast("アドオン受付期間は終了しました");
    return;
  }
  p.addons = (p.addons||0) + 1;
  save(); renderAll();
  toast(displayName(p) + " ADD-ON ×" + p.addons + "（合計" + addonsCount() + "）");
}
export function toggleBust(id){
  var p = playerById(id);
  if(!p) return;
  if(!p.busted){
    /* 締切後のBUSTはそのまま下位からの順位記録になる */
    if(entryClosed() && unrecordedIds().indexOf(id) >= 0){
      recordFinish(id);
      return;
    }
    p.busted = true;
    p.busts = (p.busts||0) + 1;
    save(); renderAll();
    toast(displayName(p) + " BUST（残り" + alivePlayers().length + " / " + entriesCount() + "）");
  }else{
    if(entryClosed()){ toast("NO MORE ENTRY後はREBUYできません"); return; }
    /* 復帰ではなくREBUY: 戻る代わりにエントリーの分母が1増える。
       離席していた人は未配席として戻り、「未配席を配席」で座れる */
    var wasSeated = isSeated(p.id);
    p.busted = false;
    p.rebuys = (p.rebuys||0) + 1;
    syncAutoCounts();
    save(); renderAll();
    toast(displayName(p) + " REBUY（エントリー" + entriesCount() + "）" +
      (wasSeated ? "" : "。未配席です"));
  }
}
/* NO MORE ENTRY の状態と、締切後の追加系コントロールの無効化 */
var noMoreArmed = false, noMoreArmTimer = null;
var cancelCloseArmed = false, cancelCloseArmTimer = null;
function disarmEntryClose(){
  noMoreArmed = false; cancelCloseArmed = false;
  clearTimeout(noMoreArmTimer); clearTimeout(cancelCloseArmTimer);
}
export function renderEntryClose(){
  var closed = entryClosed();
  var aliveN = alivePlayers().length;
  var btn = $("no-more-entry");
  btn.hidden = closed;
  $("entry-close-cancel-row").hidden = !closed;
  if(!closed){
    btn.disabled = aliveN === 0;
    btn.textContent = noMoreArmed
      ? "もう一度押すと締め切る（残り" + aliveN + "人）"
      : "NO MORE ENTRY";
    btn.classList.toggle("primary", !noMoreArmed);
    btn.classList.toggle("danger", noMoreArmed);
  }else{
    var snap = state.noMoreEntry;
    var cancelBtn = $("cancel-no-more-entry");
    cancelBtn.textContent = cancelCloseArmed
      ? "もう一度押すと取り消す" +
        (state.finishOrder.length ? "（順位記録も消えます）" : "")
      : "NO MORE ENTRYを取り消す";
    cancelBtn.classList.toggle("danger", cancelCloseArmed);
    cancelBtn.classList.toggle("ghost", !cancelCloseArmed);
  }
  /* 締切後は名前追加・名前貼り付けを止める。
     値が変わるときだけ触る（入力中の欄を描画のたびに触らない） */
  ["add-name","add-name-btn","bulk-names","add-bulk"].forEach(function(id){
    var el = $(id);
    if(el.disabled !== closed) el.disabled = closed;
  });
}
export function renderPlayers(){
  $("players-count").textContent = state.players.length + "人 / エントリー" + entriesCount() +
    " / 残り" + alivePlayers().length + "人 / ADD-ON " + addonsCount();
  var box = $("players-list");
  if(!state.players.length){
    box.innerHTML = '<div class="empty">まだ参加者がいません</div>';
    return;
  }
  var closed = entryClosed();
  var lastOneId = winnerId();
  var hasFreeSeat = state.tables.length > 0 && freeSeatCount() > 0;
  box.innerHTML = '<ul class="players">' + state.players.map(function(p){
    var seat = seatOf(p.id);
    var seatTag = seat
      ? '<span class="tag seat-tag">' + (seat.ti + 1) + '-' + esc(seat.entry.seat) + '</span>'
      : '';
    var nameCell;
    if(p.id === editingId){
      nameCell = '<input class="name-input" data-name-input="' + esc(p.id) + '" type="text" ' +
        'value="' + esc(p.name) + '" placeholder="' + esc(p.no) + '" autocomplete="off" ' +
        'enterkeyhint="done" aria-label="' + esc(p.no) + '番の名前" />' +
        '<button class="mini" data-save-name="' + esc(p.id) + '">保存</button>';
    }else{
      nameCell = '<button class="name' + (p.name ? "" : " unnamed") + '" data-edit-name="' + esc(p.id) + '" ' +
        'aria-label="' + esc(displayName(p)) + 'の名前を編集">' + esc(displayName(p)) + '</button>';
    }
    var actions;
    if(p.busted){
      /* 飛んだ人はREBUYと削除のみ（ADD-ON・BUST・離席の表示や離席ボタンは出さない） */
      actions = (p.rebuys ? '<span class="tag">REBUY ×' + esc(p.rebuys) + '</span>' : '') +
        '<button class="mini" data-bust="' + esc(p.id) + '"' +
        ((closed || p.id === lastOneId) ? " disabled" : "") + '>REBUY</button>' +
        '<button class="mini ghost" data-remove="' + esc(p.id) + '"' + (closed ? " disabled" : "") +
        ' aria-label="' + esc(displayName(p)) + 'を削除">削除</button>';
    }else if(!seat){
      /* 未配席の参加者は配席と削除のみ（ADD-ON・BUSTは表示しない） */
      actions = (p.rebuys ? '<span class="tag">REBUY ×' + esc(p.rebuys) + '</span>' : '') +
        '<button class="mini" data-assign-seat="' + esc(p.id) + '"' +
        (!hasFreeSeat ? " disabled" : "") + '>配席</button>' +
        '<button class="mini ghost" data-remove="' + esc(p.id) + '"' + (closed ? " disabled" : "") +
        ' aria-label="' + esc(displayName(p)) + 'を削除">削除</button>';
    }else{
      actions = '<button class="mini' + (p.addons ? "" : " ghost") + '" data-addon="' + esc(p.id) + '" ' +
        (!addonWindowOpen() ? " disabled" : "") +
        ' aria-label="' + esc(displayName(p)) + 'にADD-ON（現在' + esc(p.addons||0) + '回）">ADD-ON' +
        (p.addons ? ' ×' + esc(p.addons) : '') + '</button>' +
        (p.rebuys ? '<span class="tag">REBUY ×' + esc(p.rebuys) + '</span>' : '') +
        '<button class="mini ghost" data-bust="' + esc(p.id) + '"' +
        (p.id === lastOneId ? " disabled" : "") + '>BUST</button>' +
        '<button class="mini ghost" data-remove="' + esc(p.id) + '"' + (closed ? " disabled" : "") +
        ' aria-label="' + esc(displayName(p)) + 'を削除">削除</button>';
    }
    return '<li class="' + (p.busted?"busted":"") + '">' +
      '<span class="no">' + esc(p.no) + '</span>' +
      nameCell + seatTag + actions + '</li>';
  }).join("") + "</ul>";
}

export function bindPlayerControls(){
  /* 参加者: 名前を入れてEnter（または追加ボタン）で1人ずつ追加 */
  /* 追加ボタンを押しても入力欄のフォーカスを外さない。
     外れてから focus() し直すと、iOSでキーボードは開いたまま
     変換候補だけ出て入力欄に入らない状態になるため */
  $("add-name-btn").addEventListener("mousedown", function(e){ e.preventDefault(); });
  $("add-name-btn").addEventListener("click", addPlayerByName);
  $("add-name").addEventListener("compositionstart", function(){ addNameComposing = true; });
  $("add-name").addEventListener("compositionend", function(){ addNameComposing = false; });
  $("add-name").addEventListener("blur", function(){ addNameComposing = false; });
  $("add-name").addEventListener("keydown", function(e){
    /* 日本語入力の変換確定Enterでは追加しない */
    if(e.key === "Enter" && !e.isComposing && e.keyCode !== 229){
      e.preventDefault();
      addPlayerByName();
    }
  });
  $("add-bulk").addEventListener("click", function(){
    addPlayers($("bulk-names").value.split(/\r?\n/));
    $("bulk-names").value = "";
  });
  $("players-list").addEventListener("click", function(e){
    var assignBtn = e.target.closest("[data-assign-seat]");
    if(assignBtn){ seatSinglePlayerRandom(Number(assignBtn.dataset.assignSeat)); return; }
    var addonBtn = e.target.closest("[data-addon]");
    if(addonBtn){ addAddon(Number(addonBtn.dataset.addon)); return; }
    var leaveBtn = e.target.closest("[data-leave-seat]");
    if(leaveBtn){ leaveSeat(Number(leaveBtn.dataset.leaveSeat)); return; }
    var bustBtn = e.target.closest("[data-bust]");
    if(bustBtn){ toggleBust(Number(bustBtn.dataset.bust)); return; }
    var removeBtn = e.target.closest("[data-remove]");
    if(removeBtn){ removePlayer(Number(removeBtn.dataset.remove)); return; }
    var editBtn = e.target.closest("[data-edit-name]");
    if(editBtn){ startEditName(Number(editBtn.dataset.editName)); return; }
    var saveBtn = e.target.closest("[data-save-name]");
    if(saveBtn){
      var input = document.querySelector("[data-name-input]");
      renamePlayer(Number(saveBtn.dataset.saveName), input ? input.value : "");
    }
  });
  /* 保存ボタンは入力欄のフォーカスを奪わずに押せるようにする（blur保存との二重実行防止） */
  $("players-list").addEventListener("mousedown", function(e){
    if(e.target.closest("[data-save-name]")) e.preventDefault();
  });
  /* 編集中: Enter / フォーカスを外すと保存、Escで取り消し */
  $("players-list").addEventListener("keydown", function(e){
    if(!e.target.matches("[data-name-input]")) return;
    /* 日本語入力の変換確定Enterでは保存しない */
    if(e.key === "Enter" && !e.isComposing && e.keyCode !== 229){ e.target.blur(); }
    else if(e.key === "Escape"){
      editingId = null;
      renderAll();
    }
  });
  $("players-list").addEventListener("focusout", function(e){
    if(!e.target.matches("[data-name-input]")) return;
    var id = Number(e.target.dataset.nameInput);
    /* Escで閉じた後や保存ボタン経由の二重実行を避ける */
    if(editingId !== id) return;
    renamePlayer(id, e.target.value);
  });
  /* NO MORE ENTRY は2回押しで確定。取り消しも同じ */
  $("no-more-entry").addEventListener("click", function(){
    if(entryClosed() || !alivePlayers().length) return;
    if(!noMoreArmed){
      noMoreArmed = true;
      clearTimeout(noMoreArmTimer);
      noMoreArmTimer = setTimeout(function(){ noMoreArmed = false; renderEntryClose(); }, 4000);
      renderEntryClose();
      toast("締め切ると追加・REBUYができなくなります。よければもう一度押してください");
      return;
    }
    disarmEntryClose();
    closeEntries();
  });
  $("cancel-no-more-entry").addEventListener("click", function(){
    if(!entryClosed()) return;
    if(!cancelCloseArmed){
      cancelCloseArmed = true;
      clearTimeout(cancelCloseArmTimer);
      cancelCloseArmTimer = setTimeout(function(){
        cancelCloseArmed = false; renderEntryClose();
      }, 4000);
      renderEntryClose();
      return;
    }
    disarmEntryClose();
    cancelCloseEntries();
  });
  $("clear-players").addEventListener("click", function(){
    armButton(this, "全員削除", function(){
      state.players = []; state.tables = []; state.noMoreEntry = null;
      state.finishOrder = []; state.timer.addons = 0; disarmEntryClose();
      state.nextNo = 1; editingId = null; closeNewTablePanel();
      syncAutoCounts(); save(); renderAll();
      toast("参加者を全員削除しました");
    });
  });
}
