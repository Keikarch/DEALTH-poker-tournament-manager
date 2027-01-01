/* 大会の状態と、端末への保存・読み込み */
import {$, isPlainObject, toast} from "./util.js?v=4";
import {formatDroppedSummary, parseTournamentState} from "./state-parse.js?v=4";
import {persistStoredTemplates, readStoredTemplates} from "./template-store.js?v=4";
import {
  IS_CHILD, editorFromSaved, presetSavedStructure, scheduleChildPublish, scheduleCloudSave,
  timerDefaultState
} from "./app.js?v=4";

export var STORAGE_KEY = "poker-tournament-v1";
export var BROKEN_KEY_PREFIX = "poker-tournament-v1-broken-";
export var loadRecovery = null;
export var storageWriteBlocked = false;

export function defaultState(){
  return {
    tournamentName: "",
    tournamentNameManual: false,
    players: [],              // {id, no, name, busted, rebuys, busts} nameが空なら通し番号(no)が名前代わり
    nextNo: 1,                // 次に付ける通し番号（削除しても再利用しない）
    seatsPerTable: 9,
    tables: [],               // [[{playerId, seat}], ...] テーブルごとの席
    payout: {
      pool: 0,                  // 賞金総額（直接入力）
      paidPlaces: 3, paidManual: false,
      roundUnit: 100,
      percents: [], percentsManual: false
    },
    /* 名前付きで保存したストラクチャー（編集はストラクチャータブのみ）。
       levels はタイマーと同じ [分, SB, BB, Ante, ブレイクなら1] 形式 */
    savedStructures: [presetSavedStructure()],
    /* 大会のテンプレート（ストラクチャー・席数・賞金設定のみ。参加者・席・順位は含めない） */
    savedTemplates: [],
    /* 編集中の下書き。保存するまで保存済み・タイマーには反映されない */
    structureEditor: null,    // 起動時に保存済みから作る
    noMoreEntry: null,        // 締切時の残り {aliveIds, preBustedIds, entries}
    finishOrder: [],          // 締切後に飛んだ順（最下位から）playerId。最後の1人は自動で1位
    timer: timerDefaultState()  // 統合タイマー（単体タイマーの状態形式）
  };
}
export function freshDefaultState(){
  var fresh = defaultState();
  fresh.structureEditor = editorFromSaved(fresh.savedStructures[0], 0, false);
  fresh.timer.appliedStructureId = fresh.savedStructures[0].id;
  fresh.timer.appliedStructureName = fresh.savedStructures[0].name;
  fresh.savedTemplates = readStoredTemplates();
  return fresh;
}

export function brokenBackupTimestamp(){
  var d = new Date();
  function pad(n){ return n < 10 ? "0" + n : String(n); }
  return d.getFullYear() + pad(d.getMonth()+1) + pad(d.getDate()) + "-" +
    pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}
/* 壊れた元データを poker-tournament-v1-broken-<日時> として退避する。
   すでに同じ内容の控えがあればそのキーを再利用し、リロードのたびに増やさない。 */
function backupBrokenData(rawText){
  if(typeof rawText !== "string" || !rawText.length){
    return {saved:true, key:""};
  }
  try{
    var existingKeys = [];
    for(var i=0; i<localStorage.length; i++){
      var k = localStorage.key(i);
      if(k && k.indexOf(BROKEN_KEY_PREFIX) === 0){
        if(localStorage.getItem(k) === rawText){
          return {saved:true, key:k};
        }
        existingKeys.push(k);
      }
    }
    var key = BROKEN_KEY_PREFIX + brokenBackupTimestamp();
    if(localStorage.getItem(key) !== null){
      key += "-" + Math.random().toString(36).slice(2, 6);
    }
    try{
      localStorage.setItem(key, rawText);
      return {saved:true, key:key};
    }catch(quotaErr){
      /* 容量不足のときだけ最も古い控えを整理して1回だけ再試行する */
      existingKeys.sort();
      while(existingKeys.length > 2){
        localStorage.removeItem(existingKeys.shift());
      }
      localStorage.setItem(key, rawText);
      return {saved:true, key:key};
    }
  }catch(e){
    console.error("[DEALTH storage] Failed to persist broken backup", e);
    return {saved:false, key:""};
  }
}

/* 起動時に main.js が initState() で読み込む。ほかのファイルからは代入できないので replaceState() を使う */
export var state = null;
export function initState(){
  state = load();
  resetNextId();
}
export function replaceState(next){ state = next; }

