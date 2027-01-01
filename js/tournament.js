/* 参加者数・順位・大会名などの集計 */
import {state} from "./state.js?v=4";
import {refreshPayoutPercents} from "./payout.js?v=4";
import {timerEffective} from "./app.js?v=4";

export function structureNameOfState(targetState){
  var st=targetState||state;
  var t=(st&&st.timer)||{};
  var applied=null;
  if(t.appliedStructureId&&Array.isArray(st&&st.savedStructures)){
    st.savedStructures.forEach(function(sv){if(sv&&sv.id===t.appliedStructureId)applied=sv;});
  }
  return String((applied&&applied.name)||t.appliedStructureName||t.name||"").trim();
}
export function playerById(id){
  for(var i=0;i<state.players.length;i++) if(state.players[i].id === id) return state.players[i];
  return null;
}
export function alivePlayers(){ return state.players.filter(function(p){ return !p.busted; }); }
/* エントリー総数 = 登録人数 + REBUY回数（タイマーのENTRIESと同じ分母） */
export function entriesCount(){
  return state.players.reduce(function(sum,p){ return sum + 1 + (p.rebuys||0); }, 0);
}
export function bustsCount(){
  return state.players.reduce(function(sum,p){ return sum + (p.busts||0); }, 0);
}
/* ADD-ON合計 = 各参加者の回数の合計。
   timer.addons は旧形式（タイマータブで数だけ増減していた頃）の
   誰の分か分からない分で、合計チップが変わらないよう足し込む */
export function addonsCount(){
  return (state.timer.addons||0) +
    state.players.reduce(function(sum,p){ return sum + (p.addons||0); }, 0);
}
/* アドオン受付レベル。0は制限なし、1以上は指定レベル終了まで。 */
export function addonWindowOpen(){
  var until = Number(state.timer.addonUntil)||0;
  if(until <= 0) return true;
  var eff = timerEffective(Date.now());
  var playLevel = 0;
  for(var i=0;i<=eff.idx;i++){
    if(state.timer.levels[i] && state.timer.levels[i][4] !== 1) playLevel++;
  }
  return playLevel <= until;
}
/* ---- NO MORE ENTRY と下位からの順位記録 ---- */
export function entryClosed(){ return !!state.noMoreEntry; }
/* 締切時に残っていた人のうち、まだ順位が付いていない人 */
export function unrecordedIds(){
  if(!state.noMoreEntry) return [];
  var recorded = {};
  state.finishOrder.forEach(function(id){ recorded[id] = true; });
  return state.noMoreEntry.aliveIds.filter(function(id){ return !recorded[id]; });
}
/* 最後の1人はタップ不要で自動的に1位 */
export function winnerId(){
  var left = unrecordedIds();
  return entryClosed() && left.length === 1 ? left[0] : null;
}
/* 次にタップした人の順位（締切時の残り人数が最下位） */
export function nextPlace(){
  return state.noMoreEntry
    ? state.noMoreEntry.aliveIds.length - state.finishOrder.length : 0;
}
/* 記録済みの順位を1位から順に [{place, id}]。優勝が決まれば1位も含む */
export function recordedPlaces(){
  if(!entryClosed()) return [];
  var aliveN = state.noMoreEntry.aliveIds.length;
  var rows = state.finishOrder.map(function(id, i){
    return {place: aliveN - i, id: id};
  });
  var w = winnerId();
  if(w != null) rows.push({place: 1, id: w});
  return rows.sort(function(a, b){ return a.place - b.place; });
}
/* 表示名: 名前が付いていれば名前、なければ通し番号 */
export function displayName(p){ return p.name && p.name.trim() ? p.name : String(p.no); }
/* 手入力されていない人数欄は参加者数に自動で追随させる */
export function syncAutoCounts(){
  var n = entriesCount();
  if(state.structureEditor && !state.structureEditor.gen.playersManual)
    state.structureEditor.gen.playerCount = n;
  refreshPayoutPercents();
}
export function savedById(id){
  var found = null;
  (state.savedStructures || []).forEach(function(sv){ if(sv.id === id) found = sv; });
  return found;
}
export function activeTournamentName(targetState){
  var st = targetState || state;
  var manual = String((st && st.tournamentName) || "").trim();
  if(manual) return manual;
  return structureNameOfState(st) || "ポーカートーナメント";
}