export function load(){
  var raw = null;
  try{
    raw = localStorage.getItem(STORAGE_KEY);
  }catch(e){
    return freshDefaultState();
  }
  if(!raw){
    loadRecovery = null;
    storageWriteBlocked = false;
    return freshDefaultState();
  }
  var res = parseTournamentState(raw);
  if(!res.ok){
    var fatalBackup = backupBrokenData(raw);
    loadRecovery = {
      fatal: true,
      partial: false,
      rawText: raw,
      backupKey: fatalBackup.key,
      backupSaved: fatalBackup.saved,
      dropped: res.dropped,
      error: res.error
    };
    /* 空の初期状態で端末・クラウド・子タイマーを上書きしないよう保存と送信を止める */
    storageWriteBlocked = true;
    console.error("[DEALTH storage] Failed to load tournament data; writes blocked", res.error);
    return freshDefaultState();
  }
  if(res.partial){
    var partialBackup = backupBrokenData(raw);
    loadRecovery = {
      fatal: false,
      partial: true,
      rawText: raw,
      backupKey: partialBackup.key,
      backupSaved: partialBackup.saved,
      dropped: res.dropped,
      error: ""
    };
    /* 控えを残し終わるまでは保存と送信を止める */
    storageWriteBlocked = !partialBackup.saved;
    console.warn("[DEALTH storage] Partially recovered tournament data; excluded:", res.dropped);
    return res.state;
  }
  loadRecovery = null;
  storageWriteBlocked = false;
  return res.state;
}
export function clearLoadRecoveryLock(){
  loadRecovery = null;
  storageWriteBlocked = false;
  renderLoadRecoveryBanner();
}
export function renderLoadRecoveryBanner(){
  var banner = $("data-recovery-banner");
  if(!banner) return;
  if(!loadRecovery || IS_CHILD){
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  var titleEl = $("recovery-banner-title");
  var detailEl = $("recovery-banner-detail");
  var contBtn = $("recovery-continue");
  if(loadRecovery.fatal){
    titleEl.textContent = "保存データを読み込めませんでした（上書き防止のため自動保存を停止中）";
    var backupNote = loadRecovery.backupSaved
      ? "元のデータはこのブラウザ内（" + loadRecovery.backupKey + "）に退避済みです。"
      : "ブラウザの容量制限等で控えを保存できていないため、先に「元のデータをファイルに書き出す」を実行してください。";
    detailEl.textContent = (loadRecovery.error || "保存データの形式が壊れています") + "。" + backupNote +
      "空の大会で上書きしないよう、端末保存・クラウド同期・子タイマー送信を止めています。下のボタンから選んでください。";
    if(contBtn) contBtn.hidden = true;
  }else{
    titleEl.textContent = "壊れていた一部の項目を除いて大会データを復元しました";
    var summary = formatDroppedSummary(loadRecovery.dropped);
    var pNote = loadRecovery.backupSaved
      ? "元のデータは控え（" + loadRecovery.backupKey + "）として残しています。"
      : "控えの保存に失敗したため、自動保存を一時停止しています。必要に応じて元のデータをファイルに書き出してください。";
    detailEl.textContent = "除外した項目: " + summary + "。残りの参加者・席・タイマー・ストラクチャーは復元されています。" + pNote;
    if(contBtn) contBtn.hidden = false;
  }
}
export function downloadBrokenRawData(){
  if(!loadRecovery || !loadRecovery.rawText){
    toast("書き出せる元データがありません");
    return;
  }
  try{
    var blob = new Blob([loadRecovery.rawText], {type:"application/octet-stream"});
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "dealth-broken-data-" + brokenBackupTimestamp() + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
    loadRecovery.exported = true;
    toast("元のデータをファイルに書き出しました");
  }catch(e){
    toast("ファイルの書き出しに失敗しました");
  }
}
export var LOCAL_META_KEY="dealth-local-meta-v1";
function readLocalMeta(){
  try{
    var meta=JSON.parse(localStorage.getItem(LOCAL_META_KEY)||"null");
    return isPlainObject(meta)?meta:{};
  }catch(e){return {};}
}
export function readLocalUpdatedAt(){
  var meta=readLocalMeta();
  return typeof meta.updatedAt==="string"?meta.updatedAt:"";
}
export function readLastCloudUpdatedAt(){
  var meta=readLocalMeta();
  return typeof meta.lastCloudUpdatedAt==="string"?meta.lastCloudUpdatedAt:"";
}
export function writeLocalUpdatedAt(iso,cloudSyncedIso){
  try{
    var prev=readLocalMeta();
    var next={
      updatedAt:iso||new Date().toISOString(),
      lastCloudUpdatedAt:cloudSyncedIso!==undefined?(cloudSyncedIso||""):(prev.lastCloudUpdatedAt||"")
    };
    localStorage.setItem(LOCAL_META_KEY,JSON.stringify(next));
  }catch(e){}
}
export function save(){
  if(storageWriteBlocked) return false;
  try{
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    persistStoredTemplates(state.savedTemplates);
    writeLocalUpdatedAt();
  }catch(e){}
  scheduleCloudSave();
  scheduleChildPublish();
  return true;
}
/* キーの並び順（Postgres jsonb の並び替え）に左右されない正規化文字列で比べる */
function sortKeysDeep(value){
  if(Array.isArray(value))return value.map(sortKeysDeep);
  if(isPlainObject(value)){
    var out={};
    Object.keys(value).sort().forEach(function(k){
      if(value[k]!==undefined)out[k]=sortKeysDeep(value[k]);
    });
    return out;
  }
  return value;
}
function canonicalState(value){
  try{return JSON.stringify(sortKeysDeep(value));}catch(e){return "";}
}
export function statesEquivalent(a,b){
  var ca=canonicalState(a),cb=canonicalState(b);
  if(ca&&ca===cb)return true;
  var pa=parseTournamentState(a),pb=parseTournamentState(b);
  if(pa.ok&&!pa.partial&&pb.ok&&!pb.partial){
    return canonicalState(pa.state)===canonicalState(pb.state);
  }
  return false;
}
export function currentLocalState(){
  try{return JSON.parse(localStorage.getItem(STORAGE_KEY)||"null");}catch(e){return null;}
}

var nextId = 1;
export function resetNextId(){
  nextId = 1;
  state.players.forEach(function(p){ if(p.id >= nextId) nextId = p.id + 1; });
}
export function takeNextId(){ return nextId++; }
