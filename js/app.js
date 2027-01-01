"use strict";
/* ================================================================
   DEALTH ポーカートーナメント運営（MVP）
   参加者 / 席決め / ペイアウト / ストラクチャー / 結果
   状態は localStorage に保存し、リロードしても続きから使える。
   ================================================================ */

var STORAGE_KEY = "poker-tournament-v1";
var BROKEN_KEY_PREFIX = "poker-tournament-v1-broken-";
var SYNC_KEY = "poker-tournament-sync-v1";
var TEMPLATES_KEY = "dealth-tournament-templates-v1";
var loadRecovery = null;
var storageWriteBlocked = false;

/* ---------- 状態 ---------- */
function defaultState(){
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
function freshDefaultState(){
  var fresh = defaultState();
  fresh.structureEditor = editorFromSaved(fresh.savedStructures[0], 0, false);
  fresh.timer.appliedStructureId = fresh.savedStructures[0].id;
  fresh.timer.appliedStructureName = fresh.savedStructures[0].name;
  fresh.savedTemplates = readStoredTemplates();
  return fresh;
}
function isPlainObject(v){
  return !!v && typeof v === "object" && !Array.isArray(v);
}
/* 保存データの数値欄は、画面に出す前に必ず数値へそろえる */
function wholeNumber(value, min, fallback){
  var n = Number(value);
  return Number.isSafeInteger(n) && n >= min ? n : fallback;
}
function normalizePlayerIds(players){
  var used = {}, next = 1;
  players.forEach(function(p){
    p.id = wholeNumber(p.id, 1, 0);
    if(used[p.id]) p.id = 0;
    if(p.id){ used[p.id] = true; next = Math.max(next, p.id + 1); }
  });
  players.forEach(function(p){ if(!p.id) p.id = next++; });
}
function emptyDroppedCounts(){
  return {players:0, seats:0, structures:0, levels:0, other:0};
}
function totalDroppedCount(d){
  return (d.players||0) + (d.seats||0) + (d.structures||0) + (d.levels||0) + (d.other||0);
}
function formatDroppedSummary(d){
  var parts = [];
  if(d.players) parts.push("参加者 " + d.players + "件");
  if(d.seats) parts.push("席・テーブル " + d.seats + "件");
  if(d.structures) parts.push("ストラクチャー " + d.structures + "件");
  if(d.levels) parts.push("レベル " + d.levels + "件");
  if(d.other) parts.push("その他設定 " + d.other + "件");
  return parts.join("、");
}
function salvageTimerLevels(rawLevels, allowZeroMin, dropped){
  if(!Array.isArray(rawLevels)){
    if(rawLevels !== undefined && dropped) dropped.levels++;
    return [];
  }
  var out = [];
  rawLevels.forEach(function(l){
    if(!Array.isArray(l) || l.length < 4){
      if(dropped) dropped.levels++;
      return;
    }
    var mins = Number(l[0]);
    if(!Number.isFinite(mins) || (allowZeroMin ? mins < 0 : mins <= 0)){
      if(dropped) dropped.levels++;
      return;
    }
    if(l[4] === 1){
      out.push([mins, 0, 0, 0, 1]);
    }else{
      var sb = Number(l[1]), bb = Number(l[2]), ante = Number(l[3]);
      if(!Number.isFinite(sb) || sb < 0 || !Number.isFinite(bb) || bb < 0 || !Number.isFinite(ante) || ante < 0){
        if(dropped) dropped.levels++;
        return;
      }
      out.push([mins, sb, bb, ante, 0]);
    }
  });
  return out;
}
function normalizeGenObject(rawGen){
  var base = defaultGenParams();
  if(!isPlainObject(rawGen)) return base;
  return {
    levelMin: Number(rawGen.levelMin) >= 1 ? Number(rawGen.levelMin) : base.levelMin,
    targetHours: Number(rawGen.targetHours) > 0 ? Number(rawGen.targetHours) : base.targetHours,
    breakEvery: Number(rawGen.breakEvery) >= 1 ? Number(rawGen.breakEvery) : base.breakEvery,
    breakMin: rawGen.breakMin != null && Number.isFinite(Number(rawGen.breakMin)) && Number(rawGen.breakMin) >= 0
      ? Number(rawGen.breakMin) : base.breakMin,
    startBB: Number(rawGen.startBB) >= 10 ? Math.min(1000, Math.round(Number(rawGen.startBB))) : base.startBB,
    minChip: Number(rawGen.minChip) >= 1 ? Math.round(Number(rawGen.minChip)) : base.minChip
  };
}
function newTemplateId(list){
  var used = {};
  (list || []).forEach(function(tp){ if(tp && tp.id) used[tp.id] = true; });
  var id;
  do{
    id = "tpl-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  }while(used[id]);
  return id;
}
function uniqueTemplateName(list, baseName){
  var base = String(baseName || "").trim().slice(0, 60) || "テンプレート";
  var names = {};
  (list || []).forEach(function(tp){ if(tp && tp.name) names[tp.name] = true; });
  if(!names[base]) return base;
  var n = 2;
  while(names[(base.slice(0, 54) + " " + n)]) n++;
  return base.slice(0, 54) + " " + n;
}
function salvageTemplateList(rawList, dropped){
  if(rawList === undefined) return [];
  if(!Array.isArray(rawList)){
    if(dropped) dropped.other++;
    return [];
  }
  var clean = [], usedIds = {};
  rawList.forEach(function(tp){
    if(!isPlainObject(tp) || !isPlainObject(tp.structure) || !Array.isArray(tp.structure.levels)){
      if(dropped) dropped.other++;
      return;
    }
    var tpLevels = salvageTimerLevels(tp.structure.levels, false, dropped);
    if(!tpLevels.length){
      if(dropped) dropped.other++;
      return;
    }
    var tid = (typeof tp.id === "string" && tp.id.trim() && !usedIds[tp.id.trim()])
      ? tp.id.trim() : newTemplateId(clean);
    usedIds[tid] = true;
    var tname = (typeof tp.name === "string" && tp.name.trim())
      ? tp.name.trim().slice(0, 60) : uniqueTemplateName(clean, "テンプレート");
    var rawSt = tp.structure;
    var rawPo = isPlainObject(tp.payout) ? tp.payout : {};
    var paidPlaces = Math.min(50, Math.max(1, Math.round(Number(rawPo.paidPlaces) || 3)));
    var paidManual = typeof rawPo.paidManual === "boolean" ? rawPo.paidManual : false;
    var roundUnit = [1,10,100,500,1000].indexOf(Number(rawPo.roundUnit)) >= 0 ? Number(rawPo.roundUnit) : 100;
    var percentsManual = typeof rawPo.percentsManual === "boolean" ? rawPo.percentsManual : false;
    var percents = [];
    if(Array.isArray(rawPo.percents)){
      percents = rawPo.percents.map(function(x){
        var n = Number(x);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      });
    }
    clean.push({
      id: tid,
      name: tname,
      seatsPerTable: Math.min(10, Math.max(2, Math.round(Number(tp.seatsPerTable) || 9))),
      structure: {
        name: (typeof rawSt.name === "string" && rawSt.name.trim()) ? rawSt.name.trim() : "ストラクチャー",
        stack: wholeNumber(rawSt.stack, 0, 300),
        addonChips: wholeNumber(rawSt.addonChips, 0, 0),
        addonUntil: wholeNumber(rawSt.addonUntil, 0, 0),
        gen: normalizeGenObject(rawSt.gen),
        levels: tpLevels
      },
      payout: {
        pool: Number.isFinite(Number(rawPo.pool)) ? Math.max(0, Math.round(Number(rawPo.pool))) : 0,
        paidPlaces: paidPlaces,
        paidManual: paidManual,
        roundUnit: roundUnit,
        percents: percents,
        percentsManual: percentsManual
      }
    });
  });
  return clean;
}
function readStoredTemplates(){
  try{
    var raw = localStorage.getItem(TEMPLATES_KEY);
    if(!raw) return [];
    var parsed = JSON.parse(raw);
    return salvageTemplateList(parsed, null);
  }catch(e){ return []; }
}
function persistStoredTemplates(list){
  try{
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(Array.isArray(list) ? list : []));
  }catch(e){}
}
function mergeSavedTemplates(primaryList, extraList){
  var base = salvageTemplateList(Array.isArray(primaryList) ? JSON.parse(JSON.stringify(primaryList)) : [], null);
  var seenIds = {}, seenNames = {};
  base.forEach(function(tp){ seenIds[tp.id] = true; seenNames[tp.name] = true; });
  salvageTemplateList(Array.isArray(extraList) ? JSON.parse(JSON.stringify(extraList)) : [], null).forEach(function(tp){
    if(seenIds[tp.id]) return;
    var copy = JSON.parse(JSON.stringify(tp));
    if(seenNames[copy.name]) copy.name = uniqueTemplateName(base, copy.name);
    seenIds[copy.id] = true;
    seenNames[copy.name] = true;
    base.push(copy);
  });
  return base;
}
/* 参加者・席・ストラクチャー・レベルを1件ずつ確かめ、壊れた項目だけを除いて復元する */
function parseTournamentState(rawInput, options){
  var opts = options || {};
  var dropped = emptyDroppedCounts();
  var src;
  if(typeof rawInput === "string"){
    try{
      src = JSON.parse(rawInput);
    }catch(e){
      return {ok:false, state:null, partial:false, dropped:dropped, error:"保存データをJSONとして読み込めませんでした"};
    }
  }else{
    try{
      src = JSON.parse(JSON.stringify(rawInput));
    }catch(e){
      return {ok:false, state:null, partial:false, dropped:dropped, error:"保存データを読み込めませんでした"};
    }
  }
  if(!isPlainObject(src)){
    return {ok:false, state:null, partial:false, dropped:dropped, error:"保存データの形式が不正です"};
  }
  if(opts.requireTournamentShape){
    var hasPlayers = Array.isArray(src.players);
    var hasTimerLevels = isPlainObject(src.timer) && Array.isArray(src.timer.levels) && src.timer.levels.length > 0;
    var hasLegacyLevels = isPlainObject(src.structure) && Array.isArray(src.structure.levels) && src.structure.levels.length > 0;
    if(!hasPlayers || (!hasTimerLevels && !hasLegacyLevels)){
      return {ok:false, state:null, partial:false, dropped:dropped, error:"大会データの必須項目が見つかりません"};
    }
  }
  try{
    var base = defaultState();
    var parsed = defaultState();

    /* 大会名 */
    if(src.tournamentName !== undefined && typeof src.tournamentName !== "string"){
      dropped.other++;
    }else if(typeof src.tournamentName === "string"){
      parsed.tournamentName = src.tournamentName;
    }
    if(typeof src.tournamentNameManual === "boolean"){
      parsed.tournamentNameManual = src.tournamentNameManual;
    }

    /* 1テーブルの席数 */
    if(src.seatsPerTable !== undefined && (!Number.isFinite(Number(src.seatsPerTable)) || Number(src.seatsPerTable) < 2)){
      dropped.other++;
    }
    parsed.seatsPerTable = Math.min(10, Math.max(2, Math.round(Number(src.seatsPerTable)||9)));

    /* 参加者: 1人ずつ検証して壊れた要素だけ除外 */
    var cleanPlayers = [];
    if(src.players !== undefined && !Array.isArray(src.players)){
      dropped.other++;
    }else if(Array.isArray(src.players)){
      src.players.forEach(function(p){
        if(!isPlainObject(p)){ dropped.players++; return; }
        cleanPlayers.push({
          id: p.id,
          no: p.no,
          name: typeof p.name === "string" ? p.name : "",
          rebuys: wholeNumber(p.rebuys, 0, 0),
          addons: wholeNumber(p.addons, 0, 0),
          busts: wholeNumber(p.busts, 0, 0) || (p.busted ? 1 : 0),
          busted: !!p.busted
        });
      });
    }
    normalizePlayerIds(cleanPlayers);
    var maxNo = 0;
    cleanPlayers.forEach(function(p, i){
      p.no = wholeNumber(p.no, 1, i + 1);
      if(p.no > maxNo) maxNo = p.no;
      if(p.name.trim() === String(p.no)) p.name = "";
    });
    parsed.players = cleanPlayers;
    parsed.nextNo = wholeNumber(src.nextNo, 1, 0);
    if(!parsed.nextNo || parsed.nextNo <= maxNo) parsed.nextNo = maxNo + 1;

    /* 席決め: テーブル・席を1件ずつ検証（存在しない参加者や重複席は除外） */
    var knownPlayer = {}, seatedPlayer = {}, cleanTables = [];
    parsed.players.forEach(function(p){ knownPlayer[p.id] = true; });
    if(src.tables !== undefined && !Array.isArray(src.tables)){
      dropped.seats++;
    }else if(Array.isArray(src.tables)){
      src.tables.forEach(function(table){
        if(!Array.isArray(table)){ dropped.seats++; return; }
        var usedSeats = {}, cleanTable = [];
        table.forEach(function(s){
          if(!isPlainObject(s)){ dropped.seats++; return; }
          var pid = wholeNumber(s.playerId, 1, 0);
          var seatNo = wholeNumber(s.seat, 1, 0);
          if(!knownPlayer[pid] || !seatNo || seatNo > 10 || seatedPlayer[pid] || usedSeats[seatNo]){
            dropped.seats++;
            return;
          }
          seatedPlayer[pid] = true;
          usedSeats[seatNo] = true;
          cleanTable.push({playerId: pid, seat: seatNo});
        });
        cleanTables.push(cleanTable);
      });
    }
    parsed.tables = cleanTables;

    /* ペイアウト */
    if(src.payout !== undefined && !isPlainObject(src.payout)){
      dropped.other++;
    }else if(isPlainObject(src.payout)){
      var rawPo = src.payout;
      var poolVal = rawPo.pool;
      if(poolVal === undefined){
        poolVal = (rawPo.poolOverride !== "" && rawPo.poolOverride != null && !isNaN(Number(rawPo.poolOverride)))
          ? Math.max(0, Number(rawPo.poolOverride))
          : Math.max(0, (Number(rawPo.entries)||0) * (Number(rawPo.fee)||0));
      }
      parsed.payout = {
        pool: Number.isFinite(Number(poolVal)) ? Math.max(0, Number(poolVal)) : 0,
        paidPlaces: Math.max(1, Math.round(Number(rawPo.paidPlaces)||base.payout.paidPlaces)),
        paidManual: typeof rawPo.paidManual === "boolean" ? rawPo.paidManual : false,
        roundUnit: Math.max(1, Math.round(Number(rawPo.roundUnit)||base.payout.roundUnit)),
        percents: Array.isArray(rawPo.percents) ? rawPo.percents.map(function(pct){
          var n = Number(pct);
          if(!Number.isFinite(n)){ dropped.other++; return 0; }
          return n;
        }) : [],
        percentsManual: typeof rawPo.percentsManual === "boolean" ? rawPo.percentsManual : false
      };
      if(rawPo.percents !== undefined && !Array.isArray(rawPo.percents)) dropped.other++;
    }

    /* 旧 structure / タイマー */
    var legacyStructure = null;
    if(src.structure !== undefined && src.structure !== null){
      if(isPlainObject(src.structure)) legacyStructure = src.structure;
      else dropped.other++;
    }
    var baseTimer = base.timer;
    var rawTimer = null;
    if(src.timer !== undefined && src.timer !== null){
      if(isPlainObject(src.timer)) rawTimer = src.timer;
      else dropped.other++;
    }
    var timerLevels = [];
    if(rawTimer && rawTimer.levels !== undefined){
      timerLevels = salvageTimerLevels(rawTimer.levels, false, dropped);
    }else if(legacyStructure && Array.isArray(legacyStructure.levels) && legacyStructure.levels.length){
      timerLevels = salvageTimerLevels(structureLevelsToTimer(legacyStructure), false, dropped);
    }
    if(!timerLevels.length){
      timerLevels = timerPresetLevels();
    }
    var tSrc = rawTimer || timerDefaultState();
    if(!rawTimer && legacyStructure && legacyStructure.stack){
      tSrc.stack = legacyStructure.stack;
    }
    var tName = typeof tSrc.name === "string" ? tSrc.name : baseTimer.name;
    if(tName === "BPT 2027 WINTER — MAIN EVENT") tName = "例";
    parsed.timer = {
      name: tName,
      stack: wholeNumber(tSrc.stack, 0, wholeNumber(baseTimer.stack, 0, 300)),
      addonChips: wholeNumber(tSrc.addonChips, 0, wholeNumber(baseTimer.addonChips, 0, 300)),
      addonUntil: wholeNumber(tSrc.addonUntil, 0, wholeNumber(baseTimer.addonUntil, 0, 12)),
      addons: wholeNumber(tSrc.addons, 0, 0),
      levels: timerLevels,
      lv: Math.min(Math.max(0, Math.floor(Number(tSrc.lv)||0)), timerLevels.length - 1),
      running: !!tSrc.running,
      endsAt: (typeof tSrc.endsAt === "number" && Number.isFinite(tSrc.endsAt)) ? tSrc.endsAt : null,
      remainMs: (typeof tSrc.remainMs === "number" && Number.isFinite(tSrc.remainMs)) ? tSrc.remainMs : null,
      appliedStructureId: typeof tSrc.appliedStructureId === "string" && tSrc.appliedStructureId ? tSrc.appliedStructureId : null,
      appliedStructureName: typeof tSrc.appliedStructureName === "string" ? tSrc.appliedStructureName : "",
      scheduledStartAt: (typeof tSrc.scheduledStartAt === "number" && Number.isFinite(tSrc.scheduledStartAt) && tSrc.scheduledStartAt > 0) ? tSrc.scheduledStartAt : null,
      autoStart: !!tSrc.autoStart,
      chips: normalizeChips(tSrc.chips)
    };

    /* 保存済みストラクチャー: 1件ずつ検証して壊れた要素だけ除外 */
    var cleanSaved = [], usedStructIds = {};
    if(src.savedStructures !== undefined && !Array.isArray(src.savedStructures)){
      dropped.structures++;
    }else if(Array.isArray(src.savedStructures)){
      src.savedStructures.forEach(function(sv){
        if(!isPlainObject(sv) || !Array.isArray(sv.levels)){
          dropped.structures++;
          return;
        }
        var svLevels = salvageTimerLevels(sv.levels, false, dropped);
        if(!svLevels.length){
          dropped.structures++;
          return;
        }
        var sid = (typeof sv.id === "string" && sv.id.trim() && !usedStructIds[sv.id.trim()])
          ? sv.id.trim() : newStructureId(cleanSaved);
        usedStructIds[sid] = true;
        var sname = (typeof sv.name === "string" && sv.name.trim())
          ? sv.name.trim() : uniqueStructureName(cleanSaved, "ストラクチャー");
        cleanSaved.push({
          id: sid,
          name: sname,
          stack: wholeNumber(sv.stack, 0, 300),
          addonChips: wholeNumber(sv.addonChips, 0, 0),
          addonUntil: wholeNumber(sv.addonUntil, 0, 0),
          gen: normalizeGenObject(sv.gen),
          chips: normalizeChips(sv.chips),
          levels: svLevels
        });
      });
    }
    if(!cleanSaved.length){
      var genFromLegacy = legacyStructure ? normalizeGenObject(legacyStructure) : defaultGenParams();
      var appliedSaved = {
        id: newStructureId([]),
        name: (parsed.timer.name || "").trim() || "例",
        stack: parsed.timer.stack || 300,
        addonChips: parsed.timer.addonChips || 0,
        addonUntil: parsed.timer.addonUntil || 0,
        gen: genFromLegacy,
        chips: cloneChips(parsed.timer.chips),
        levels: cloneLevels(parsed.timer.levels)
      };
      cleanSaved = [appliedSaved];
      parsed.timer.appliedStructureId = appliedSaved.id;
      parsed.timer.appliedStructureName = appliedSaved.name;
      if(legacyStructure && Array.isArray(legacyStructure.levels) && legacyStructure.levels.length){
        var legacyLevels = salvageTimerLevels(structureLevelsToTimer(legacyStructure), false, null);
        if(legacyLevels.length && JSON.stringify(legacyLevels) !== JSON.stringify(parsed.timer.levels)){
          cleanSaved.push({
            id: newStructureId(cleanSaved),
            name: uniqueStructureName(cleanSaved, "生成したストラクチャー"),
            stack: wholeNumber(legacyStructure.stack, 0, parsed.timer.stack || 300),
            addonChips: parsed.timer.addonChips || 0,
            addonUntil: parsed.timer.addonUntil || 0,
            gen: genFromLegacy,
            levels: legacyLevels
          });
        }
      }
    }
    parsed.savedStructures = cleanSaved;

    /* 適用中ストラクチャーの整合 */
    var appliedExists = false;
    if(parsed.timer.appliedStructureId){
      parsed.savedStructures.forEach(function(sv){
        if(sv.id === parsed.timer.appliedStructureId) appliedExists = true;
      });
    }
    if(!appliedExists){
      var match = null;
      parsed.savedStructures.forEach(function(sv){
        if(!match && JSON.stringify(normalizeLevels(sv.levels)) ===
                     JSON.stringify(normalizeLevels(parsed.timer.levels))) match = sv;
      });
      parsed.timer.appliedStructureId = match ? match.id : null;
      if(match) parsed.timer.appliedStructureName = match.name;
    }

    /* 大会名の整合・旧データ移行:
       旧バージョンでストラクチャー名や初期値("例"等)が自動コピーされていた場合は未入力("")へ戻し、
       独自に入力された大会名だけを保持する */
    var trimmedTName = String(parsed.tournamentName || "").trim();
    if(typeof src.tournamentNameManual === "boolean"){
      parsed.tournamentNameManual = src.tournamentNameManual && !!trimmedTName;
      parsed.tournamentName = parsed.tournamentNameManual ? trimmedTName : "";
    }else{
      var autoNames = {"": true, "例": true, "ポーカートーナメント": true, "BPT 2027 WINTER — MAIN EVENT": true};
      if(parsed.timer.appliedStructureName) autoNames[parsed.timer.appliedStructureName.trim()] = true;
      if(parsed.timer.name) autoNames[parsed.timer.name.trim()] = true;
      parsed.savedStructures.forEach(function(sv){
        if(sv && sv.name) autoNames[sv.name.trim()] = true;
      });
      if(!trimmedTName || autoNames[trimmedTName]){
        parsed.tournamentName = "";
        parsed.tournamentNameManual = false;
      }else{
        parsed.tournamentName = trimmedTName;
        parsed.tournamentNameManual = true;
      }
    }

    /* 編集中のストラクチャー下書き */
    var validEditor = null;
    if(src.structureEditor !== undefined && src.structureEditor !== null){
      if(!isPlainObject(src.structureEditor) || !Array.isArray(src.structureEditor.levels)){
        dropped.other++;
      }else{
        var edLevels = salvageTimerLevels(src.structureEditor.levels, true, dropped);
        if(edLevels.length){
          var rawEd = src.structureEditor;
          var edGen = normalizeGenObject(rawEd.gen);
          validEditor = {
            id: typeof rawEd.id === "string" && rawEd.id ? rawEd.id : null,
            name: typeof rawEd.name === "string" ? rawEd.name : "",
            stack: wholeNumber(rawEd.stack, 0, 300),
            addonChips: wholeNumber(rawEd.addonChips, 0, 0),
            addonUntil: wholeNumber(rawEd.addonUntil, 0, 0),
            gen: {
              playerCount: isPlainObject(rawEd.gen) ? wholeNumber(rawEd.gen.playerCount, 0, 0) : 0,
              playersManual: isPlainObject(rawEd.gen) ? !!rawEd.gen.playersManual : false,
              levelMin: edGen.levelMin,
              targetHours: edGen.targetHours,
              breakEvery: edGen.breakEvery,
              breakMin: edGen.breakMin,
              startBB: edGen.startBB || 150,
              minChip: edGen.minChip || 1
            },
            chips: normalizeChips(rawEd.chips),
            levels: edLevels
          };
        }
      }
    }
    if(!validEditor){
      var startSaved = null;
      parsed.savedStructures.forEach(function(sv){
        if(sv.id === parsed.timer.appliedStructureId) startSaved = sv;
      });
      validEditor = editorFromSaved(startSaved || parsed.savedStructures[0],
        legacyStructure ? wholeNumber(legacyStructure.playerCount, 0, 0) : 0,
        legacyStructure ? !!legacyStructure.playersManual : false);
    }
    parsed.structureEditor = validEditor;

    /* 結果記録の整形 */
    if(src.finishOrder !== undefined && !Array.isArray(src.finishOrder)){
      dropped.other++;
    }
    var rawFinishOrder = Array.isArray(src.finishOrder) ? src.finishOrder : [];
    var validId = {};
    parsed.players.forEach(function(pl){ validId[pl.id] = true; });
    function cleanIds(ids, allowed){
      var seen = {}, out = [];
      (Array.isArray(ids) ? ids : []).forEach(function(id){
        var numId = wholeNumber(id, 1, 0);
        if(numId && validId[numId] && !seen[numId] && (!allowed || allowed[numId])){
          seen[numId] = true; out.push(numId);
        }
      });
      return out;
    }
    if(src.noMoreEntry !== undefined && src.noMoreEntry !== null &&
       (!isPlainObject(src.noMoreEntry) || !Array.isArray(src.noMoreEntry.aliveIds))){
      dropped.other++;
      parsed.noMoreEntry = null;
      parsed.finishOrder = [];
    }else if(isPlainObject(src.noMoreEntry) && Array.isArray(src.noMoreEntry.aliveIds)){
      var aliveIds = cleanIds(src.noMoreEntry.aliveIds);
      var aliveSet = {};
      aliveIds.forEach(function(id){ aliveSet[id] = true; });
      if(src.noMoreEntry.preBustedIds !== undefined && !Array.isArray(src.noMoreEntry.preBustedIds)){
        dropped.other++;
      }
      var preBustedIds = cleanIds(src.noMoreEntry.preBustedIds)
        .filter(function(id){ return !aliveSet[id]; });
      parsed.finishOrder = cleanIds(rawFinishOrder, aliveSet)
        .slice(0, Math.max(0, aliveIds.length - 1));
      if(aliveIds.length){
        parsed.noMoreEntry = {
          aliveIds: aliveIds,
          preBustedIds: preBustedIds,
          entries: wholeNumber(src.noMoreEntry.entries, 0,
            parsed.players.reduce(function(sum, pl){ return sum + 1 + (pl.rebuys||0); }, 0))
        };
      }else{
        parsed.noMoreEntry = null;
        parsed.finishOrder = [];
      }
    }else if(Array.isArray(src.results) && src.results.length &&
             src.results.length === parsed.players.length){
      var legacy = cleanIds(src.results);
      if(legacy.length){
        parsed.noMoreEntry = {
          aliveIds: legacy, preBustedIds: [],
          entries: parsed.players.reduce(function(sum, pl){ return sum + 1 + (pl.rebuys||0); }, 0)
        };
        parsed.finishOrder = legacy.slice(1).reverse();
        parsed.players.forEach(function(pl){ if(pl.id !== legacy[0]) pl.busted = true; });
      }
    }else{
      parsed.noMoreEntry = null;
      parsed.finishOrder = [];
    }

    /* 大会のテンプレート */
    parsed.savedTemplates = salvageTemplateList(src.savedTemplates, dropped);

    var dropTotal = totalDroppedCount(dropped);
    return {ok:true, state:parsed, partial:dropTotal > 0, dropped:dropped, error:""};
  }catch(e){
    console.error("[DEALTH storage] Unexpected parse failure", e);
    return {ok:false, state:null, partial:false, dropped:dropped, error:"保存データの復元中にエラーが発生しました"};
  }
}

/* クラウドや過去の大会から読み込む前に、壊れていないことを確かめる */
function validateExternalTournamentState(candidate){
  var res = parseTournamentState(candidate, {requireTournamentShape:true});
  if(!res.ok) return {ok:false, state:null, error:res.error || "大会データが壊れています"};
  if(res.partial){
    return {
      ok:false,
      state:null,
      error:"大会データの一部が壊れています（" + formatDroppedSummary(res.dropped) + "）"
    };
  }
  return {ok:true, state:res.state, error:""};
}

function brokenBackupTimestamp(){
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

var state = load();

function load(){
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
function clearLoadRecoveryLock(){
  loadRecovery = null;
  storageWriteBlocked = false;
  renderLoadRecoveryBanner();
}
function renderLoadRecoveryBanner(){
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
function downloadBrokenRawData(){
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
var LOCAL_META_KEY="dealth-local-meta-v1";
var cloudPendingOfflineSave=false;
function readLocalMeta(){
  try{
    var meta=JSON.parse(localStorage.getItem(LOCAL_META_KEY)||"null");
    return isPlainObject(meta)?meta:{};
  }catch(e){return {};}
}
function readLocalUpdatedAt(){
  var meta=readLocalMeta();
  return typeof meta.updatedAt==="string"?meta.updatedAt:"";
}
function readLastCloudUpdatedAt(){
  var meta=readLocalMeta();
  return typeof meta.lastCloudUpdatedAt==="string"?meta.lastCloudUpdatedAt:"";
}
function writeLocalUpdatedAt(iso,cloudSyncedIso){
  try{
    var prev=readLocalMeta();
    var next={
      updatedAt:iso||new Date().toISOString(),
      lastCloudUpdatedAt:cloudSyncedIso!==undefined?(cloudSyncedIso||""):(prev.lastCloudUpdatedAt||"")
    };
    localStorage.setItem(LOCAL_META_KEY,JSON.stringify(next));
  }catch(e){}
}
function save(){
  if(storageWriteBlocked) return false;
  try{
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    persistStoredTemplates(state.savedTemplates);
    writeLocalUpdatedAt();
  }catch(e){}
  scheduleCloudSave();
  if(typeof scheduleChildPublish === "function") scheduleChildPublish();
  return true;
}

var CLOUD_TABLE="dealth_tournaments";
var HISTORY_TABLE="dealth_tournament_history";
var HISTORY_KEY="dealth-tournament-history-v1";
var LANDING_KEY="dealth-landing-seen-v1";
var MIGRATION_KEY="dealth-cloud-migration-v1";
var cloudClient=null;
var cloudUser=null;
var checkedCloudUserId=null;
var cloudSaveTimer=null;
var cloudConflictRow=null;
var conflictResolveInFlight=false;
var cloudSaveInFlight=false;
var cloudLoadInFlight=false;
var cloudRetryInFlight=false;
var cloudStatusMode="";
var explicitSignOutInFlight=false;
var authMode="login";

function dealthConfig(){
  return window.DEALTH_SUPABASE_CONFIG || {url:"",anonKey:""};
}
function dealthCloudConfigured(){
  var config=dealthConfig();
  return !!(config.url && config.anonKey && window.supabase);
}
function setCloudStatus(mode,text,detail){
  cloudStatusMode=mode||"";
  var isFailed=mode==="failed";
  var isConflict=mode==="conflict";
  var isActionable=isFailed||isConflict;
  var box=$("cloud-status");
  if(box){
    box.className="cloud-status"+(mode?" "+mode:"");
    box.querySelector("span").textContent=text;
    var baseTitle=detail||text;
    var baseLabel=detail?text+": "+detail:text;
    var suffix=isFailed?"（クリックして再読込）":(isConflict?"（クリックして選択画面を開く）":"");
    box.title=baseTitle+suffix;
    box.setAttribute("aria-label",baseLabel+suffix);
    if(isActionable){
      box.setAttribute("role","button");
      box.tabIndex=0;
    }else{
      box.removeAttribute("role");
      box.removeAttribute("tabindex");
    }
  }
  var detailBox=$("cloud-error-detail");
  if(detailBox){
    if(isFailed&&detail){
      var visibleDetail=detail.length>420?detail.slice(0,417)+"...":detail;
      detailBox.textContent=visibleDetail;
      detailBox.title="クリックしてクラウド再読込";
      detailBox.tabIndex=0;
      detailBox.hidden=false;
    }else{
      detailBox.textContent="";
      detailBox.removeAttribute("title");
      detailBox.removeAttribute("tabindex");
      detailBox.hidden=true;
    }
  }
}
function cloudErrorFields(error){
  var source=error&&typeof error==="object"?error:{message:String(error||"Unknown error")};
  var fields={};
  ["code","message","details","hint"].forEach(function(key){
    if(typeof source[key]!=="string"||!source[key].trim())return;
    fields[key]=source[key]
      .replace(/authorization\s*[:=]\s*bearer\s+[^\s,;]+/ig,"Authorization: Bearer [redacted]")
      .replace(/\b(?:sb_(?:publishable|secret)_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g,"[redacted]")
      .slice(0,300);
  });
  return fields;
}
function cloudErrorDescription(fields){
  return ["code","message","details","hint"].filter(function(key){
    return !!fields[key];
  }).map(function(key){
    return key+": "+fields[key];
  }).join(" / ");
}
function reportCloudError(context,error,statusText){
  var fields=cloudErrorFields(error);
  var description=cloudErrorDescription(fields)||"Unknown error";
  console.error("[DEALTH Supabase] "+context,fields);
  var code=fields.code?" ("+fields.code+")":"";
  setCloudStatus("failed",statusText+code,statusText+": "+description);
  setMigrationStatus(statusText+" / ローカル保存中: "+description.slice(0,180));
  return description;
}
function setMigrationStatus(text){
  var el=$("migration-status");
  if(el)el.textContent=text;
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
function statesEquivalent(a,b){
  var ca=canonicalState(a),cb=canonicalState(b);
  if(ca&&ca===cb)return true;
  var pa=parseTournamentState(a),pb=parseTournamentState(b);
  if(pa.ok&&!pa.partial&&pb.ok&&!pb.partial){
    return canonicalState(pa.state)===canonicalState(pb.state);
  }
  return false;
}
function currentLocalState(){
  try{return JSON.parse(localStorage.getItem(STORAGE_KEY)||"null");}catch(e){return null;}
}
var initialAuthCallback=null;
var authCallbackInProgress=false;
var passwordRecoveryActive=false;
var passwordRecoveryUnfinished=false;
var recoverySubmitInFlight=false;

function captureInitialAuthCallback(){
  var sp=new URLSearchParams(location.search);
  var isChildUrl=sp.has("room");
  var hp=(!isChildUrl&&location.hash)?new URLSearchParams(location.hash.replace(/^#/,"")):new URLSearchParams();
  var error=sp.get("error")||hp.get("error")||"";
  var errorCode=sp.get("error_code")||hp.get("error_code")||"";
  var errorDescription=sp.get("error_description")||hp.get("error_description")||"";
  var code=(!isChildUrl&&sp.get("code"))||"";
  var tokenHash=(!isChildUrl&&sp.get("token_hash"))||"";
  var type=sp.get("type")||hp.get("type")||"";
  var hasError=!!(error||errorCode||errorDescription);
  var hasUrlCallback=!isChildUrl&&!!(hasError||code||tokenHash||type==="recovery");
  return {
    hasError:hasError,
    hasUrlCallback:hasUrlCallback,
    error:error,
    errorCode:errorCode,
    errorDescription:errorDescription,
    code:code,
    tokenHash:tokenHash,
    type:type
  };
}
function stripAuthCallbackParamsFromUrl(){
  try{
    var sp=new URLSearchParams(location.search);
    ["code","token_hash","type","error","error_code","error_description"].forEach(function(k){sp.delete(k);});
    var nextSearch=sp.toString();
    var nextHash=location.hash;
    if(nextHash&&/(?:^|[&#])(?:error|error_code|error_description|access_token|refresh_token|type)=/.test(nextHash)){
      nextHash="";
    }
    var nextUrl=location.pathname+(nextSearch?"?"+nextSearch:"")+nextHash;
    history.replaceState({},document.title,nextUrl);
  }catch(e){}
}
function clearAuthFormInputs(clearEmail){
  if($("auth-password"))$("auth-password").value="";
  if(clearEmail&&$("auth-email"))$("auth-email").value="";
}
function initCloudClient(){
  if(cloudClient)return true;
  if(!dealthCloudConfigured())return false;
  try{
    if(!initialAuthCallback)initialAuthCallback=captureInitialAuthCallback();
    if(initialAuthCallback.hasUrlCallback)authCallbackInProgress=true;
    cloudClient=window.supabase.createClient(dealthConfig().url,dealthConfig().anonKey,{
      auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,
        /* この端末で始めたログインだけをURLから受け付ける */
        flowType:"pkce"}
    });
    cloudClient.auth.onAuthStateChange(function(event,session){
      if(event==="PASSWORD_RECOVERY"){
        authCallbackInProgress=false;
        enterPasswordRecoveryMode(session&&session.user);
        handleLoginState(event);
        return;
      }
      if(event==="SIGNED_OUT"){
        checkedCloudUserId=null;
        clearCloudConflictState();
        clearPasswordRecoveryState();
        clearAuthFormInputs(true);
        /* 別のタブでのログアウトなど、この画面の操作以外でログインが切れた場合も、
           クラウドに保存済みなら端末から消す（ログインし直せば戻せる）。
           保存できていない変更がある間は、大会中のデータを失わないよう残して知らせる */
        if(cloudUser&&!explicitSignOutInFlight){
          if(cloudStatusMode==="saved"&&!cloudSaveInFlight)clearLocalAccountData();
          else toast("ログインが切れました。クラウドに保存できていない変更があるため、この端末のデータは残しています");
        }
        handleLoginState(event);
        return;
      }
      /* トークン自動更新などのイベントでは、クラウドと端末の比較確認を繰り返し出さない */
      if(event==="TOKEN_REFRESHED"||event==="USER_UPDATED"){
        handleLoginState(event);
        return;
      }
      handleLoginState(event);
    });
    return true;
  }catch(e){
    authCallbackInProgress=false;
    setCloudStatus("failed","クラウド設定エラー");
    return false;
  }
}
async function fetchCloudRow(){
  if(!cloudClient||!cloudUser)return null;
  var result=await cloudClient.from(CLOUD_TABLE)
    .select("state,updated_at")
    .eq("user_id",cloudUser.id)
    .maybeSingle();
  if(result.error)throw result.error;
  return result.data||null;
}
async function useCloudRow(row){
  if(!row||!row.state)return false;
  var checked=validateExternalTournamentState(row.state);
  if(!checked.ok){
    reportCloudError("tournament validate",new Error(checked.error),"クラウドデータ破損");
    toast("クラウドの大会データが壊れているため読み込めませんでした（現在の大会はそのままです）");
    return false;
  }
  clearLoadRecoveryLock();
  clearCloudConflictState();
  state=checked.state;
  var syncedIso=row.updated_at||new Date().toISOString();
  try{
    localStorage.setItem(STORAGE_KEY,JSON.stringify(state));
    persistStoredTemplates(state.savedTemplates);
    writeLocalUpdatedAt(syncedIso,syncedIso);
  }catch(e){}
  cloudPendingOfflineSave=false;
  nextId=1;
  state.players.forEach(function(p){if(p.id>=nextId)nextId=p.id+1;});
  editingId=null;
  closeNewTablePanel();
  syncAutoCounts();
  try{localStorage.setItem(MIGRATION_KEY,"cloud");}catch(e){}
  setMigrationStatus("クラウドデータを使用中");
  setCloudStatus("saved","クラウド同期済み");
  renderAll();
  if(typeof scheduleChildPublish==="function")scheduleChildPublish();
  toast("クラウド大会データを読み込みました");
  return true;
}
async function saveCloudNow(showComplete){
  if(storageWriteBlocked){
    if(showComplete)toast("保存データの保護中のため、クラウド保存を停止しています");
    return false;
  }
  if(!cloudClient||!cloudUser){setCloudStatus("",dealthCloudConfigured()?"未ログイン":"ローカル");return false;}
  /* 競合が未解決の間は、手動の「今すぐクラウドに同期」でも確認なしに上書きしない */
  if(cloudConflictRow){
    if(showComplete){
      showAppView("conflict");
      toast("クラウドと端末のデータが異なっています。見比べてどちらを使うか選んでください");
    }
    return false;
  }
  if(navigator.onLine===false){
    cloudPendingOfflineSave=true;
    setCloudStatus("","オフライン（端末保存済み）","通信が戻るとクラウドへ自動同期します");
    if(showComplete)toast("現在オフラインです。この端末には保存済みで、通信が戻ると同期します");
    return false;
  }
  if(cloudSaveInFlight)return false;
  cloudSaveInFlight=true;
  setCloudStatus("saving","クラウド保存中");
  try{
    var nowIso=new Date().toISOString();
    var result=await cloudClient.from(CLOUD_TABLE).upsert({
      user_id:cloudUser.id,
      state:state,
      updated_at:nowIso
    },{onConflict:"user_id"});
    if(result.error)throw result.error;
    cloudPendingOfflineSave=false;
    writeLocalUpdatedAt(nowIso,nowIso);
    try{localStorage.setItem(MIGRATION_KEY,"cloud");}catch(e){}
    setCloudStatus("saved","クラウド保存済み");
    setMigrationStatus("クラウド保存を使用中");
    if(showComplete)toast("クラウドへ同期しました");
    return true;
  }catch(e){
    cloudPendingOfflineSave=true;
    if(navigator.onLine===false){
      setCloudStatus("","オフライン（端末保存済み）","通信が戻るとクラウドへ自動同期します");
    }else{
      reportCloudError("tournament save",e,"クラウド保存失敗");
      toast("クラウド保存に失敗しました。ローカル保存は維持されています");
    }
    return false;
  }finally{
    cloudSaveInFlight=false;
  }
}
function scheduleCloudSave(){
  if(storageWriteBlocked)return;
  if(!cloudClient||!cloudUser)return;
  if(cloudConflictRow||cloudLoadInFlight)return;
  cloudPendingOfflineSave=true;
  if(navigator.onLine===false){
    setCloudStatus("","オフライン（端末保存済み）","通信が戻るとクラウドへ自動同期します");
    return;
  }
  clearTimeout(cloudSaveTimer);
  cloudSaveTimer=setTimeout(function(){saveCloudNow(false);},900);
}

function localTournamentHistory(){
  try{
    var value=JSON.parse(localStorage.getItem(HISTORY_KEY)||"[]");
    return Array.isArray(value)?value:[];
  }catch(e){return [];}
}
function persistLocalTournamentHistory(list){
  try{
    localStorage.setItem(HISTORY_KEY,JSON.stringify(list));
    return true;
  }catch(e){return false;}
}
function structureNameOfState(targetState){
  var st=targetState||state;
  var t=(st&&st.timer)||{};
  var applied=null;
  if(t.appliedStructureId&&Array.isArray(st&&st.savedStructures)){
    st.savedStructures.forEach(function(sv){if(sv&&sv.id===t.appliedStructureId)applied=sv;});
  }
  return String((applied&&applied.name)||t.appliedStructureName||t.name||"").trim();
}
function savedTournamentName(targetState){
  return activeTournamentName(targetState);
}
/* 同じ保存操作でクラウド送信に失敗してやり直したとき、同じ端末内レコードを更新して重複を防ぐ */
function upsertLocalHistorySnapshot(name,targetState,reuseLocalId){
  var snap=targetState||state;
  var list=localTournamentHistory();
  var cleanName=String(name||"").trim()||savedTournamentName(snap);
  var nowIso=new Date().toISOString();
  var payload={
    name:cleanName,
    saved_at:nowIso,
    tournament_name:activeTournamentName(snap),
    structure_name:structureNameOfState(snap),
    state:JSON.parse(JSON.stringify(snap)),
    source:"local"
  };
  var existingIdx=-1;
  if(reuseLocalId){
    existingIdx=list.findIndex(function(r){return r&&r.id===reuseLocalId&&r.source!=="cloud";});
  }
  var record;
  if(existingIdx>=0){
    record=Object.assign({},list[existingIdx],payload,{id:reuseLocalId});
    list[existingIdx]=record;
  }else{
    record=Object.assign({
      id:"local-"+Date.now()+"-"+Math.random().toString(36).slice(2,8)
    },payload);
    list.unshift(record);
  }
  if(!persistLocalTournamentHistory(list))throw new Error("ブラウザの保存領域への書き込みに失敗しました");
  return record;
}
async function syncLocalHistoryRecordToCloud(localRecord){
  if(!cloudClient||!cloudUser)return {synced:false,record:localRecord,attempted:false};
  try{
    var result=await cloudClient.from(HISTORY_TABLE).insert({
      user_id:cloudUser.id,
      name:localRecord.name,
      tournament_name:localRecord.tournament_name,
      structure_name:localRecord.structure_name,
      state:localRecord.state,
      saved_at:localRecord.saved_at
    }).select("id,name,saved_at,tournament_name,structure_name,state").single();
    if(result.error)throw result.error;
    var cloudRecord=Object.assign({},result.data,{source:"cloud"});
    var list=localTournamentHistory();
    var index=list.findIndex(function(r){return r&&r.id===localRecord.id;});
    if(index>=0){
      list[index]=cloudRecord;
      persistLocalTournamentHistory(list);
    }
    return {synced:true,record:cloudRecord,attempted:true};
  }catch(e){
    console.error("[DEALTH history] Cloud history save failed",e);
    return {synced:false,record:localRecord,attempted:true,error:e};
  }
}
async function saveSnapshotToHistory(name,targetState,reuseLocalId){
  var localRecord=upsertLocalHistorySnapshot(name,targetState,reuseLocalId);
  if(!cloudClient||!cloudUser){
    return {ok:true,cloudSynced:false,cloudAttempted:false,localId:localRecord.id,record:localRecord};
  }
  var up=await syncLocalHistoryRecordToCloud(localRecord);
  if(up.synced){
    return {ok:true,cloudSynced:true,cloudAttempted:true,localId:null,record:up.record};
  }
  return {
    ok:false,
    cloudSynced:false,
    cloudAttempted:true,
    localId:localRecord.id,
    record:localRecord,
    message:"この端末の「過去の大会」には保存済みです。クラウドへの保存に失敗したため、もう一度押すとクラウドへの保存だけを再試行します（履歴は重複しません）。"
  };
}
async function addHistoryRecord(name){
  var res=await saveSnapshotToHistory(name,state,null);
  if(!res.ok)throw new Error(res.message);
  return res.record;
}

async function tournamentHistory(){
  var local=localTournamentHistory();
  if(!cloudClient||!cloudUser)return local;
  try{
    var result=await cloudClient.from(HISTORY_TABLE)
      .select("id,name,saved_at,tournament_name,structure_name,state")
      .eq("user_id",cloudUser.id)
      .order("saved_at",{ascending:false});
    if(result.error)throw result.error;
    var cloud=(result.data||[]).map(function(r){r.source="cloud";return r;});
    var seen={},merged=[];
    /* まだクラウドへ送れていない端末限定の控え（source === "local"）だけ残し、
       すでにクラウド化された記録はクラウド側を正として重複表示しない */
    var unsyncedLocal=local.filter(function(r){return r&&r.source!=="cloud";});
    unsyncedLocal.concat(cloud).forEach(function(r){
      var key=r.source==="cloud"?"cloud:"+r.id:"local:"+r.id;
      if(!seen[key]){seen[key]=true;merged.push(r);}
    });
    merged.sort(function(a,b){
      return String(b.saved_at||"").localeCompare(String(a.saved_at||""));
    });
    return merged;
  }catch(e){
    toast("クラウド履歴を取得できません。ローカル履歴を表示します");
    return local;
  }
}

function formatSavedAt(value){
  if(!value)return "";
  var date=new Date(value);
  if(isNaN(date.getTime()))return "";
  return date.toLocaleString("ja-JP",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});
}
async function renderTournamentHistory(){
  var list=$("history-list");
  if(!list)return;
  list.innerHTML='<div class="empty">読み込み中です…</div>';
  var records=await tournamentHistory();
  if(!records.length){
    list.innerHTML='<div class="empty">保存済み大会はありません</div>';
    return;
  }
  var canSyncCloud=!!(cloudClient&&cloudUser);
  list.innerHTML=records.map(function(r){
    var rawSaveName=String(r.name||"").trim();
    var rawTName=String(r.tournament_name||"").trim();
    var primaryTitle=rawSaveName||rawTName||"無題の大会";
    var safeTitle=esc(primaryTitle);
    var structure=esc(r.structure_name||"ストラクチャー名なし");
    var date=esc(formatSavedAt(r.saved_at));
    var metaParts=[];
    if(rawTName&&rawSaveName&&rawTName!==rawSaveName){
      metaParts.push("大会名: "+esc(rawTName));
    }
    metaParts.push("ストラクチャー: "+structure);
    if(date)metaParts.push(date);
    var isCloud=r.source==="cloud";
    var badge=isCloud
      ? '<span class="history-badge">クラウド保存済み</span>'
      : '<span class="history-badge local">この端末のみ</span>';
    var syncBtn=(!isCloud&&canSyncCloud)
      ? '<button class="ghost" data-sync-tournament="'+esc(r.id)+'">クラウドへ保存</button>'
      : '';
    return '<article class="history-card">'+
      '<div class="history-card-head"><h2>'+safeTitle+'</h2>'+badge+'</div>'+
      '<p>'+metaParts.join(" ・ ")+'</p>'+
      '<div class="history-actions">'+
      '<button class="primary" data-load-tournament="'+esc(r.id)+'">読み込む</button>'+
      '<button class="ghost" data-template-tournament="'+esc(r.id)+'">設定をテンプレートに保存</button>'+
      '<button class="ghost" data-export-tournament="'+esc(r.id)+'">ファイル書き出し</button>'+
      syncBtn+
      '<button class="ghost" data-delete-tournament="'+esc(r.id)+'">削除</button>'+
      '</div></article>';
  }).join("");
  list.querySelectorAll("[data-load-tournament]").forEach(function(btn){
    btn.addEventListener("click",function(){loadTournamentRecord(records.filter(function(r){
      return r.id===btn.getAttribute("data-load-tournament");
    })[0]);});
  });
  list.querySelectorAll("[data-template-tournament]").forEach(function(btn){
    btn.addEventListener("click",function(){extractTemplateFromHistoryRecord(records.filter(function(r){
      return r.id===btn.getAttribute("data-template-tournament");
    })[0]);});
  });
  list.querySelectorAll("[data-export-tournament]").forEach(function(btn){
    btn.addEventListener("click",function(){
      var target=records.filter(function(r){return r.id===btn.getAttribute("data-export-tournament");})[0];
      if(!target)return;
      var checked=validateExternalTournamentState(target.state);
      if(!checked.ok){
        toast("選択した大会データが壊れているため書き出せませんでした");
        return;
      }
      exportTournamentJsonFile(checked.state,target.saved_at,target.name);
    });
  });
  list.querySelectorAll("[data-sync-tournament]").forEach(function(btn){
    btn.addEventListener("click",async function(){
      var target=records.filter(function(r){return r.id===btn.getAttribute("data-sync-tournament");})[0];
      if(!target)return;
      btn.disabled=true;
      var up=await syncLocalHistoryRecordToCloud(target);
      btn.disabled=false;
      if(up.synced){
        toast("「"+(target.name||"無題の大会")+"」をクラウドへ保存しました");
        renderTournamentHistory();
      }else{
        toast("クラウドへの保存に失敗しました。端末の保存は維持されています");
      }
    });
  });
  list.querySelectorAll("[data-delete-tournament]").forEach(function(btn){
    btn.addEventListener("click",function(){deleteTournamentRecord(records.filter(function(r){
      return r.id===btn.getAttribute("data-delete-tournament");
    })[0]);});
  });
}

var pendingSaveLocalId=null;
var pendingNewRoomLocalId=null;
var pendingLoadContext=null;
var preselectedNewRoomTemplateId="";
var templateDraft=null;
var pendingTemplateDeleteId=null;
var pendingTemplateDeleteTimer=null;

function templateById(id){
  var found=null;
  (state.savedTemplates||[]).forEach(function(tp){if(tp&&tp.id===id)found=tp;});
  return found;
}
function extractStructureSnapshotFromState(targetState){
  var st=targetState||state;
  var t=(st&&st.timer)||{};
  var applied=null;
  if(t.appliedStructureId&&Array.isArray(st&&st.savedStructures)){
    st.savedStructures.forEach(function(sv){if(sv&&sv.id===t.appliedStructureId)applied=sv;});
  }
  var levels=salvageTimerLevels(t.levels,false,null);
  if(!levels.length&&applied)levels=salvageTimerLevels(applied.levels,false,null);
  if(!levels.length)levels=timerPresetLevels();
  return {
    name:structureNameOfState(st)||"例",
    stack:wholeNumber(t.stack,0,300),
    addonChips:wholeNumber(t.addonChips,0,0),
    addonUntil:wholeNumber(t.addonUntil,0,0),
    gen:normalizeGenObject(applied&&applied.gen),
    levels:cloneLevels(levels)
  };
}
function buildTemplateFromTournamentState(targetState,proposedName){
  var st=targetState||state;
  var po=(st&&st.payout)||{};
  var paidPlaces=Math.min(50,Math.max(1,Math.round(Number(po.paidPlaces)||3)));
  var paidManual=!!po.paidManual;
  var percentsManual=!!po.percentsManual;
  var percents=Array.isArray(po.percents)&&po.percents.length
    ? po.percents.map(function(x){var n=Number(x);return Number.isFinite(n)&&n>=0?n:0;})
    : standardPercents(paidPlaces);
  return {
    id:null,
    name:String(proposedName||"").trim().slice(0,60),
    seatsPerTable:Math.min(10,Math.max(2,Math.round(Number(st&&st.seatsPerTable)||9))),
    structure:extractStructureSnapshotFromState(st),
    payout:{
      pool:Number.isFinite(Number(po.pool))?Math.max(0,Math.round(Number(po.pool))):0,
      paidPlaces:paidPlaces,
      paidManual:paidManual,
      roundUnit:[1,10,100,500,1000].indexOf(Number(po.roundUnit))>=0?Number(po.roundUnit):100,
      percents:percents,
      percentsManual:percentsManual
    }
  };
}
function formatTemplateSummary(tp){
  if(!tp)return "";
  var stName=(tp.structure&&tp.structure.name)||"ストラクチャー";
  var stInfo=tp.structure?structureSummaryText(tp.structure.levels,tp.structure.stack):"";
  var po=tp.payout||{};
  var paidLabel=po.paidManual?("入賞固定 "+po.paidPlaces+"位"):("入賞自動（初期"+po.paidPlaces+"位）");
  var pctLabel=po.percentsManual&&Array.isArray(po.percents)&&po.percents.length
    ? ("配分 "+po.percents.join("/")+"%")
    : "標準配分";
  var poolLabel=po.pool>0?("・初期総額 "+yen(po.pool)):"";
  return "ストラクチャー: "+stName+(stInfo?"（"+stInfo+"）":"")+
    " ・ "+tp.seatsPerTable+"人卓 ・ "+paidLabel+" ・ "+pctLabel+" ・ 丸め "+po.roundUnit+"円"+poolLabel;
}
function syncTemplateEditorPercentsVisibility(){
  var modeEl=$("tpl-ed-percents-mode");
  var wrapEl=$("tpl-ed-percents-wrap");
  if(!modeEl||!wrapEl)return;
  var isManual=modeEl.value==="manual";
  wrapEl.hidden=!isManual;
}
function populateTemplateEditorInputs(){
  if(!templateDraft)templateDraft=buildTemplateFromTournamentState(state,"");
  $("tpl-editor-status").textContent=templateDraft.id
    ? ("編集中: "+(templateDraft.name||"無題"))
    : "新規作成";
  $("tpl-ed-name").value=templateDraft.name||"";
  $("tpl-ed-seats").value=String(templateDraft.seatsPerTable||9);
  $("tpl-ed-pool").value=String((templateDraft.payout&&templateDraft.payout.pool)||0);
  $("tpl-ed-round").value=String((templateDraft.payout&&templateDraft.payout.roundUnit)||100);
  $("tpl-ed-paid-mode").value=(templateDraft.payout&&templateDraft.payout.paidManual)?"manual":"auto";
  $("tpl-ed-paid").value=String((templateDraft.payout&&templateDraft.payout.paidPlaces)||3);
  var pManual=!!(templateDraft.payout&&templateDraft.payout.percentsManual);
  $("tpl-ed-percents-mode").value=pManual?"manual":"auto";
  var pctArr=(templateDraft.payout&&Array.isArray(templateDraft.payout.percents)&&templateDraft.payout.percents.length)
    ? templateDraft.payout.percents
    : standardPercents((templateDraft.payout&&templateDraft.payout.paidPlaces)||3);
  $("tpl-ed-percents").value=pctArr.join(", ");
  syncTemplateEditorPercentsVisibility();
  renderTemplateEditorStructureOptions();
}
function renderTemplateEditorStructureOptions(){
  if(!templateDraft)return;
  var sel=$("tpl-ed-structure-select");
  var sum=$("tpl-ed-structure-summary");
  if(!sel||!sum)return;
  sel.innerHTML="";
  var keepOpt=document.createElement("option");
  keepOpt.value="__keep__";
  var st=templateDraft.structure;
  keepOpt.textContent="テンプレート内のストラクチャー: "+st.name+"（"+structureSummaryText(st.levels,st.stack)+"）";
  sel.appendChild(keepOpt);
  (state.savedStructures||[]).forEach(function(sv){
    var o=document.createElement("option");
    o.value=sv.id;
    o.textContent="保存済みからコピー: "+sv.name+"（"+structureSummaryText(sv.levels,sv.stack)+"）";
    sel.appendChild(o);
  });
  sel.value="__keep__";
  sum.textContent="適用されるストラクチャー: "+st.name+"（"+structureSummaryText(st.levels,st.stack)+"）";
}
function renderTemplatesList(){
  var box=$("templates-list");
  if(!box)return;
  var list=state.savedTemplates||[];
  if(!list.length){
    box.innerHTML='<div class="empty">保存済みのテンプレートはありません。下の欄から作成するか、「過去の大会」から設定を取り出せます。</div>';
    return;
  }
  box.innerHTML=list.map(function(tp){
    var isEditing=templateDraft&&templateDraft.id===tp.id;
    var delConfirm=pendingTemplateDeleteId===tp.id;
    var badge=isEditing?'<span class="history-badge">編集中</span>':'';
    return '<article class="history-card">'+
      '<div class="history-card-head"><h2>'+esc(tp.name)+'</h2>'+badge+'</div>'+
      '<p>'+esc(formatTemplateSummary(tp))+'</p>'+
      '<div class="history-actions">'+
      '<button type="button" class="primary" data-use-template="'+esc(tp.id)+'">このテンプレートで大会を始める</button>'+
      '<button type="button" class="ghost" data-edit-template="'+esc(tp.id)+'">編集</button>'+
      '<button type="button" class="'+(delConfirm?"danger":"ghost")+'" data-delete-template="'+esc(tp.id)+'">'+(delConfirm?"もう一度押すと削除":"削除")+'</button>'+
      '</div></article>';
  }).join("");
}
function renderTemplatesPage(forcePopulate){
  if(!templateDraft){
    templateDraft=buildTemplateFromTournamentState(state,"");
    forcePopulate=true;
  }
  renderTemplatesList();
  if(forcePopulate)populateTemplateEditorInputs();
  else renderTemplateEditorStructureOptions();
}
function saveTemplateFromEditor(asNew){
  if(!templateDraft)templateDraft=buildTemplateFromTournamentState(state,"");
  var name=String($("tpl-ed-name").value||"").trim().slice(0,60);
  if(!name){
    toast("テンプレート名を入力してください");
    $("tpl-ed-name").focus();
    return false;
  }
  var seats=Math.min(10,Math.max(2,Math.round(Number($("tpl-ed-seats").value)||9)));
  var poolRaw=Number($("tpl-ed-pool").value);
  var pool=(Number.isFinite(poolRaw)&&poolRaw>=0)?Math.round(poolRaw):0;
  var roundUnit=[1,10,100,500,1000].indexOf(Number($("tpl-ed-round").value))>=0?Number($("tpl-ed-round").value):100;
  var paidManual=$("tpl-ed-paid-mode").value==="manual";
  var paidPlaces=Math.min(50,Math.max(1,Math.round(Number($("tpl-ed-paid").value)||3)));
  var percentsManual=$("tpl-ed-percents-mode").value==="manual";
  var percents=[];
  if(percentsManual){
    var tokens=String($("tpl-ed-percents").value||"").split(/[,、\s/]+/).filter(Boolean);
    if(!tokens.length){
      toast("配分（%）をカンマ区切りで入力してください");
      $("tpl-ed-percents").focus();
      return false;
    }
    var invalidPct=false;
    percents=tokens.map(function(tok){
      var n=Number(tok.replace(/%$/,""));
      if(!Number.isFinite(n)||n<0)invalidPct=true;
      return n;
    });
    if(invalidPct){
      toast("配分には0以上の数値を入力してください");
      $("tpl-ed-percents").focus();
      return false;
    }
    var pctSum=percents.reduce(function(a,b){return a+b;},0);
    if(Math.abs(pctSum-100)>=0.05){
      toast("配分の合計が100%になるようにしてください（現在 "+(Math.round(pctSum*10)/10)+"%）");
      $("tpl-ed-percents").focus();
      return false;
    }
    paidPlaces=percents.length;
    paidManual=true;
  }else{
    percents=standardPercents(paidPlaces);
  }
  var targetId=(!asNew&&templateDraft.id&&templateById(templateDraft.id))?templateDraft.id:null;
  var dup=(state.savedTemplates||[]).some(function(tp){return tp.name===name&&tp.id!==targetId;});
  if(dup){
    toast("「"+name+"」というテンプレートは既にあります。別の名前にしてください");
    $("tpl-ed-name").focus();
    return false;
  }
  var record={
    id:targetId||newTemplateId(state.savedTemplates),
    name:name,
    seatsPerTable:seats,
    structure:JSON.parse(JSON.stringify(templateDraft.structure)),
    payout:{
      pool:pool,
      paidPlaces:paidPlaces,
      paidManual:paidManual,
      roundUnit:roundUnit,
      percents:percents,
      percentsManual:percentsManual
    }
  };
  if(!Array.isArray(state.savedTemplates))state.savedTemplates=[];
  if(targetId){
    state.savedTemplates=state.savedTemplates.map(function(tp){return tp.id===targetId?record:tp;});
  }else{
    state.savedTemplates.push(record);
  }
  templateDraft=JSON.parse(JSON.stringify(record));
  /* 進行中の大会（state.timer / state.seatsPerTable / state.payout / state.players）には触れずにテンプレートだけ保存する */
  save();
  renderTemplatesPage(true);
  toast("テンプレート「"+name+"」を保存しました");
  return true;
}
function extractTemplateFromHistoryRecord(record){
  var checked=validateExternalTournamentState(record&&record.state);
  if(!checked.ok){
    toast("選択した大会データが壊れているため設定を取り出せませんでした");
    return false;
  }
  if(!Array.isArray(state.savedTemplates))state.savedTemplates=[];
  var baseName=(String((record&&(record.name||record.tournament_name))||"").trim()||"過去の大会")+" のテンプレート";
  var tpl=buildTemplateFromTournamentState(checked.state,uniqueTemplateName(state.savedTemplates,baseName));
  tpl.id=newTemplateId(state.savedTemplates);
  state.savedTemplates.push(tpl);
  templateDraft=JSON.parse(JSON.stringify(tpl));
  save();
  showAppView("templates");
  toast("「"+tpl.name+"」として設定だけをテンプレートに保存しました");
  return true;
}
function renderNewRoomTemplateOptions(selectedId){
  var sel=$("new-room-template");
  if(!sel)return;
  sel.innerHTML="";
  var noneOpt=document.createElement("option");
  noneOpt.value="";
  noneOpt.textContent="テンプレートを使わない（今のストラクチャーと席数・標準賞金設定）";
  sel.appendChild(noneOpt);
  (state.savedTemplates||[]).forEach(function(tp){
    var o=document.createElement("option");
    o.value=tp.id;
    o.textContent=tp.name+"（"+tp.structure.name+" / "+tp.seatsPerTable+"人卓）";
    sel.appendChild(o);
  });
  if(selectedId&&templateById(selectedId))sel.value=selectedId;
  else sel.value="";
  updateNewRoomTemplateHint();
}
function updateNewRoomTemplateHint(){
  var sel=$("new-room-template");
  var hint=$("new-room-template-hint");
  if(!sel||!hint)return;
  var tp=sel.value?templateById(sel.value):null;
  if(!tp){
    hint.textContent="テンプレートを選ぶと、ストラクチャー・1テーブルの席数・賞金配分をまとめて適用して新しい大会を始められます。";
  }else{
    hint.textContent="適用内容: "+formatTemplateSummary(tp)+"（参加者・席・順位は空で始まります）";
  }
}

function rotateChildRoomAndPublish(needsReshare){
  childSync=createSecureSyncConfig(!!needsReshare,activeTournamentName());
  childPrivateKey=null;
  syncEncryptionKey=null;
  setupChildKeys().then(function(){
    renderChildShare();
    return publishChildNow();
  }).catch(function(e){
    childSyncError=e&&e.message?e.message:"安全な同期設定を作成できません";
    renderChildShare();
  });
}
function applyLoadedTournamentState(checkedState){
  clearLoadRecoveryLock();
  checkedState.savedTemplates=mergeSavedTemplates(state.savedTemplates,checkedState.savedTemplates);
  state=checkedState;
  nextId=1;
  state.players.forEach(function(p){if(p.id>=nextId)nextId=p.id+1;});
  editingId=null;
  closeNewTablePanel();
  syncAutoCounts();
  /* 既存の共有URLへ別大会の内容を送らないよう、先に署名鍵を外して新しい部屋へ切り替える */
  childPrivateKey=null;
  syncEncryptionKey=null;
  save();
  rotateChildRoomAndPublish(true);
  renderAll();
  pendingLoadContext=null;
  showAppView("home");
  toast("大会データを読み込みました（子タイマーURLを新しく発行しました）");
}
function loadTournamentRecord(record){
  var checked=validateExternalTournamentState(record&&record.state);
  if(!checked.ok){
    toast("選択した大会データが壊れているため読み込めませんでした（進行中の大会はそのままです）");
    return false;
  }
  pendingLoadContext={
    record:record,
    checkedState:checked.state,
    pendingLocalId:null
  };
  showAppView("load-confirm");
  return true;
}
async function confirmLoadTournament(saveCurrentFirst){
  if(!pendingLoadContext)return;
  if(saveCurrentFirst&&!(loadRecovery&&loadRecovery.fatal)){
    var name=$("load-save-name").value.trim();
    if(!name){toast("保存名を入力してください");$("load-save-name").focus();return;}
    $("load-save-and-apply").disabled=true;
    $("load-apply-without-save").disabled=true;
    var res;
    try{
      res=await saveSnapshotToHistory(name,state,pendingLoadContext.pendingLocalId);
    }catch(e){
      $("load-save-and-apply").disabled=false;
      $("load-apply-without-save").disabled=false;
      toast(e.message||"現在の大会の保存に失敗しました");
      return;
    }
    $("load-save-and-apply").disabled=false;
    $("load-apply-without-save").disabled=false;
    if(!res.ok){
      pendingLoadContext.pendingLocalId=res.localId;
      $("load-cloud-note-text").textContent=res.message;
      $("load-cloud-note").hidden=false;
      toast("端末には保存済みです。クラウド保存を再試行するか選んでください");
      return;
    }
  }
  applyLoadedTournamentState(pendingLoadContext.checkedState);
}
async function deleteTournamentRecord(record){
  if(!record)return;
  if(!confirm("「"+(record.name||"無題の大会")+"」を削除しますか？"))return;
  var list=localTournamentHistory();
  var next=list.filter(function(r){return r.id!==record.id;});
  persistLocalTournamentHistory(next);
  if(record.source==="cloud"&&cloudClient&&cloudUser){
    try{
      var result=await cloudClient.from(HISTORY_TABLE).delete().eq("id",record.id).eq("user_id",cloudUser.id);
      if(result.error)throw result.error;
    }catch(e){toast("クラウド履歴の削除に失敗しました");}
  }
  renderTournamentHistory();
  toast("大会履歴を削除しました");
}

function sanitizeFilenamePart(raw){
  var s=String(raw||"").trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g,"_").replace(/\s+/g,"_");
  return s.slice(0,40)||"tournament";
}
function downloadBlobFile(blob,filename){
  var url=URL.createObjectURL(blob);
  var a=document.createElement("a");
  a.href=url;
  a.download=filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function(){URL.revokeObjectURL(url);},1000);
}
/* 子タイマーの署名鍵・同期設定（SYNC_KEY / childSync / privateJwk / encryptionKey）は一切含めず、
   検証済みの大会データだけを書き出し用オブジェクトにまとめる */
function buildSafeTournamentExportPayload(targetState,customExportedAt,customTitle){
  var srcState=targetState||state;
  var parsed=parseTournamentState(srcState);
  var cleanState=parsed.ok?JSON.parse(JSON.stringify(parsed.state)):JSON.parse(JSON.stringify(freshDefaultState()));
  ["childSync","privateJwk","privateKey","encryptionKey","pubParam","syncKey"].forEach(function(k){
    delete cleanState[k];
  });
  var tName=String(customTitle||"").trim()||activeTournamentName(cleanState);
  return {
    format:"dealth-tournament-v1",
    exportedAt:customExportedAt||new Date().toISOString(),
    tournamentName:tName,
    structureName:structureNameOfState(cleanState),
    playerCount:Array.isArray(cleanState.players)?cleanState.players.length:0,
    state:cleanState
  };
}
function exportTournamentJsonFile(targetState,customExportedAt,customTitle){
  var isCurrent=!targetState||targetState===state;
  if(isCurrent&&loadRecovery&&loadRecovery.fatal){
    toast("保存データが壊れているため、上部の「元のデータをファイルに書き出す」をご利用ください");
    return false;
  }
  try{
    var payload=buildSafeTournamentExportPayload(targetState||state,customExportedAt,customTitle);
    var jsonText=JSON.stringify(payload,null,2);
    var blob=new Blob([jsonText],{type:"application/json;charset=utf-8"});
    var fname="dealth-tournament-"+sanitizeFilenamePart(payload.tournamentName)+"-"+brokenBackupTimestamp()+".json";
    downloadBlobFile(blob,fname);
    toast("大会データをファイルに書き出しました");
    return true;
  }catch(e){
    console.error("[DEALTH export] Failed to export JSON",e);
    toast("大会データの書き出しに失敗しました");
    return false;
  }
}
/* 表計算ソフトの数式インジェクション対策:
   先頭（空白除去後を含む）や改行直後が = + - @ タブ CR で始まる文字列セルは ' を補って文字列扱いにする */
function csvSafeCell(val){
  if(val===null||val===undefined)return "";
  if(typeof val==="number"&&Number.isFinite(val))return String(val);
  var s=String(val);
  if(/^[\s\u3000]*[=+\-@\t\r]/.test(s)||/[\r\n][\s\u3000]*[=+\-@\t\r]/.test(s)){
    s="'"+s;
  }
  if(/[",\r\n']/.test(s)){
    return '"'+s.replace(/"/g,'""')+'"';
  }
  return s;
}
function buildCsvText(rows){
  return "\uFEFF"+rows.map(function(row){
    return row.map(csvSafeCell).join(",");
  }).join("\r\n")+"\r\n";
}
function exportPlayersCsvFile(){
  if(loadRecovery&&loadRecovery.fatal){
    toast("保存データが壊れているため書き出せません");
    return false;
  }
  try{
    var tName=activeTournamentName();
    var amounts=payoutAmounts();
    var placeMap={},preMap={};
    var aliveN=entryClosed()?state.noMoreEntry.aliveIds.length:0;
    recordedPlaces().forEach(function(r){placeMap[r.id]=r.place;});
    if(entryClosed()){
      (state.noMoreEntry.preBustedIds||[]).forEach(function(id){preMap[id]=true;});
    }
    var rows=[["大会名","通し番号","名前","状態","席(テーブル-席)","REBUY回数","ADD-ON回数","エントリー数","順位","獲得賞金(円)"]];
    state.players.forEach(function(p){
      var s=seatOf(p.id);
      var seatStr=(!p.busted&&s)?((s.ti+1)+"-"+s.entry.seat):"";
      var rankStr=placeMap[p.id]?(placeMap[p.id]+"位"):(preMap[p.id]?((aliveN+1)+"位以下"):"");
      var prizeVal=(placeMap[p.id]&&amounts[placeMap[p.id]-1])?amounts[placeMap[p.id]-1]:"";
      rows.push([
        tName,
        p.no,
        displayName(p),
        p.busted?"BUST":"参加中",
        seatStr,
        p.rebuys||0,
        p.addons||0,
        1+(p.rebuys||0),
        rankStr,
        prizeVal
      ]);
    });
    var blob=new Blob([buildCsvText(rows)],{type:"text/csv;charset=utf-8"});
    var fname="dealth-players-"+sanitizeFilenamePart(tName)+"-"+brokenBackupTimestamp()+".csv";
    downloadBlobFile(blob,fname);
    toast("参加者一覧CSVを書き出しました");
    return true;
  }catch(e){
    console.error("[DEALTH export] Failed to export players CSV",e);
    toast("参加者CSVの書き出しに失敗しました");
    return false;
  }
}
function exportResultsCsvFile(){
  if(loadRecovery&&loadRecovery.fatal){
    toast("保存データが壊れているため書き出せません");
    return false;
  }
  try{
    var tName=activeTournamentName();
    var amounts=payoutAmounts();
    var rows=[["大会名","順位","通し番号","名前","獲得賞金(円)","REBUY回数","ADD-ON回数"]];
    if(entryClosed()){
      var aliveN=state.noMoreEntry.aliveIds.length;
      recordedPlaces().forEach(function(r){
        var p=playerById(r.id);
        rows.push([
          tName,
          r.place+"位",
          p?p.no:"",
          p?displayName(p):"?",
          amounts[r.place-1]||0,
          p?(p.rebuys||0):0,
          p?(p.addons||0):0
        ]);
      });
      var left=unrecordedIds();
      if(left.length>1){
        left.forEach(function(id){
          var p=playerById(id);
          if(!p)return;
          rows.push([tName,"残り（順位未確定）",p.no,displayName(p),"",p.rebuys||0,p.addons||0]);
        });
      }
      (state.noMoreEntry.preBustedIds||[]).forEach(function(id){
        var p=playerById(id);
        rows.push([
          tName,
          (aliveN+1)+"位以下",
          p?p.no:"",
          p?displayName(p):"?",
          0,
          p?(p.rebuys||0):0,
          p?(p.addons||0):0
        ]);
      });
    }else{
      state.players.forEach(function(p){
        rows.push([
          tName,
          p.busted?"締切前BUST":"締切前（参加中）",
          p.no,
          displayName(p),
          "",
          p.rebuys||0,
          p.addons||0
        ]);
      });
    }
    var blob=new Blob([buildCsvText(rows)],{type:"text/csv;charset=utf-8"});
    var fname="dealth-results-"+sanitizeFilenamePart(tName)+"-"+brokenBackupTimestamp()+".csv";
    downloadBlobFile(blob,fname);
    toast("結果・賞金CSVを書き出しました");
    return true;
  }catch(e){
    console.error("[DEALTH export] Failed to export results CSV",e);
    toast("結果CSVの書き出しに失敗しました");
    return false;
  }
}
function setImportFileError(msg){
  var box=$("import-file-error");
  if(!box)return;
  if(msg){
    box.textContent=msg;
    box.hidden=false;
  }else{
    box.textContent="";
    box.hidden=true;
  }
}
async function handleImportTournamentFile(file){
  if(!file)return false;
  setImportFileError("");
  if(file.size>2*1024*1024){
    var sizeMsg="ファイルサイズが大きすぎます（2MB以下の大会データファイルを選んでください。進行中の大会はそのままです）";
    setImportFileError(sizeMsg);
    toast("ファイルが大きすぎるため読み込めませんでした");
    return false;
  }
  var text;
  try{
    text=await file.text();
  }catch(e){
    setImportFileError("ファイルを読み取れませんでした（進行中の大会はそのままです）");
    toast("ファイルを読み取れませんでした");
    return false;
  }
  var rawObj;
  try{
    rawObj=JSON.parse(text);
  }catch(e){
    setImportFileError("JSONとして読み込めないファイルです（進行中の大会はそのままです）");
    toast("壊れたファイルのため読み込めませんでした（進行中の大会はそのままです）");
    return false;
  }
  if(!isPlainObject(rawObj)||rawObj.privateJwk||rawObj.encryptionKey||(rawObj.v===3&&rawObj.ciphertext)){
    setImportFileError("DEALTHの大会データファイルではありません（進行中の大会はそのままです）");
    toast("大会データファイルではないため読み込めませんでした");
    return false;
  }
  var candidate=rawObj;
  var exportedAt="";
  var wrapperName="";
  if(rawObj.format==="dealth-tournament-v1"||(isPlainObject(rawObj.state)&&Array.isArray(rawObj.state.players))){
    candidate=rawObj.state;
    if(typeof rawObj.exportedAt==="string")exportedAt=rawObj.exportedAt;
    else if(typeof rawObj.saved_at==="string")exportedAt=rawObj.saved_at;
    if(typeof rawObj.tournamentName==="string")wrapperName=rawObj.tournamentName.trim();
  }
  var checked=validateExternalTournamentState(candidate);
  if(!checked.ok){
    setImportFileError("ファイルを読み込めませんでした: "+(checked.error||"データ形式が不正です")+"（進行中の大会はそのままです）");
    toast("ファイルが壊れているため読み込めませんでした（進行中の大会はそのままです）");
    return false;
  }
  var effectiveName=String(checked.state.tournamentName||"").trim()||wrapperName||activeTournamentName(checked.state);
  var effectiveDate=exportedAt||(file.lastModified?new Date(file.lastModified).toISOString():"");
  pendingLoadContext={
    fromFile:true,
    fileName:file.name||"",
    record:{
      name:effectiveName,
      saved_at:effectiveDate,
      tournament_name:effectiveName,
      structure_name:structureNameOfState(checked.state)
    },
    checkedState:checked.state,
    pendingLocalId:null
  };
  showAppView("load-confirm");
  return true;
}

var previousAppView="home";
var ALL_APP_PAGES=["page-conflict","page-auth","page-recovery","page-save","page-new-room","page-load-confirm","page-history","page-templates","page-files"];
function closeDrawer(){
  $("drawer").classList.remove("open");
  $("drawer-backdrop").classList.remove("open");
  $("drawer").setAttribute("aria-hidden","true");
}
function openDrawer(){
  $("drawer").classList.add("open");
  $("drawer-backdrop").classList.add("open");
  $("drawer").setAttribute("aria-hidden","false");
}
function renderPasswordRecoveryBanner(){
  var banner=$("recovery-unfinished-banner");
  if(banner)banner.hidden=!passwordRecoveryUnfinished||IS_CHILD;
}
function clearPasswordRecoveryInputs(){
  if($("recovery-password"))$("recovery-password").value="";
  if($("recovery-password-confirm"))$("recovery-password-confirm").value="";
}
function clearPasswordRecoveryState(){
  passwordRecoveryActive=false;
  passwordRecoveryUnfinished=false;
  clearPasswordRecoveryInputs();
  if($("recovery-submit-error")){
    $("recovery-submit-error").hidden=true;
    $("recovery-submit-error").textContent="";
  }
  renderPasswordRecoveryBanner();
}
function describeAuthCallbackError(cb){
  var code=String((cb&&cb.errorCode)||"").toLowerCase();
  var desc=String((cb&&cb.errorDescription)||"").replace(/\+/g," ").trim();
  if(code==="otp_expired"||/expired|invalid/i.test(desc)){
    return "パスワードリセット用リンクの有効期限が切れているか、すでに使用されています。もう一度「パスワードをリセット」からメールを送信してください。";
  }
  return "認証リンクを処理できませんでした"+(desc?"（"+desc+"）":"")+"。もう一度「パスワードをリセット」からメールを送信してください。";
}
function describeRecoveryUpdateError(err){
  var code=String((err&&err.code)||"").toLowerCase();
  var msg=String((err&&err.message)||"").trim();
  if(code==="same_password"||/different from the old password/i.test(msg)){
    return "現在のパスワードと同じものは設定できません。別の新しいパスワードを入力してください。";
  }
  if(code==="weak_password"||/at least/i.test(msg)){
    return "パスワードの条件を満たしていません（8文字以上で入力してください）。";
  }
  if(/session|jwt|token|expired|unauthorized/i.test(msg)){
    return "リセット用セッションの有効期限が切れました。ログイン画面からもう一度パスワードリセットメールを送信してください。";
  }
  return msg||"パスワードの変更に失敗しました。接続を確認してもう一度お試しください。";
}
function enterPasswordRecoveryMode(user){
  passwordRecoveryActive=true;
  passwordRecoveryUnfinished=false;
  renderPasswordRecoveryBanner();
  markLandingSeen();
  if($("recovery-form-box"))$("recovery-form-box").hidden=false;
  if($("recovery-error-box"))$("recovery-error-box").hidden=true;
  if($("recovery-submit-error")){
    $("recovery-submit-error").hidden=true;
    $("recovery-submit-error").textContent="";
  }
  var email=(user&&user.email)||(cloudUser&&cloudUser.email)||"";
  if($("recovery-account-email")){
    $("recovery-account-email").textContent=email?"対象アカウント: "+email:"";
  }
  clearPasswordRecoveryInputs();
  showAppView("recovery",false);
}
function openPasswordRecoveryError(message){
  passwordRecoveryActive=false;
  passwordRecoveryUnfinished=false;
  renderPasswordRecoveryBanner();
  markLandingSeen();
  if($("recovery-form-box"))$("recovery-form-box").hidden=true;
  if($("recovery-error-box"))$("recovery-error-box").hidden=false;
  if($("recovery-link-error-text"))$("recovery-link-error-text").textContent=message;
  showAppView("recovery",false);
}
async function submitPasswordRecovery(){
  if(!cloudClient||recoverySubmitInFlight)return;
  var pw=$("recovery-password").value;
  var pw2=$("recovery-password-confirm").value;
  var errBox=$("recovery-submit-error");
  function showFormError(msg){
    if(errBox){errBox.textContent=msg;errBox.hidden=false;}
    toast(msg);
  }
  if(pw.length<8){
    showFormError("8文字以上の新しいパスワードを入力してください");
    $("recovery-password").focus();
    return;
  }
  if(pw!==pw2){
    showFormError("確認用のパスワードが一致しません");
    $("recovery-password-confirm").focus();
    return;
  }
  if(errBox){errBox.hidden=true;errBox.textContent="";}
  recoverySubmitInFlight=true;
  $("recovery-submit").disabled=true;
  $("recovery-cancel").disabled=true;
  try{
    var res=await cloudClient.auth.updateUser({password:pw});
    if(res.error)throw res.error;
    /* ほかの端末のログインをすべて無効化し、この端末だけログイン状態を維持する */
    try{
      var signOutOthers=await cloudClient.auth.signOut({scope:"others"});
      if(signOutOthers&&signOutOthers.error){
        console.warn("[DEALTH password recovery] signOut(others) error",signOutOthers.error);
      }
    }catch(e2){
      console.warn("[DEALTH password recovery] signOut(others) failed",e2);
    }
    clearPasswordRecoveryState();
    showAppView("home",false);
    toast("新しいパスワードに変更し、ほかの端末からログアウトしました");
    await handleLoginState("RECOVERY_DONE");
  }catch(err){
    showFormError(describeRecoveryUpdateError(err));
  }finally{
    recoverySubmitInFlight=false;
    $("recovery-submit").disabled=false;
    $("recovery-cancel").disabled=false;
  }
}
async function cancelPasswordRecovery(){
  if(recoverySubmitInFlight)return;
  var wasFormMode=$("recovery-form-box")&&!$("recovery-form-box").hidden;
  clearPasswordRecoveryInputs();
  passwordRecoveryActive=false;
  if(wasFormMode&&cloudUser){
    passwordRecoveryUnfinished=true;
    renderPasswordRecoveryBanner();
    showAppView("home",false);
    toast("パスワードはまだ変更されていません（元のパスワードのままです）");
    await handleLoginState("RECOVERY_DEFERRED");
  }else{
    passwordRecoveryUnfinished=false;
    renderPasswordRecoveryBanner();
    showAppView("home",false);
  }
}
function summarizeTournamentForConflict(rawState,updatedAtIso){
  var parsed=parseTournamentState(rawState);
  if(!parsed.ok){
    return {
      name:"（読み込めないデータ）",
      updated:formatSavedAt(updatedAtIso)||"記録なし",
      players:"—",
      level:"—"
    };
  }
  var st=parsed.state;
  var pCount=st.players.length;
  var entries=st.players.reduce(function(sum,p){return sum+1+(p.rebuys||0);},0);
  var remaining=st.players.filter(function(p){return !p.busted;}).length;
  var t=st.timer||{};
  var levels=Array.isArray(t.levels)&&t.levels.length?t.levels:timerPresetLevels();
  var idx=Math.min(Math.max(0,Number(t.lv)||0),levels.length-1);
  var cur=levels[idx];
  var levelText;
  if(cur&&cur[4]===1){
    levelText="BREAK（"+cur[0]+"分）";
  }else if(cur){
    var playNo=0;
    for(var i=0;i<=idx;i++){if(levels[i]&&levels[i][4]!==1)playNo++;}
    levelText="LEVEL "+playNo+"（"+cur[1]+" / "+cur[2]+"）";
  }else{
    levelText="LEVEL 1";
  }
  levelText+=t.running?"・進行中":"・停止中";
  return {
    name:savedTournamentName(st),
    updated:formatSavedAt(updatedAtIso)||"記録なし",
    players:pCount+"人（エントリー "+entries+" / 残り "+remaining+"人）",
    level:levelText
  };
}
function renderConflictComparison(){
  if(!cloudConflictRow)return;
  var cloudSummary=summarizeTournamentForConflict(cloudConflictRow.state,cloudConflictRow.updated_at);
  var localSummary=summarizeTournamentForConflict(state,readLocalUpdatedAt());
  $("conflict-cloud-name").textContent=cloudSummary.name;
  $("conflict-cloud-updated").textContent=cloudSummary.updated;
  $("conflict-cloud-players").textContent=cloudSummary.players;
  $("conflict-cloud-level").textContent=cloudSummary.level;
  $("conflict-local-name").textContent=localSummary.name;
  $("conflict-local-updated").textContent=localSummary.updated;
  $("conflict-local-players").textContent=localSummary.players;
  $("conflict-local-level").textContent=localSummary.level;
}
function renderCloudConflictIndicators(){
  var hasConflict=!!cloudConflictRow;
  var banner=$("conflict-banner");
  if(banner)banner.hidden=!hasConflict||IS_CHILD;
  var authNote=$("account-conflict");
  if(authNote){
    authNote.hidden=!hasConflict;
    authNote.textContent=hasConflict
      ? "クラウドとこの端末の大会データが異なっています（自動同期を停止中）。上部の「見比べて選ぶ」から選択してください。"
      : "";
  }
  if(hasConflict){
    setCloudStatus("conflict","競合未解決","クラウドと端末のデータが異なります");
    setMigrationStatus("クラウドと端末の競合が未解決です（自動同期を停止中）");
  }
}
function clearCloudConflictState(){
  cloudConflictRow=null;
  var banner=$("conflict-banner");
  if(banner)banner.hidden=true;
  var authNote=$("account-conflict");
  if(authNote){
    authNote.hidden=true;
    authNote.textContent="";
  }
}
function showAppView(view,remember){
  if(IS_CHILD)return;
  if(remember!==false&&view!=="home"&&view!=="load-confirm"&&view!=="conflict"&&view!=="recovery")previousAppView=view;
  ALL_APP_PAGES.concat(["home-view"]).forEach(function(id){
    var el=$(id);
    if(el)el.hidden=false;
  });
  $("landing").hidden=true;
  $("page-conflict").classList.toggle("on",view==="conflict");
  $("page-auth").classList.toggle("on",view==="auth");
  $("page-recovery").classList.toggle("on",view==="recovery");
  $("page-save").classList.toggle("on",view==="save");
  $("page-new-room").classList.toggle("on",view==="new-room");
  $("page-load-confirm").classList.toggle("on",view==="load-confirm");
  $("page-history").classList.toggle("on",view==="history");
  $("page-templates").classList.toggle("on",view==="templates");
  $("page-files").classList.toggle("on",view==="files");
  $("home-view").style.display=view==="home"?"block":"none";
  closeDrawer();
  if(view==="conflict")renderConflictComparison();
  if(view==="history")renderTournamentHistory();
  if(view==="templates")renderTemplatesPage(true);
  if(view==="files")setImportFileError("");
  if(view==="save"){
    pendingSaveLocalId=null;
    $("save-cloud-note").hidden=true;
    $("save-name").value=savedTournamentName();
  }
  if(view==="new-room"){
    pendingNewRoomLocalId=null;
    $("new-room-cloud-note").hidden=true;
    $("new-room-save-name").value=savedTournamentName();
    $("new-room-tournament-name").value="";
    $("new-room-tournament-name").placeholder="未入力時: "+(structureNameOfState(state)||"ポーカートーナメント");
    renderNewRoomTemplateOptions(preselectedNewRoomTemplateId);
    preselectedNewRoomTemplateId="";
  }
  if(view==="load-confirm"&&pendingLoadContext){
    var rec=pendingLoadContext.record;
    var st=pendingLoadContext.checkedState;
    var fromFile=!!pendingLoadContext.fromFile;
    if($("load-confirm-heading")){
      $("load-confirm-heading").textContent=fromFile?"ファイルから大会を読み込む":"過去の大会を読み込む";
    }
    $("load-target-title").textContent=(fromFile?"読み込む大会: ":"選択した大会: ")+(rec.name||"無題の大会");
    var pCount=Array.isArray(st.players)?st.players.length:0;
    var dateStr=formatSavedAt(rec.saved_at)||"日時記録なし";
    var fileNote=(fromFile&&pendingLoadContext.fileName)?(" / ファイル: "+pendingLoadContext.fileName):"";
    $("load-target-meta").textContent="日時: "+dateStr+
      " / 参加者 "+pCount+"人"+
      " / ストラクチャー: "+(rec.structure_name||structureNameOfState(st)||"ストラクチャー名なし")+
      fileNote;
    var isFatalLock=!!(loadRecovery&&loadRecovery.fatal);
    $("load-backup-box").hidden=isFatalLock;
    $("load-save-and-apply").hidden=isFatalLock;
    $("load-apply-without-save").textContent=isFatalLock?"この大会を読み込む":"保存せずに読み込む";
    $("load-cloud-note").hidden=true;
    $("load-save-name").value=savedTournamentName();
  }
  window.scrollTo({top:0,behavior:"smooth"});
}
function openSaveCurrentPage(){
  if(loadRecovery&&loadRecovery.fatal){
    toast("保存データが壊れているため、まず「元のデータをファイルに書き出す」をご利用ください");
    return;
  }
  showAppView("save");
}
function openNewRoomPage(templateId){
  preselectedNewRoomTemplateId=(typeof templateId==="string")?templateId:"";
  showAppView("new-room");
}
function openSaveForNewRoom(){
  openNewRoomPage("");
}
async function saveCurrentWithoutReset(){
  var name=$("save-name").value.trim();
  if(!name){toast("保存名を入力してください");$("save-name").focus();return;}
  $("save-confirm").disabled=true;
  var res;
  try{
    res=await saveSnapshotToHistory(name,state,pendingSaveLocalId);
  }catch(e){
    $("save-confirm").disabled=false;
    toast(e.message||"大会の保存に失敗しました");
    return;
  }
  $("save-confirm").disabled=false;
  if(!res.ok){
    pendingSaveLocalId=res.localId;
    $("save-cloud-note-text").textContent=res.message;
    $("save-cloud-note").hidden=false;
    toast("この端末の「過去の大会」には保存済みです（クラウド未同期）");
    return;
  }
  pendingSaveLocalId=null;
  $("save-cloud-note").hidden=true;
  showAppView("home");
  toast("進行中の大会を続けたまま「過去の大会」に保存しました");
}
async function startNewRoomFlow(saveFirst){
  var nextName=$("new-room-tournament-name")?$("new-room-tournament-name").value:"";
  var tplId=$("new-room-template")?$("new-room-template").value:"";
  if(saveFirst&&!(loadRecovery&&loadRecovery.fatal)){
    var name=$("new-room-save-name").value.trim();
    if(!name){toast("保存名を入力してください");$("new-room-save-name").focus();return;}
    $("new-room-save-start").disabled=true;
    $("new-room-discard-start").disabled=true;
    var res;
    try{
      res=await saveSnapshotToHistory(name,state,pendingNewRoomLocalId);
    }catch(e){
      $("new-room-save-start").disabled=false;
      $("new-room-discard-start").disabled=false;
      toast(e.message||"大会の保存に失敗しました");
      return;
    }
    $("new-room-save-start").disabled=false;
    $("new-room-discard-start").disabled=false;
    if(!res.ok){
      pendingNewRoomLocalId=res.localId;
      $("new-room-cloud-note-text").textContent=res.message;
      $("new-room-cloud-note").hidden=false;
      toast("端末には保存済みです。クラウド保存を再試行するか選んでください");
      return;
    }
  }
  pendingNewRoomLocalId=null;
  resetTournamentForNewRoom(nextName,tplId);
  showAppView("home");
  var usedTpl=tplId?templateById(tplId):null;
  var msg=usedTpl
    ? ("テンプレート「"+usedTpl.name+"」で新しい大会を始めました")
    : (saveFirst?"大会を保存し、新しい大会を始めました":"新しい大会を始めました");
  toast(msg);
}

function resetTournamentForNewRoom(nextTournamentName,templateId){
  clearLoadRecoveryLock();
  var nextClean=String(nextTournamentName||"").trim();
  var tpl=templateId?templateById(templateId):null;
  state.tournamentName=nextClean;
  state.tournamentNameManual=!!nextClean;
  state.players=[];
  state.nextNo=1;
  state.tables=[];
  state.noMoreEntry=null;
  state.finishOrder=[];
  state.timer.addons=0;
  state.timer.lv=0;
  state.timer.running=false;
  state.timer.endsAt=null;
  state.timer.remainMs=null;
  if(tpl){
    state.seatsPerTable=Math.min(10,Math.max(2,Math.round(Number(tpl.seatsPerTable)||9)));
    var tplSt=tpl.structure;
    var tplLevels=normalizeLevels(tplSt.levels);
    var match=null;
    (state.savedStructures||[]).forEach(function(sv){
      if(!match&&sv.name===tplSt.name&&
         sv.stack===tplSt.stack&&sv.addonChips===tplSt.addonChips&&sv.addonUntil===tplSt.addonUntil&&
         JSON.stringify(normalizeLevels(sv.levels))===JSON.stringify(tplLevels)){
        match=sv;
      }
    });
    if(!match){
      match={
        id:newStructureId(state.savedStructures),
        name:uniqueStructureName(state.savedStructures,tplSt.name),
        stack:tplSt.stack,
        addonChips:tplSt.addonChips,
        addonUntil:tplSt.addonUntil,
        gen:normalizeGenObject(tplSt.gen),
        levels:cloneLevels(tplLevels)
      };
      state.savedStructures.push(match);
    }
    state.timer.levels=cloneLevels(tplLevels);
    state.timer.stack=tplSt.stack;
    state.timer.addonChips=tplSt.addonChips;
    state.timer.addonUntil=tplSt.addonUntil;
    state.timer.name=match.name;
    state.timer.appliedStructureId=match.id;
    state.timer.appliedStructureName=match.name;
    timerLastIdx=-1;
    var po=tpl.payout||{};
    state.payout={
      pool:Math.max(0,Math.round(Number(po.pool)||0)),
      paidPlaces:Math.min(50,Math.max(1,Math.round(Number(po.paidPlaces)||3))),
      paidManual:!!po.paidManual,
      roundUnit:[1,10,100,500,1000].indexOf(Number(po.roundUnit))>=0?Number(po.roundUnit):100,
      percents:Array.isArray(po.percents)?po.percents.slice():[],
      percentsManual:!!po.percentsManual
    };
  }else{
    state.payout.pool=0;
    state.payout.paidManual=false;
    state.payout.percentsManual=false;
  }
  editingId=null;
  closeNewTablePanel();
  syncAutoCounts();
  /* 新しい部屋へ切り替えるまで旧部屋に空データを送らないよう先に鍵を外す */
  childPrivateKey=null;
  syncEncryptionKey=null;
  save();
  rotateChildRoomAndPublish(true);
  renderAll();
}
function openCloudConflict(row){
  cloudConflictRow=row;
  renderCloudConflictIndicators();
  showAppView("conflict");
}
function deferCloudConflict(){
  if(!cloudConflictRow){showAppView("home");return;}
  renderCloudConflictIndicators();
  showAppView("home");
  toast("自動同期を停止しています。上部の「見比べて選ぶ」からいつでも選択できます");
}
async function resolveCloudConflict(choice){
  if(!cloudConflictRow||conflictResolveInFlight)return;
  var row=cloudConflictRow;
  var buttons=["conflict-use-cloud","conflict-use-local","conflict-defer"];
  conflictResolveInFlight=true;
  buttons.forEach(function(id){if($(id))$(id).disabled=true;});
  try{
    if(choice==="cloud"){
      var checkedCloud=validateExternalTournamentState(row.state);
      if(!checkedCloud.ok){
        toast("クラウドのデータが壊れているため切り替えられません");
        return;
      }
      /* 上書きされる端末側のデータを先に「過去の大会」へ控えとして残す */
      var localBackupName="[この端末の控え] "+savedTournamentName(state);
      await saveSnapshotToHistory(localBackupName,state,null);
      var applied=await useCloudRow(row);
      if(applied){
        showAppView("home");
        toast("この端末のデータを「過去の大会」に残し、クラウドのデータを使います");
      }
    }else if(choice==="local"){
      /* 上書きされるクラウド側のデータを先に「過去の大会」へ控えとして残す */
      var parsedCloud=parseTournamentState(row.state);
      if(parsedCloud.ok){
        var cloudBackupName="[クラウドの控え] "+savedTournamentName(parsedCloud.state);
        await saveSnapshotToHistory(cloudBackupName,parsedCloud.state,null);
      }
      clearCloudConflictState();
      var savedOk=await saveCloudNow(false);
      if(!savedOk){
        cloudConflictRow=row;
        renderCloudConflictIndicators();
        return;
      }
      showAppView("home");
      toast("クラウドのデータを「過去の大会」に残し、この端末のデータを同期しました");
    }
  }catch(e){
    console.error("[DEALTH conflict] Failed to resolve cloud conflict",e);
    toast(e&&e.message?e.message:"データの切り替えに失敗しました");
  }finally{
    conflictResolveInFlight=false;
    buttons.forEach(function(id){if($(id))$(id).disabled=false;});
  }
}
async function loadCloudTournament(){
  if(!cloudClient||!cloudUser)return false;
  if(storageWriteBlocked){
    setCloudStatus("", "データ保護中");
    setMigrationStatus("端末の壊れた保存データの確認待ちのため、クラウド同期を一時停止しています");
    return false;
  }
  if(navigator.onLine===false){
    setCloudStatus("","オフライン（端末保存中）","通信が戻るとクラウドと自動同期します");
    setMigrationStatus("オフラインのため端末に保存しています（通信復帰後に自動同期）");
    return false;
  }
  if(cloudLoadInFlight)return false;
  cloudLoadInFlight=true;
  clearTimeout(cloudSaveTimer);
  var targetUserId=cloudUser.id;
  setCloudStatus("", "クラウド確認中");
  try{
    var row=await fetchCloudRow();
    if(!cloudUser||cloudUser.id!==targetUserId)return false;
    checkedCloudUserId=targetUserId;
    var localRaw=currentLocalState();
    if(row){
      if(localRaw && !statesEquivalent(localRaw,row.state)){
        var lastSynced=readLastCloudUpdatedAt();
        var localUpd=readLocalUpdatedAt();
        /* オフライン中にこの端末だけで進めた続き（クラウド側が前回同期時刻のまま変わっていない場合）は自動でクラウドへ反映し、
           別端末からの更新がある場合だけ見比べ画面を出す */
        if(lastSynced&&row.updated_at&&lastSynced===row.updated_at&&localUpd&&localUpd>row.updated_at){
          await saveCloudNow(false);
        }else{
          openCloudConflict(row);
        }
      }else{
        await useCloudRow(row);
      }
    }else if(localRaw){
      if(confirm("ブラウザに保存された大会データがあります。クラウドへ移行しますか？")){
        await saveCloudNow(true);
      }else{
        setMigrationStatus("ローカル保存を使用中");
        setCloudStatus("", "ローカル");
      }
    }else{
      setMigrationStatus("クラウドに大会データを保存できます");
      setCloudStatus("saved","クラウド準備完了");
    }
    return true;
  }catch(e){
    if(cloudUser&&cloudUser.id===targetUserId){
      checkedCloudUserId=null;
      if(navigator.onLine===false){
        setCloudStatus("","オフライン（端末保存中）","通信が戻るとクラウドと自動同期します");
      }else{
        reportCloudError("tournament load",e,"クラウド読込失敗");
        toast("クラウドデータの読み込みに失敗しました");
      }
    }
    return false;
  }finally{
    cloudLoadInFlight=false;
  }
}
/* ログアウト・アカウント削除のあと、この端末に前の利用者の大会データを残さない。
   共用の端末で次の人に見えたり、別のアカウントへ混ざったりしないようにする。 */
var localAccountClearing=null;
function localOnlyHistoryCount(){
  return localTournamentHistory().filter(function(r){return r&&r.source!=="cloud";}).length;
}
async function flushCloudSaveBeforeLogout(){
  if(!cloudClient||!cloudUser)return true;
  /* 読込・保存に失敗している間や競合未解決の間は、端末のデータでクラウドを上書きしない */
  if(storageWriteBlocked||cloudConflictRow||cloudStatusMode==="failed"||cloudLoadInFlight)return false;
  for(var i=0;i<50&&cloudSaveInFlight;i++)await new Promise(function(r){setTimeout(r,100);});
  clearTimeout(cloudSaveTimer);
  return await saveCloudNow(false);
}
function clearLocalAccountData(){
  if(localAccountClearing)return localAccountClearing;
  clearTimeout(cloudSaveTimer);
  /* 消したあとの初期状態をクラウドへ保存しないよう、先に利用者を外す */
  cloudUser=null;
  checkedCloudUserId=null;
  cloudPendingOfflineSave=false;
  clearCloudConflictState();
  clearPasswordRecoveryState();
  clearAuthFormInputs(true);
  [STORAGE_KEY,LOCAL_META_KEY,HISTORY_KEY,MIGRATION_KEY,SYNC_KEY,TEMPLATES_KEY].forEach(function(key){
    try{localStorage.removeItem(key);}catch(e){}
  });
  try{
    for(var i=localStorage.length-1;i>=0;i--){
      var key=localStorage.key(i);
      if(key&&(key.indexOf("poker-child-archive-v3-")===0||key.indexOf(BROKEN_KEY_PREFIX)===0)){
        localStorage.removeItem(key);
      }
    }
  }catch(e){}
  clearLoadRecoveryLock();
  pendingSaveLocalId=null;
  pendingNewRoomLocalId=null;
  pendingLoadContext=null;
  state=load();
  nextId=1;
  editingId=null;
  closeNewTablePanel();
  syncAutoCounts();
  /* 子タイマーの部屋と鍵も作り直す（前の利用者の部屋へ送り続けない） */
  childSync=createSecureSyncConfig(false,"");
  childPrivateKey=null;
  syncEncryptionKey=null;
  renderAll();
  localAccountClearing=(async function(){
    try{await deleteStoredSigningKey();}catch(e){}
    try{
      await setupChildKeys();
      childSyncError="";
    }catch(e){
      childSyncError=e&&e.message?e.message:"安全な同期設定を作成できません";
    }
    renderChildShare();
  })().finally(function(){localAccountClearing=null;});
  return localAccountClearing;
}
async function handleLoginState(authEvent){
  var prevUserId=cloudUser?cloudUser.id:null;
  var result;
  try{
    result=await cloudClient.auth.getSession();
    if(result.error)throw result.error;
  }catch(e){
    cloudUser=null;
    checkedCloudUserId=null;
    clearCloudConflictState();
    $("drawer-guest").hidden=false;
    $("drawer-user").hidden=true;
    reportCloudError("auth session check",e,"クラウド認証確認失敗");
    return;
  }
  var session=result.data&&result.data.session;
  if(session&&session.user){
    /* 別アカウントへ切り替わった場合は前のメールアドレスとパスワードを消す。通常ログイン成功時はパスワードを消す */
    if(prevUserId&&prevUserId!==session.user.id)clearAuthFormInputs(true);
    else if(!prevUserId)clearAuthFormInputs(false);
    var isNewUserCheck=checkedCloudUserId!==session.user.id;
    cloudUser=session.user;
    $("drawer-guest").hidden=true;
    $("drawer-user").hidden=false;
    $("drawer-user-email").textContent=session.user.email||session.user.id;
    if(passwordRecoveryActive&&$("recovery-account-email")){
      $("recovery-account-email").textContent=session.user.email?"対象アカウント: "+session.user.email:"";
    }
    /* パスワード再設定の入力画面を出している間やURL認証処理中は、クラウドと端末の確認を重ねて出さない */
    if(passwordRecoveryActive||authCallbackInProgress)return;
    /* 起動時とログイン直後（別ユーザーへの切り替えを含む）だけ確認し、
       トークン自動更新やタブ復帰のたびに確認を出さない */
    if(isNewUserCheck&&authEvent!=="TOKEN_REFRESHED"&&authEvent!=="USER_UPDATED"){
      await loadCloudTournament();
    }
  }else{
    if(prevUserId)clearAuthFormInputs(true);
    cloudUser=null;
    checkedCloudUserId=null;
    clearCloudConflictState();
    $("drawer-guest").hidden=false;
    $("drawer-user").hidden=true;
    setCloudStatus("", "ローカル");
  }
}
async function retryCloudLoad(){
  if(cloudStatusMode==="conflict"&&cloudConflictRow){
    showAppView("conflict");
    return true;
  }
  if(cloudStatusMode!=="failed")return false;
  if(cloudRetryInFlight||cloudLoadInFlight||cloudSaveInFlight)return false;
  cloudRetryInFlight=true;
  try{
    if(!cloudClient&&!initCloudClient())return false;
    if(cloudUser){
      return await loadCloudTournament();
    }
    setCloudStatus("", "クラウド確認中");
    await handleLoginState("RETRY");
    return cloudStatusMode!=="failed";
  }finally{
    cloudRetryInFlight=false;
  }
}
async function authSubmit(){
  if(!cloudClient){toast("Supabaseが設定されていません");return;}
  var email=$("auth-email").value.trim();
  var password=$("auth-password").value;
  if(!email||password.length<8){toast("メールアドレスと8文字以上のパスワードを入力してください");return;}
  try{
    var result=authMode==="signup"
      ? await cloudClient.auth.signUp({email:email,password:password,options:{emailRedirectTo:location.origin+location.pathname}})
      : await cloudClient.auth.signInWithPassword({email:email,password:password});
    if(result.error)throw result.error;
    clearAuthFormInputs(false);
    if(authMode==="signup" && !result.data.session){
      toast("確認メールを送信しました");
    }else{
      toast(authMode==="signup"?"登録しました":"ログインしました");
      if($("page-auth").classList.contains("on"))showAppView("home");
    }
  }catch(e){toast(e.message||"認証に失敗しました");}
}
function setAuthMode(mode){
  authMode=mode;
  $("auth-login-tab").classList.toggle("active",mode==="login");
  $("auth-signup-tab").classList.toggle("active",mode==="signup");
  $("auth-submit").textContent=mode==="login"?"ログイン":"新規登録";
  $("auth-password").autocomplete=mode==="login"?"current-password":"new-password";
}
function bindAccountUI(){
  var deleteInFlight=false;
  ["cloud-status","cloud-error-detail"].forEach(function(id){
    var el=$(id);
    if(!el)return;
    el.addEventListener("click",function(){retryCloudLoad();});
    el.addEventListener("keydown",function(e){
      if(cloudStatusMode!=="failed"&&cloudStatusMode!=="conflict")return;
      if(e.key==="Enter"||e.key===" "){
        e.preventDefault();
        retryCloudLoad();
      }
    });
  });
  if($("auth-login-tab"))$("auth-login-tab").addEventListener("click",function(){setAuthMode("login");});
  if($("auth-signup-tab"))$("auth-signup-tab").addEventListener("click",function(){setAuthMode("signup");});
  if($("auth-submit"))$("auth-submit").addEventListener("click",authSubmit);
  if($("auth-google"))$("auth-google").addEventListener("click",async function(){
    if(!cloudClient){toast("Supabaseが設定されていません");return;}
    var result=await cloudClient.auth.signInWithOAuth({
      provider:"google",
      options:{redirectTo:location.origin+location.pathname}
    });
    if(result.error)toast(result.error.message||"Googleログインに失敗しました");
  });
  if($("auth-reset"))$("auth-reset").addEventListener("click",async function(){
    if(!cloudClient){toast("Supabaseが設定されていません");return;}
    var email=$("auth-email").value.trim();
    if(!email){toast("リセットするメールアドレスを入力してください");return;}
    var result=await cloudClient.auth.resetPasswordForEmail(email,{
      redirectTo:location.origin+location.pathname
    });
    if(result.error)toast(result.error.message||"リセットメールを送信できませんでした");
    else toast("パスワードリセットメールを送信しました（このブラウザでメールのリンクを開いてください）");
  });
  if($("drawer-logout"))$("drawer-logout").addEventListener("click",async function(){
    var logoutButton=$("drawer-logout");
    if(!cloudClient||explicitSignOutInFlight)return;
    explicitSignOutInFlight=true;
    logoutButton.disabled=true;
    try{
      if(cloudUser){
        var synced=await flushCloudSaveBeforeLogout();
        var localOnly=localOnlyHistoryCount();
        if(!synced||localOnly){
          var lines=["ログアウトすると、この端末に残っている大会データと過去の大会を消去します。"];
          if(!synced)lines.push("・いまの大会に、クラウドへ保存できていない変更があります。");
          if(localOnly)lines.push("・クラウドに保存されていない過去の大会が"+localOnly+"件あります。");
          lines.push("これらは元に戻せません。ログアウトしますか？");
          if(!window.confirm(lines.join("\n")))return;
        }
      }
      var signOutResult=await cloudClient.auth.signOut();
      if(signOutResult.error)throw signOutResult.error;
      await clearLocalAccountData();
      toast("ログアウトしました。この端末の大会データを消去しました");
    }catch(e){
      console.error("[DEALTH logout] Sign-out failed",e);
      var sessionGone=false;
      try{sessionGone=!(await cloudClient.auth.getSession()).data.session;}catch(e2){}
      if(sessionGone){
        await clearLocalAccountData();
        toast("ログアウトしました。この端末の大会データを消去しました");
      }else toast("ログアウトできませんでした。接続を確認して再試行してください");
    }finally{
      explicitSignOutInFlight=false;
      logoutButton.disabled=false;
    }
  });
  if($("drawer-account-sync"))$("drawer-account-sync").addEventListener("click",function(){saveCloudNow(true);});
  if($("drawer-delete"))$("drawer-delete").addEventListener("click",async function(){
    var deleteButton=$("drawer-delete");
    if(!cloudClient||!cloudUser||deleteInFlight)return;
    if(!window.confirm("アカウントとクラウド大会データを削除します。この端末に残っている大会データと過去の大会も消去します。元に戻せません。削除しますか？"))return;
    deleteInFlight=true;
    deleteButton.disabled=true;
    try{
      var result=await cloudClient.functions.invoke("delete-account");
      if(result.error)throw result.error;
      if(!result.data||result.data.deleted!==true)throw new Error("削除結果を確認できません");
    }catch(e){
      console.error("[DEALTH account deletion] Completion could not be confirmed",e);
      toast("アカウント削除の完了を確認できませんでした。接続を確認して再試行してください。ログインできない場合はお問い合わせください。");
      deleteInFlight=false;
      deleteButton.disabled=false;
      return;
    }
    explicitSignOutInFlight=true;
    try{
      var signOutResult=await cloudClient.auth.signOut();
      if(signOutResult.error){
        console.error("[DEALTH account deletion] Account was deleted but sign-out failed",signOutResult.error);
        toast("アカウントとクラウドデータは削除されました。ログアウト状態を確認してください。");
      }else toast("アカウントとクラウドデータを削除しました");
    }catch(e){
      console.error("[DEALTH account deletion] Account was deleted but sign-out failed",e);
      toast("アカウントとクラウドデータは削除されました。ログアウト状態を確認してください。");
    }finally{
      /* アカウントは削除済みなので、ログアウトの成否に関わらず端末のデータも消す */
      try{await clearLocalAccountData();}catch(e){}
      explicitSignOutInFlight=false;
      deleteInFlight=false;
      deleteButton.disabled=false;
    }
  });
}

async function initAccount(){
  bindAccountUI();
  if(!dealthCloudConfigured()){
    setCloudStatus("", "ローカル");
    setMigrationStatus("クラウド設定待ち / ローカル保存中");
    return;
  }
  if(!initialAuthCallback)initialAuthCallback=captureInitialAuthCallback();
  if(!initCloudClient())return;
  var cb=initialAuthCallback;
  if(cb&&cb.hasError){
    authCallbackInProgress=false;
    stripAuthCallbackParamsFromUrl();
    openPasswordRecoveryError(describeAuthCallbackError(cb));
    await handleLoginState("INIT");
    return;
  }
  if(cb&&cb.tokenHash&&cb.type==="recovery"){
    stripAuthCallbackParamsFromUrl();
    try{
      var otpRes=await cloudClient.auth.verifyOtp({token_hash:cb.tokenHash,type:"recovery"});
      authCallbackInProgress=false;
      if(otpRes.error||!(otpRes.data&&otpRes.data.session)){
        openPasswordRecoveryError("パスワードリセット用リンクの有効期限が切れているか、すでに使用されています。もう一度「パスワードをリセット」からメールを送信してください。");
      }else{
        enterPasswordRecoveryMode(otpRes.data.user);
      }
    }catch(e){
      authCallbackInProgress=false;
      openPasswordRecoveryError("パスワードリセット用リンクの確認に失敗しました。もう一度「パスワードをリセット」からメールを送信してください。");
    }
    await handleLoginState("INIT");
    return;
  }
  if(cb&&cb.code){
    var sessRes=null;
    try{sessRes=await cloudClient.auth.getSession();}catch(e){}
    /* GoTrueClientがURLコード交換の直後に setTimeout(..., 0) で送る PASSWORD_RECOVERY を先に受け取る */
    await new Promise(function(r){setTimeout(r,50);});
    authCallbackInProgress=false;
    var hasSession=!!(sessRes&&sessRes.data&&sessRes.data.session);
    if(!hasSession&&!passwordRecoveryActive){
      stripAuthCallbackParamsFromUrl();
      openPasswordRecoveryError(
        "リンクから認証を引き継げませんでした。パスワードリセットのメールを頼んだブラウザと別のブラウザ（またはメールアプリ内のブラウザ）で開いた場合は完了できません。メールを送信したブラウザでこのリンクを開き直すか、今お使いのブラウザで「パスワードをリセット」からメールを送り直してください（リンクの有効期限切れの場合も同様です）。"
      );
      await handleLoginState("INIT");
      return;
    }
  }
  authCallbackInProgress=false;
  await handleLoginState("INIT");
}

function markLandingSeen(){
  try{localStorage.setItem(LANDING_KEY,"1");}catch(e){}
}
function bindAppNavigation(){
  $("menu-open").addEventListener("click",openDrawer);
  $("drawer-close").addEventListener("click",closeDrawer);
  $("drawer-backdrop").addEventListener("click",closeDrawer);
  $("menu-home").addEventListener("click",function(){showAppView("home");});
  $("menu-auth").addEventListener("click",function(){showAppView("auth");});
  $("drawer-login").addEventListener("click",function(){showAppView("auth");});
  $("menu-history").addEventListener("click",function(){showAppView("history");});
  $("menu-save").addEventListener("click",openSaveCurrentPage);
  $("menu-new-room").addEventListener("click",function(){openNewRoomPage("");});
  $("menu-templates").addEventListener("click",function(){
    if(!templateDraft)templateDraft=buildTemplateFromTournamentState(state,"");
    showAppView("templates");
  });
  $("menu-files").addEventListener("click",function(){showAppView("files");});
  $("files-back").addEventListener("click",function(){showAppView("home");});
  $("btn-export-json").addEventListener("click",function(){exportTournamentJsonFile(state);});
  $("btn-export-players-csv").addEventListener("click",exportPlayersCsvFile);
  $("btn-export-results-csv").addEventListener("click",exportResultsCsvFile);
  if($("export-players-csv"))$("export-players-csv").addEventListener("click",exportPlayersCsvFile);
  if($("export-results-csv"))$("export-results-csv").addEventListener("click",exportResultsCsvFile);
  $("btn-import-json").addEventListener("click",function(){
    var inp=$("import-tournament-file");
    inp.value="";
    inp.click();
  });
  $("import-tournament-file").addEventListener("change",function(){
    var file=this.files&&this.files[0];
    this.value="";
    if(file)handleImportTournamentFile(file);
  });
  if($("po-save-template"))$("po-save-template").addEventListener("click",function(){
    templateDraft=buildTemplateFromTournamentState(state,"");
    showAppView("templates");
    $("tpl-ed-name").focus();
    toast("現在の大会設定を読み込みました。名前を付けて保存してください");
  });
  $("templates-back").addEventListener("click",function(){showAppView("home");});
  $("tpl-from-current").addEventListener("click",function(){
    templateDraft=buildTemplateFromTournamentState(state,"");
    renderTemplatesPage(true);
    $("tpl-ed-name").focus();
    toast("現在の大会設定を読み込みました");
  });
  $("tpl-new-btn").addEventListener("click",function(){
    var baseSt=(state.savedStructures&&state.savedStructures[0])||presetSavedStructure();
    templateDraft={
      id:null,
      name:"",
      seatsPerTable:9,
      structure:{
        name:baseSt.name||"例",
        stack:wholeNumber(baseSt.stack,0,300),
        addonChips:wholeNumber(baseSt.addonChips,0,0),
        addonUntil:wholeNumber(baseSt.addonUntil,0,0),
        gen:normalizeGenObject(baseSt.gen),
        levels:cloneLevels(baseSt.levels)
      },
      payout:{pool:0,paidPlaces:3,paidManual:false,roundUnit:100,percents:standardPercents(3),percentsManual:false}
    };
    renderTemplatesPage(true);
    $("tpl-ed-name").focus();
  });
  $("tpl-ed-structure-select").addEventListener("change",function(){
    if(this.value==="__keep__")return;
    var sv=savedById(this.value);
    if(!sv||!templateDraft)return;
    templateDraft.structure={
      name:sv.name,
      stack:wholeNumber(sv.stack,0,300),
      addonChips:wholeNumber(sv.addonChips,0,0),
      addonUntil:wholeNumber(sv.addonUntil,0,0),
      gen:normalizeGenObject(sv.gen),
      levels:cloneLevels(sv.levels)
    };
    renderTemplateEditorStructureOptions();
    toast("ストラクチャー「"+sv.name+"」をテンプレートにコピーしました");
  });
  $("tpl-ed-percents-mode").addEventListener("change",syncTemplateEditorPercentsVisibility);
  $("tpl-save-btn").addEventListener("click",function(){saveTemplateFromEditor(false);});
  $("tpl-save-new-btn").addEventListener("click",function(){saveTemplateFromEditor(true);});
  $("templates-list").addEventListener("click",function(e){
    var useBtn=e.target.closest("[data-use-template]");
    var editBtn=e.target.closest("[data-edit-template]");
    var delBtn=e.target.closest("[data-delete-template]");
    if(useBtn){
      var tpUse=templateById(useBtn.getAttribute("data-use-template"));
      if(!tpUse)return;
      openNewRoomPage(tpUse.id);
    }else if(editBtn){
      var tpEd=templateById(editBtn.getAttribute("data-edit-template"));
      if(!tpEd)return;
      templateDraft=JSON.parse(JSON.stringify(tpEd));
      renderTemplatesPage(true);
      $("tpl-ed-name").focus();
      toast("テンプレート「"+tpEd.name+"」を編集中です");
    }else if(delBtn){
      var tpDel=templateById(delBtn.getAttribute("data-delete-template"));
      if(!tpDel)return;
      if(pendingTemplateDeleteId!==tpDel.id){
        pendingTemplateDeleteId=tpDel.id;
        clearTimeout(pendingTemplateDeleteTimer);
        pendingTemplateDeleteTimer=setTimeout(function(){
          pendingTemplateDeleteId=null;
          renderTemplatesList();
        },4000);
        renderTemplatesList();
        return;
      }
      clearTimeout(pendingTemplateDeleteTimer);
      pendingTemplateDeleteId=null;
      state.savedTemplates=(state.savedTemplates||[]).filter(function(x){return x.id!==tpDel.id;});
      if(templateDraft&&templateDraft.id===tpDel.id)templateDraft.id=null;
      save();
      renderTemplatesPage(true);
      toast("テンプレート「"+tpDel.name+"」を削除しました");
    }
  });
  $("new-room-template").addEventListener("change",updateNewRoomTemplateHint);
  $("landing-login").addEventListener("click",function(){markLandingSeen();showAppView("auth");});
  $("landing-guest").addEventListener("click",function(){markLandingSeen();showAppView("home");});
  $("auth-back").addEventListener("click",function(){showAppView("home");});
  $("recovery-back").addEventListener("click",cancelPasswordRecovery);
  $("recovery-cancel").addEventListener("click",cancelPasswordRecovery);
  $("recovery-submit").addEventListener("click",submitPasswordRecovery);
  $("recovery-go-auth").addEventListener("click",function(){
    clearPasswordRecoveryState();
    setAuthMode("login");
    showAppView("auth");
  });
  $("recovery-error-close").addEventListener("click",function(){
    clearPasswordRecoveryState();
    showAppView("home");
  });
  $("recovery-reopen-btn").addEventListener("click",function(){
    enterPasswordRecoveryMode(cloudUser);
  });
  $("recovery-dismiss-btn").addEventListener("click",function(){
    passwordRecoveryUnfinished=false;
    renderPasswordRecoveryBanner();
  });
  $("history-back").addEventListener("click",function(){showAppView("home");});
  $("save-back").addEventListener("click",function(){showAppView("home");});
  $("save-cancel").addEventListener("click",function(){showAppView("home");});
  $("save-confirm").addEventListener("click",saveCurrentWithoutReset);
  $("save-close-local").addEventListener("click",function(){
    pendingSaveLocalId=null;
    $("save-cloud-note").hidden=true;
    showAppView("home");
    toast("この端末の「過去の大会」に保存しました");
  });
  $("new-room-back").addEventListener("click",function(){showAppView("home");});
  $("new-room-cancel").addEventListener("click",function(){showAppView("home");});
  $("new-room-save-start").addEventListener("click",function(){startNewRoomFlow(true);});
  $("new-room-discard-start").addEventListener("click",function(){startNewRoomFlow(false);});
  $("new-room-proceed-local").addEventListener("click",function(){
    var nextName=$("new-room-tournament-name")?$("new-room-tournament-name").value:"";
    var tplId=$("new-room-template")?$("new-room-template").value:"";
    pendingNewRoomLocalId=null;
    $("new-room-cloud-note").hidden=true;
    resetTournamentForNewRoom(nextName,tplId);
    showAppView("home");
    toast("端末に大会を保存し、新しい大会を始めました");
  });
  function cancelLoadConfirm(){
    var backTo=(pendingLoadContext&&pendingLoadContext.fromFile)?"files":"history";
    pendingLoadContext=null;
    showAppView(backTo);
  }
  $("load-confirm-back").addEventListener("click",cancelLoadConfirm);
  $("load-cancel").addEventListener("click",cancelLoadConfirm);
  $("load-save-and-apply").addEventListener("click",function(){confirmLoadTournament(true);});
  $("load-apply-without-save").addEventListener("click",function(){confirmLoadTournament(false);});
  $("load-proceed-local").addEventListener("click",function(){
    if(!pendingLoadContext)return;
    applyLoadedTournamentState(pendingLoadContext.checkedState);
  });
  $("conflict-banner-open").addEventListener("click",function(){showAppView("conflict");});
  $("conflict-back").addEventListener("click",deferCloudConflict);
  $("conflict-defer").addEventListener("click",deferCloudConflict);
  $("conflict-use-cloud").addEventListener("click",function(){resolveCloudConflict("cloud");});
  $("conflict-use-local").addEventListener("click",function(){resolveCloudConflict("local");});
  var brand=document.querySelector(".brand-link");
  if(brand)brand.addEventListener("click",function(e){e.preventDefault();showAppView("home");});
  if($("recovery-export"))$("recovery-export").addEventListener("click",downloadBrokenRawData);
  if($("recovery-open-history"))$("recovery-open-history").addEventListener("click",function(){showAppView("history");});
  if($("recovery-start-fresh"))$("recovery-start-fresh").addEventListener("click",function(){
    var warnMsg = (loadRecovery && !loadRecovery.backupSaved && !loadRecovery.exported)
      ? "元のデータの控えがまだ保存されていません。元のデータを上書きして新しく始めますか？"
      : "元のデータは退避済みです。新しい初期状態の大会を開始しますか？";
    if(!window.confirm(warnMsg)) return;
    clearLoadRecoveryLock();
    state = freshDefaultState();
    nextId = 1;
    editingId = null;
    closeNewTablePanel();
    syncAutoCounts();
    save();
    renderAll();
    if(cloudClient && cloudUser) loadCloudTournament();
    toast("新しい大会を開始しました");
  });
  if($("recovery-continue"))$("recovery-continue").addEventListener("click",function(){
    if(loadRecovery && !loadRecovery.backupSaved && !loadRecovery.exported){
      if(!window.confirm("元のデータの控えがまだ保存されていません。このまま復元されたデータで続行しますか？")) return;
    }
    clearLoadRecoveryLock();
    save();
    toast("復元されたデータで続行します");
  });
}
function initAppNavigation(){
  bindAppNavigation();
  if(!initialAuthCallback)initialAuthCallback=captureInitialAuthCallback();
  var seen=false;
  try{seen=localStorage.getItem(LANDING_KEY)==="1";}catch(e){}
  if(IS_CHILD)return;
  renderLoadRecoveryBanner();
  if(!seen && !loadRecovery && !(initialAuthCallback&&initialAuthCallback.hasUrlCallback))$("landing").hidden=false;
  else showAppView("home");
}

var nextId = 1;
state.players.forEach(function(p){ if(p.id >= nextId) nextId = p.id + 1; });

/* ---------- 小道具 ---------- */
function $(id){ return document.getElementById(id); }
function esc(s){
  return String(s).replace(/[&<>"']/g, function(c){
    return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
  });
}
function yen(n){ return "¥" + Math.round(n).toLocaleString("ja-JP"); }
function playerById(id){
  for(var i=0;i<state.players.length;i++) if(state.players[i].id === id) return state.players[i];
  return null;
}
function alivePlayers(){ return state.players.filter(function(p){ return !p.busted; }); }
/* エントリー総数 = 登録人数 + REBUY回数（タイマーのENTRIESと同じ分母） */
function entriesCount(){
  return state.players.reduce(function(sum,p){ return sum + 1 + (p.rebuys||0); }, 0);
}
function bustsCount(){
  return state.players.reduce(function(sum,p){ return sum + (p.busts||0); }, 0);
}
/* ADD-ON合計 = 各参加者の回数の合計。
   timer.addons は旧形式（タイマータブで数だけ増減していた頃）の
   誰の分か分からない分で、合計チップが変わらないよう足し込む */
function addonsCount(){
  return (state.timer.addons||0) +
    state.players.reduce(function(sum,p){ return sum + (p.addons||0); }, 0);
}
/* アドオン受付レベル。0は制限なし、1以上は指定レベル終了まで。 */
function addonWindowOpen(){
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
function entryClosed(){ return !!state.noMoreEntry; }
/* 締切時に残っていた人のうち、まだ順位が付いていない人 */
function unrecordedIds(){
  if(!state.noMoreEntry) return [];
  var recorded = {};
  state.finishOrder.forEach(function(id){ recorded[id] = true; });
  return state.noMoreEntry.aliveIds.filter(function(id){ return !recorded[id]; });
}
/* 最後の1人はタップ不要で自動的に1位 */
function winnerId(){
  var left = unrecordedIds();
  return entryClosed() && left.length === 1 ? left[0] : null;
}
/* 次にタップした人の順位（締切時の残り人数が最下位） */
function nextPlace(){
  return state.noMoreEntry
    ? state.noMoreEntry.aliveIds.length - state.finishOrder.length : 0;
}
/* 記録済みの順位を1位から順に [{place, id}]。優勝が決まれば1位も含む */
function recordedPlaces(){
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
function displayName(p){ return p.name && p.name.trim() ? p.name : String(p.no); }
function shuffle(arr){
  var a = arr.slice();
  for(var i=a.length-1;i>0;i--){
    var j = Math.floor(Math.random()*(i+1));
    var t=a[i]; a[i]=a[j]; a[j]=t;
  }
  return a;
}
var toastTimer = null;
function toast(msg){
  var el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ el.classList.remove("show"); }, 2200);
}
function copyText(text, doneMsg){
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
function armButton(btn, label, action){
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

/* ================================================================
   参加者
   ================================================================ */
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
  state.players.push({id: nextId++, no: state.nextNo++, name: name, busted: false, rebuys: 0, busts: 0, addons: 0});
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
    state.players.push({id: nextId++, no: state.nextNo++, name: name, busted: false, rebuys: 0, busts: 0, addons: 0});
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
/* 手入力されていない人数欄は参加者数に自動で追随させる */
function syncAutoCounts(){
  var n = entriesCount();
  if(state.structureEditor && !state.structureEditor.gen.playersManual)
    state.structureEditor.gen.playerCount = n;
  refreshPayoutPercents();
}

/* ================================================================
   席決め
   ================================================================ */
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
function range(a,b){ var r=[]; for(var i=a;i<=b;i++) r.push(i); return r; }

/* 席のない生存者（遅刻・追加・リエントリー）。BUSTした人は対象にしない */
function unseatedAlivePlayers(){
  var seated = {};
  state.tables.forEach(function(t){ t.forEach(function(s){ seated[s.playerId] = true; }); });
  return alivePlayers().filter(function(p){ return !seated[p.id]; });
}
/* 未配席を配席: 既に座っている人は動かさず、席のない人だけを
   一番空いているテーブルから順に入れる。テーブルがなければ作る */
/* 今のテーブルにある空き席の数（BUSTした人の席は空きとして数える） */
function freeSeatCount(){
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

/* 飛んだ人を下位から記録する。結果タブのタップでも、
   参加者・席決めのBUSTでも、締切後はここを通る */
function recordFinish(id){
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
function resetFinishes(){
  state.finishOrder.forEach(unrecordFinish);
  state.finishOrder = [];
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
function addAddon(id){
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
function toggleBust(id){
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
function isSeated(id){
  return state.tables.some(function(t){
    return t.some(function(s){ return s.playerId === id; });
  });
}
/* 離席: バストした人の席を空にする。参加者としては残り、
   参加者タブ（と席決めの「席なし」）からREBUYできる */
function leaveSeat(id){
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
function aliveCounts(){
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

/* ================================================================
   新しいテーブルを作る
   今座っている人の中から移動する人を選んで（手動でも抽選でも）、
   新しいテーブルに配席する。移動しない人の席は一切動かさない。
   選択中の状態は保存せず、この画面を開いている間だけ持つ。
   ================================================================ */
var newTableOpen = false;
var moverSelection = {};   // playerId -> true

function openNewTablePanel(){
  newTableOpen = true;
  moverSelection = {};
  renderSeats();
  var panel = $("new-table-panel");
  if(panel) panel.scrollIntoView({block:"start"});
}
function closeNewTablePanel(){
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
function suggestedMoverCount(){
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
function renderNewTablePanel(){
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

/* ================================================================
   ペイアウト
   ================================================================ */
/* 標準配分（%）。10位までは定番の形、それ以上は緩やかな減衰で生成 */
var STANDARD_PERCENTS = {
  1:[100], 2:[65,35], 3:[50,30,20], 4:[40,27,20,13],
  5:[35,24,17,14,10], 6:[32,22,16,12,10,8],
  7:[30,20,15,12,9,8,6], 8:[28,19,14,11,9,7,6,6],
  9:[26,18,13,11,9,7,6,5,5], 10:[24,16,12,10,9,7,6,6,5,5]
};
function standardPercents(paid){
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
function refreshPayoutPercents(){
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
function payoutAmounts(){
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

/* ================================================================
   ストラクチャー生成
   ================================================================ */
/* 切りのいいブラインド額の候補（BB用） */
var NICE_BB = [2,4,6,8,10,12,16,20,24,30,40,50,60,80,100,120,160,200,240,300,
  400,500,600,800,1000,1200,1600,2000,2400,3000,4000,5000,6000,8000,10000,
  12000,16000,20000,24000,30000,40000,50000,60000,80000,100000];
function snapBB(target, prev){
  /* 候補の中で一番近い額に丸める（切り上げ続けると上がりすぎるため） */
  var best = NICE_BB[0];
  for(var i=0;i<NICE_BB.length;i++){
    if(Math.abs(NICE_BB[i]-target) < Math.abs(best-target)) best = NICE_BB[i];
  }
  /* 前レベルより必ず上げる */
  if(prev && best <= prev){
    var idx = NICE_BB.indexOf(prev);
    best = NICE_BB[Math.min(idx+1, NICE_BB.length-1)];
  }
  return best;
}
/* ================================================================
   名前付きストラクチャー
   編集・生成・保存はストラクチャータブだけ。タイマータブは
   保存済みを選んで適用するだけ（直接編集しない）。
   levels は [分, SB, BB, Ante, ブレイクなら1]。
   ================================================================ */
function defaultGenParams(){
  return {levelMin:30, targetHours:6, breakEvery:4, breakMin:10, startBB:150, minChip:1};
}
function cloneLevels(levels){
  return (Array.isArray(levels) ? levels : []).filter(Array.isArray).map(function(l){ return l.slice(); });
}
function normalizeLevels(levels){
  return (Array.isArray(levels) ? levels : []).filter(Array.isArray).map(function(l){
    return l[4] === 1 ? [Number(l[0])||0, 0, 0, 0, 1]
                      : [Number(l[0])||0, Number(l[1])||0, Number(l[2])||0, Number(l[3])||0, 0];
  });
}
function newStructureId(existing){
  var id;
  do{ id = "s" + Date.now().toString(36) + Math.floor(Math.random()*1e6).toString(36); }
  while((existing || []).some(function(sv){ return sv.id === id; }));
  return id;
}
function uniqueStructureName(existing, base){
  var names = {};
  (existing || []).forEach(function(sv){ names[sv.name] = true; });
  if(!names[base]) return base;
  for(var i=2;;i++){ if(!names[base + " " + i]) return base + " " + i; }
}
function presetSavedStructure(){
  return {
    id: "preset-example", name: "例",
    stack: 300, addonChips: 300, addonUntil: 12,
    gen: defaultGenParams(), levels: timerPresetLevels()
  };
}
/* チップの色・点数と色替え判定 (#50) */
function normalizeChips(arr){
  if(!Array.isArray(arr)) return [];
  var out = [];
  for(var i = 0; i < arr.length && out.length < 20; i++){
    var c = arr[i];
    if(!c || typeof c !== "object" || Array.isArray(c)) continue;
    var val = Number(c.value);
    if(!Number.isFinite(val) || val <= 0) continue;
    var color = (typeof c.color === "string" && /^#[0-9a-fA-F]{6}$/.test(c.color.trim()))
      ? c.color.trim().toLowerCase() : "#888888";
    var colorName = (typeof c.colorName === "string" ? c.colorName.trim() : "").slice(0, 20);
    out.push({ color: color, colorName: colorName, value: val });
  }
  out.sort(function(a, b){ return a.value - b.value; });
  return out;
}
function cloneChips(arr){
  return normalizeChips(arr).map(function(c){
    return { color: c.color, colorName: c.colorName, value: c.value };
  });
}
function computeColorUpChips(levels, curIdx, rawChips){
  var chips = normalizeChips(rawChips);
  if(!chips.length || !Array.isArray(levels) || !levels.length) return null;
  var idx = Math.max(0, Math.min(levels.length - 1, curIdx | 0));
  var isAtBreak = levels[idx] && levels[idx][4] === 1;
  var targetBreakIdx = -1;
  if(isAtBreak){
    targetBreakIdx = idx;
  }else{
    for(var i = idx + 1; i < levels.length; i++){
      if(levels[i][4] === 1){ targetBreakIdx = i; break; }
    }
  }
  if(targetBreakIdx < 0) return null;
  var futureVals = [];
  for(var j = targetBreakIdx + 1; j < levels.length; j++){
    var lv = levels[j];
    if(lv[4] === 1) continue;
    [lv[1], lv[2], lv[3]].forEach(function(v){
      var n = Number(v);
      if(Number.isFinite(n) && n > 0) futureVals.push(n);
    });
  }
  if(!futureVals.length) return null;
  /* 最小の「以降の全ブラインド・アンティを割り切れるチップ」を探し、それより小さいチップだけを色替え対象にする */
  var minKeepIdx = 0;
  for(var k = chips.length - 1; k >= 0; k--){
    var unit = chips[k].value;
    var allDiv = futureVals.every(function(v){
      var r = Math.abs(v / unit - Math.round(v / unit));
      return r < 1e-6;
    });
    if(allDiv){
      minKeepIdx = k;
      break;
    }
  }
  var toRemove = chips.slice(0, minKeepIdx);
  if(!toRemove.length) return null;
  return {
    breakIdx: targetBreakIdx,
    isAtBreak: isAtBreak,
    chipsToRemove: toRemove
  };
}
function chipLabel(c){
  return (c.colorName ? c.colorName + " " : "") + fmtTimerNum(c.value);
}
function renderChipsBar(barId, listId, alertId, levels, curIdx, rawChips){
  var bar = $(barId), list = $(listId), alertEl = $(alertId);
  if(!bar || !list || !alertEl) return;
  var chips = normalizeChips(rawChips);
  if(!chips.length){
    bar.hidden = true;
    list.innerHTML = "";
    alertEl.hidden = true;
    alertEl.textContent = "";
    return;
  }
  var cu = computeColorUpChips(levels, curIdx, chips);
  var cuSet = {};
  if(cu){
    cu.chipsToRemove.forEach(function(c){ cuSet[c.value + "|" + c.colorName] = true; });
  }
  bar.hidden = false;
  list.innerHTML = chips.map(function(c){
    var isCu = !!cuSet[c.value + "|" + c.colorName];
    return '<span class="tm-chip-item' + (isCu ? ' is-colorup' : '') + '">' +
      '<span class="tm-chip-dot" style="background:' + esc(c.color) + '" aria-hidden="true"></span>' +
      (c.colorName ? '<span>' + esc(c.colorName) + '</span>' : '') +
      '<span class="tm-chip-val">' + esc(fmtTimerNum(c.value)) + '</span>' +
      '</span>';
  }).join("");
  if(cu && cu.chipsToRemove.length){
    var names = cu.chipsToRemove.map(chipLabel).join("・");
    alertEl.textContent = cu.isAtBreak
      ? "色替えタイミング: " + names + " を回収してください"
      : "次のブレイクで色替え: " + names;
    alertEl.classList.toggle("is-now", cu.isAtBreak);
    alertEl.hidden = false;
  }else{
    alertEl.hidden = true;
    alertEl.textContent = "";
    alertEl.classList.remove("is-now");
  }
}

function editorFromSaved(sv, playerCount, playersManual){
  return {
    id: sv.id, name: sv.name,
    stack: sv.stack, addonChips: sv.addonChips, addonUntil: sv.addonUntil,
    gen: {
      playerCount: playerCount || 0, playersManual: !!playersManual,
      levelMin: (sv.gen && sv.gen.levelMin) || 30,
      targetHours: (sv.gen && sv.gen.targetHours) || 6,
      breakEvery: (sv.gen && sv.gen.breakEvery) || 4,
      breakMin: sv.gen && sv.gen.breakMin != null ? sv.gen.breakMin : 10,
      startBB: (sv.gen && sv.gen.startBB) || 150,
      minChip: (sv.gen && sv.gen.minChip) || 1
    },
    chips: cloneChips(sv.chips),
    levels: cloneLevels(sv.levels)
  };
}
function savedById(id){
  var found = null;
  (state.savedStructures || []).forEach(function(sv){ if(sv.id === id) found = sv; });
  return found;
}
function activeTournamentName(targetState){
  var st = targetState || state;
  var manual = String((st && st.tournamentName) || "").trim();
  if(manual) return manual;
  return structureNameOfState(st) || "ポーカートーナメント";
}
function syncTournamentNameUI(){
  var effective = activeTournamentName();
  var fallback = structureNameOfState(state) || "ポーカートーナメント";
  var shareName = $("share-tournament-name");
  if(shareName) shareName.textContent = effective;
  var inp = $("tournament-name-input");
  if(inp){
    inp.placeholder = "未入力時: " + fallback;
    if(document.activeElement !== inp){
      inp.value = state.tournamentName || "";
    }
  }
}
/* 保存・適用できる形か。問題なければ空文字 */
function structureIssue(levels){
  if(!levels || !levels.length) return "レベルがありません";
  var play = 0;
  for(var i=0;i<levels.length;i++){
    var l = levels[i];
    if(!(Number(l[0]) >= 1)) return (i+1) + "行目の時間が1分未満です";
    if(l[4] !== 1){
      play++;
      if(!(Number(l[2]) > 0)) return "レベル" + play + "のBBを入れてください";
    }
  }
  if(!play) return "ブレイクだけでは保存できません";
  return "";
}
function structureSummaryText(levels, stack){
  var play = levels.filter(function(l){ return l[4] !== 1; }).length;
  var total = levels.reduce(function(a,l){ return a + (Number(l[0])||0); }, 0);
  return play + "レベル / 約" + fmtClock(total) +
    (stack ? " / スタック" + fmtTimerNum(stack) : "");
}
/* 下書きが保存済みと違うか（生成の参加人数は文脈なので除く） */
function editorDirty(){
  var ed = state.structureEditor;
  if(!ed) return false;
  var sv = ed.id ? savedById(ed.id) : null;
  if(!sv) return true;
  return JSON.stringify({
      name: ed.name, stack: ed.stack, addonChips: ed.addonChips,
      addonUntil: ed.addonUntil,
      gen: {levelMin:ed.gen.levelMin, targetHours:ed.gen.targetHours,
            breakEvery:ed.gen.breakEvery, breakMin:ed.gen.breakMin},
      levels: normalizeLevels(ed.levels)
    }) !== JSON.stringify({
      name: sv.name, stack: sv.stack, addonChips: sv.addonChips,
      addonUntil: sv.addonUntil, gen: sv.gen,
      levels: normalizeLevels(sv.levels)
    });
}
function snapBlindStep(raw, minChip, minAllowed){
  var chip = Math.max(1, Math.round(Number(minChip) || 1));
  var step = chip * 2; /* SB=BB/2 も最小チップの倍数になるように BB は 2*minChip の倍数で揃える */
  var base = Math.max(Number(minAllowed) || step, Number(raw) || step);
  var nice = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 16, 20, 25, 30, 40, 50, 60, 80, 100];
  var scaled = base / chip;
  var exp = Math.pow(10, Math.floor(Math.log10(Math.max(1, scaled))));
  var best = null;
  for(var p = exp / 10; p <= exp * 100 && best == null; p *= 10){
    for(var i = 0; i < nice.length; i++){
      var cand = Math.round(nice[i] * p) * chip;
      if(cand >= base && cand % step === 0){
        best = cand;
        break;
      }
    }
  }
  if(best == null){
    best = Math.ceil(base / step) * step;
  }
  return Math.max(step, best);
}
/* 生成は下書きの表に入れるだけ。保存・適用は別操作 */
function generateStructure(){
  var ed = state.structureEditor, gen = ed.gen;
  var stack = Math.max(1, Number(ed.stack) || 300);
  var players = Math.max(2, Number(gen.playerCount) || 2);
  var levelMin = Math.max(1, Number(gen.levelMin) || 30);
  var targetMin = Math.max(levelMin, (Number(gen.targetHours) || 6) * 60);
  var breakEvery = Math.max(1, Number(gen.breakEvery) || 4);
  var breakMin = Math.max(0, Number(gen.breakMin) || 0);
  var startBBCount = Math.max(10, Math.min(1000, Number(gen.startBB) || 150));
  var minChip = Math.max(1, Math.round(Number(gen.minChip) || 1));

  /* 目標時間に収まるレベル数を数える（ブレイク込み） */
  var levelCount = 0, elapsed = 0;
  while(true){
    var need = levelMin + ((levelCount > 0 && levelCount % breakEvery === 0) ? breakMin : 0);
    if(elapsed + need > targetMin && levelCount >= 1) break;
    elapsed += need; levelCount++;
    if(levelCount >= 60) break;
  }

  var step = minChip * 2;
  var startBB = snapBlindStep(Math.max(step, stack / startBBCount), minChip, step);
  /* 最終レベルの目安: 総チップの1/20 ≒ ヘッズアップ平均スタック10BB */
  var totalChips = stack * players;
  var targetFinalBB = Math.max(startBB * 2, totalChips / 20);
  var rawGrowth = levelCount > 1 ? Math.pow(targetFinalBB / startBB, 1 / (levelCount - 1)) : 1.4;
  var growth = Math.min(2.0, Math.max(1.2, rawGrowth));

  var levels = [], bb = startBB;
  for(var lv = 1; lv <= levelCount; lv++){
    if(lv > 1 && (lv - 1) % breakEvery === 0 && breakMin > 0)
      levels.push([breakMin, 0, 0, 0, 1]);
    if(lv > 1){
      var nextTarget = startBB * Math.pow(growth, lv - 1);
      bb = snapBlindStep(nextTarget, minChip, bb + step);
    }
    levels.push([levelMin, bb / 2, bb, bb, 0]);
  }
  ed.levels = levels;

  var warnEl = $("gen-warn");
  if(warnEl){
    if(bb < targetFinalBB * 0.65 || rawGrowth > 2.0){
      warnEl.textContent = "設定した総時間では終盤の目安ブラインド（BB " + fmtTimerNum(Math.round(targetFinalBB)) +
        " 前後）まで上げきれない可能性があります。目標時間または開始BB数・1レベルの時間を見直してください。";
      warnEl.hidden = false;
    }else{
      warnEl.textContent = "";
      warnEl.hidden = true;
    }
  }
  save(); renderAll();
  renderStructureEditor(true);
  toast(levelCount + "レベル（" + fmtTimerNum(startBB / 2) + "/" + fmtTimerNum(startBB) + "〜）で生成しました");
}
function fmtClock(min){
  var h = Math.floor(min/60), m = min%60;
  return h + ":" + (m<10?"0":"") + m;
}
function fmtBlind(n){ return Number.isInteger(n) ? String(n) : String(n); }

/* ================================================================
   タイマー（単体タイマー同期版から移植。運営操作のみ、閲覧同期は除く）
   レベル形式は単体版と同じ [分, SB, BB, Ante, ブレイクなら1]。
   ENTRIES / BUSTS は参加者データから算出し、REBUYで分母が増える。
   ================================================================ */
function timerPresetLevels(){
  var blinds = [
    [1,2],[2,3],[2,4],[3,6],[4,8],[5,10],[6,12],[8,16],[10,20],[12,24],
    [15,30],[20,40],[25,50],[30,60],[40,80],[50,100],[60,120],[80,160],
    [100,200],[120,240],[150,300],[200,400],[250,500],[300,600],[500,1000]
  ];
  var out = [];
  blinds.forEach(function(b, i){
    out.push([30, b[0], b[1], b[1], 0]);
    if(i===3)  out.push([10,0,0,0,1]);
    if(i===7)  out.push([10,0,0,0,1]);
    if(i===11) out.push([120,0,0,0,1]);
    if(i===17) out.push([10,0,0,0,1]);
  });
  return out;
}
function timerDefaultState(){
  return {
    name: "例",
    stack: 300, addonChips: 300, addonUntil: 12, addons: 0,
    levels: timerPresetLevels(),
    lv: 0, running: false, endsAt: null, remainMs: null,
    scheduledStartAt: null, autoStart: false,
    chips: []
  };
}
/* ストラクチャータブの生成結果 -> タイマーのレベル形式 */
function structureLevelsToTimer(st){
  return (Array.isArray(st && st.levels) ? st.levels : []).filter(isPlainObject).map(function(l){
    return l.isBreak ? [l.minutes,0,0,0,1]
                     : [st.levelMin, l.sb, l.bb, l.ante, 0];
  });
}
function timerLevelDurMs(idx){
  var L = state.timer.levels[idx];
  return L ? Math.max(0, L[0]||0) * 60000 : 0;
}
/* 現在時刻での実効状態（単体版と同じく決定的にレベルを進める） */
function timerEffective(now){
  var t = state.timer, idx = t.lv, finished = false;
  if(!Array.isArray(t.levels) || !t.levels.length){
    t.levels = timerPresetLevels();
    t.lv = 0;
  }
  idx = Math.min(Math.max(0, Number(idx)||0), t.levels.length-1);
  if(t.running && t.endsAt != null){
    var ends = t.endsAt;
    while(now >= ends){
      idx++;
      if(idx >= t.levels.length){ finished = true; idx = t.levels.length - 1; ends = now; break; }
      ends += timerLevelDurMs(idx);
    }
    return {idx:idx, remainMs: finished ? 0 : ends - now, endsAt:ends,
            finished:finished, running:!finished};
  }
  return {idx:idx,
          remainMs: t.remainMs != null ? t.remainMs : timerLevelDurMs(idx),
          endsAt:null, finished:false, running:false};
}
function timerNextBreakMs(now){
  var eff = timerEffective(now);
  if(eff.finished) return null;
  if(state.timer.levels[eff.idx] && state.timer.levels[eff.idx][4] === 1) return 0;
  var total = eff.remainMs;
  for(var i=eff.idx+1;i<state.timer.levels.length;i++){
    if(state.timer.levels[i][4] === 1) return total;
    total += timerLevelDurMs(i);
  }
  return null;
}
function fmtTimerClock(ms){
  if(ms == null || isNaN(ms)) return "--:--";
  var s = Math.max(0, Math.ceil(ms/1000));
  var h = Math.floor(s/3600), m = Math.floor((s%3600)/60), ss = s%60;
  function pad(x){ return (x<10?"0":"") + x; }
  return h > 0 ? h + ":" + pad(m) + ":" + pad(ss) : pad(m) + ":" + pad(ss);
}
function fmtTimerNum(n){ return Number(n||0).toLocaleString("en-US"); }

/* ---- 通知音エンジン (#10) ---- */
var SOUND_SETTINGS_KEY = "dealth-sound-settings-v1";
var CHILD_SOUND_KEY = "dealth-child-sound-v1";
var CHILD_WAKELOCK_KEY = "dealth-child-wakelock-v1";
var tmAudioCtx = null;
var timerLastFinished = false;
var timerWarn1mPlayedIdx = -1;
var childTimerLastFinished = false;

function readSoundSettings(){
  var def = {enabled: true, volume: 0.7, warn1m: true};
  try{
    var raw = JSON.parse(localStorage.getItem(SOUND_SETTINGS_KEY) || "null");
    if(!isPlainObject(raw)) return def;
    return {
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
      volume: (typeof raw.volume === "number" && Number.isFinite(raw.volume))
        ? Math.min(1, Math.max(0, raw.volume)) : 0.7,
      warn1m: typeof raw.warn1m === "boolean" ? raw.warn1m : true
    };
  }catch(e){ return def; }
}
function saveSoundSettings(s){
  try{ localStorage.setItem(SOUND_SETTINGS_KEY, JSON.stringify(s)); }catch(e){}
}
function readChildSoundEnabled(){
  try{ return localStorage.getItem(CHILD_SOUND_KEY) === "1"; }catch(e){ return false; }
}
function saveChildSoundEnabled(on){
  try{ localStorage.setItem(CHILD_SOUND_KEY, on ? "1" : "0"); }catch(e){}
}
function readChildWakeLockEnabled(){
  try{ return localStorage.getItem(CHILD_WAKELOCK_KEY) === "1"; }catch(e){ return false; }
}
function saveChildWakeLockEnabled(on){
  try{ localStorage.setItem(CHILD_WAKELOCK_KEY, on ? "1" : "0"); }catch(e){}
}
function setSoundBlockedHint(blocked){
  var el = IS_CHILD ? $("child-sound-blocked-note") : $("tm-sound-blocked-note");
  if(el) el.hidden = !blocked;
}
function unlockTimerAudio(){
  try{
    if(navigator.audioSession && "type" in navigator.audioSession){
      navigator.audioSession.type = "playback";
    }
  }catch(e){}
  try{
    var AC = window.AudioContext || window.webkitAudioContext;
    if(!AC) return false;
    if(!tmAudioCtx) tmAudioCtx = new AC();
    if(tmAudioCtx.state === "suspended"){
      tmAudioCtx.resume().then(function(){
        setSoundBlockedHint(false);
      }).catch(function(){});
    }else{
      setSoundBlockedHint(false);
    }
    return true;
  }catch(e){ return false; }
}
function playTimerSound(kind, isChild){
  var vol = 0.7;
  if(isChild){
    if(!readChildSoundEnabled()) return;
  }else{
    var s = readSoundSettings();
    if(!s.enabled) return;
    vol = s.volume;
  }
  if(vol <= 0) return;
  if(!unlockTimerAudio() || !tmAudioCtx || tmAudioCtx.state === "suspended"){
    setSoundBlockedHint(true);
    return;
  }
  setSoundBlockedHint(false);
  var now = tmAudioCtx.currentTime;
  var tones = kind === "warn1m" ? [[880, 0, 0.14]]
    : kind === "break" ? [[660, 0, 0.18], [523, 0.22, 0.28]]
    : kind === "finish" ? [[523, 0, 0.2], [659, 0.2, 0.2], [784, 0.4, 0.45]]
    : [[587, 0, 0.16], [880, 0.18, 0.34]];
  tones.forEach(function(spec){
    var osc = tmAudioCtx.createOscillator();
    var gain = tmAudioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(spec[0], now + spec[1]);
    gain.gain.setValueAtTime(0.0001, now + spec[1]);
    gain.gain.linearRampToValueAtTime(vol * 0.35, now + spec[1] + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + spec[1] + spec[2]);
    osc.connect(gain);
    gain.connect(tmAudioCtx.destination);
    osc.start(now + spec[1]);
    osc.stop(now + spec[1] + spec[2] + 0.02);
  });
}
function syncSoundSettingsUI(){
  var s = readSoundSettings();
  if($("tm-sound-enabled")) $("tm-sound-enabled").checked = s.enabled;
  if($("tm-sound-warn1m")) $("tm-sound-warn1m").checked = s.warn1m;
  if($("tm-sound-volume")) $("tm-sound-volume").value = String(Math.round(s.volume * 100));
  if($("tm-sound-volume-val")) $("tm-sound-volume-val").textContent = Math.round(s.volume * 100) + "%";
}

/* ---- 画面スリープ防止（Screen Wake Lock API） (#13) ---- */
var wakeLockSentinel = null;
var wakeLockWanted = false;
function setWakeLockNote(msg){
  var el = IS_CHILD ? $("child-wakelock-note") : $("tm-wakelock-note");
  if(!el) return;
  if(msg){
    el.textContent = msg;
    el.hidden = false;
  }else{
    el.textContent = "";
    el.hidden = true;
  }
}
async function syncWakeLock(shouldKeepAwake){
  wakeLockWanted = !!shouldKeepAwake;
  if(!wakeLockWanted){
    if(wakeLockSentinel){
      try{ await wakeLockSentinel.release(); }catch(e){}
      wakeLockSentinel = null;
    }
    setWakeLockNote("");
    return;
  }
  if(!("wakeLock" in navigator) || !navigator.wakeLock || typeof navigator.wakeLock.request !== "function"){
    setWakeLockNote("この端末・ブラウザは画面の常時点灯に対応していません。端末の自動ロックをオフにしてください。");
    return;
  }
  if(document.visibilityState !== "visible") return;
  if(wakeLockSentinel && !wakeLockSentinel.released) return;
  try{
    wakeLockSentinel = await navigator.wakeLock.request("screen");
    setWakeLockNote("");
    wakeLockSentinel.addEventListener("release", function(){
      wakeLockSentinel = null;
    });
  }catch(e){
    setWakeLockNote("画面の常時点灯を開始できませんでした（省電力モード等の可能性があります）。端末の自動ロックをオフにしてください。");
  }
}
document.addEventListener("visibilitychange", function(){
  if(document.visibilityState === "visible" && wakeLockWanted){
    syncWakeLock(true);
  }
});

var timerLastIdx = -1;
var tmJumpManual = false;
var timerConfirmHandlers = null;
var structureUndoSnapshot = null;
var structureUndoTimer = null;

function formatTimerLevelLabel(levels, idx){
  var arr = Array.isArray(levels) ? levels : [];
  if(!arr.length || idx < 0 || idx >= arr.length) return "LEVEL 1";
  if(arr[idx][4] === 1) return "BREAK（" + arr[idx][0] + "分）";
  var pn = 0;
  for(var i = 0; i <= idx; i++){
    if(arr[i] && arr[i][4] !== 1) pn++;
  }
  return "LEVEL " + pn + "（" + fmtTimerNum(arr[idx][1]) + "/" + fmtTimerNum(arr[idx][2]) + "）";
}
function isTimerInProgress(now){
  var t = state.timer;
  var eff = timerEffective(now || Date.now());
  if(eff.finished) return false;
  var dur = timerLevelDurMs(eff.idx);
  return eff.running || eff.idx > 0 || (t.remainMs != null && t.remainMs < dur);
}
function closeTimerConfirm(){
  var modal = $("timer-confirm-modal");
  if(modal) modal.hidden = true;
  timerConfirmHandlers = null;
}
function openTimerConfirm(opts){
  var modal = $("timer-confirm-modal");
  if(!modal) return;
  $("timer-confirm-title").textContent = opts.title || "確認";
  $("timer-confirm-body").textContent = opts.body || "";
  var okBtn = $("timer-confirm-ok");
  okBtn.textContent = opts.okLabel || "実行する";
  okBtn.className = opts.okDanger ? "danger" : "primary";
  var altBtn = $("timer-confirm-alt");
  if(opts.altLabel && typeof opts.onAlt === "function"){
    altBtn.textContent = opts.altLabel;
    altBtn.hidden = false;
  }else{
    altBtn.hidden = true;
  }
  $("timer-confirm-cancel").textContent = opts.cancelLabel || "キャンセル";
  timerConfirmHandlers = {
    onOk: opts.onOk || null,
    onAlt: opts.onAlt || null,
    onCancel: opts.onCancel || null
  };
  modal.hidden = false;
  okBtn.focus();
}
function hideStructureUndoBanner(){
  structureUndoSnapshot = null;
  clearTimeout(structureUndoTimer);
  var banner = $("tm-structure-undo-banner");
  if(banner) banner.hidden = true;
}
function showStructureUndoBanner(prevSnap, nextName){
  structureUndoSnapshot = prevSnap;
  clearTimeout(structureUndoTimer);
  var banner = $("tm-structure-undo-banner");
  var text = $("tm-structure-undo-text");
  if(text) text.textContent = "「" + nextName + "」に切り替えました。誤って切り替えた場合は元に戻せます。";
  if(banner) banner.hidden = false;
  structureUndoTimer = setTimeout(hideStructureUndoBanner, 30000);
}
function restoreStructureUndo(){
  if(!structureUndoSnapshot) return;
  var snap = structureUndoSnapshot;
  hideStructureUndoBanner();
  var t = state.timer;
  t.levels = normalizeLevels(snap.levels);
  t.stack = snap.stack;
  t.addonChips = snap.addonChips;
  t.addonUntil = snap.addonUntil;
  t.appliedStructureId = snap.appliedStructureId;
  t.appliedStructureName = snap.appliedStructureName;
  t.chips = cloneChips(snap.chips);
  t.lv = Math.min(Math.max(0, snap.lv), t.levels.length - 1);
  if(snap.running && snap.remainMs != null){
    t.running = true;
    t.endsAt = Date.now() + Math.max(0, snap.remainMs);
    t.remainMs = null;
  }else{
    t.running = false;
    t.endsAt = null;
    t.remainMs = snap.remainMs;
  }
  tmJumpManual = false;
  timerLastIdx = t.lv;
  save(); renderAll();
  toast("前のストラクチャー・レベル・残り時間に戻しました");
}

/* 終了予定時刻・次のブレイク時刻・開始前カウントダウン計算 (#43, #44) */
function fmtTimeOfDay(ms){
  var d = new Date(ms);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
function fmtDateTimeLabel(ms){
  var d = new Date(ms);
  return (d.getMonth() + 1) + "/" + d.getDate() + " " + fmtTimeOfDay(ms);
}
function formatDatetimeLocalValue(ms){
  var d = new Date(ms);
  return d.getFullYear() + "-" +
    String(d.getMonth() + 1).padStart(2, "0") + "-" +
    String(d.getDate()).padStart(2, "0") + "T" +
    String(d.getHours()).padStart(2, "0") + ":" +
    String(d.getMinutes()).padStart(2, "0");
}
function isBeforeTimerStart(t, eff){
  if(!t || !t.levels || !t.levels.length || eff.finished) return false;
  var dur0 = timerLevelDurMs(0);
  return !t.running && eff.idx === 0 && (t.remainMs == null || t.remainMs >= dur0);
}
function computeTimerSchedule(now, eff){
  var t = state.timer;
  var levels = t.levels || [];
  var rows = [];
  if(!levels.length || eff.finished){
    return { rows: rows, nextBreakAt: null, estEndAt: now, isBeforeStart: false, usesScheduledStart: false };
  }
  var isBeforeStart = isBeforeTimerStart(t, eff);
  var usesScheduledStart = isBeforeStart && typeof t.scheduledStartAt === "number" &&
    Number.isFinite(t.scheduledStartAt) && now < t.scheduledStartAt;
  var cursor = usesScheduledStart ? t.scheduledStartAt : now;
  var playNo = 0;
  for(var p = 0; p < eff.idx; p++){
    if(levels[p][4] !== 1) playNo++;
  }
  var nextBreakAt = null;
  for(var i = eff.idx; i < levels.length; i++){
    var lv = levels[i];
    var isBrk = lv[4] === 1;
    if(!isBrk) playNo++;
    var durMs = (i === eff.idx && !usesScheduledStart) ? Math.max(0, eff.remainMs) : (Number(lv[0]) || 0) * 60000;
    var startAt = cursor;
    var endAt = cursor + durMs;
    if(i > eff.idx && isBrk && nextBreakAt === null) nextBreakAt = startAt;
    rows.push({
      idx: i,
      label: isBrk ? "BREAK" : "LV " + playNo,
      isBreak: isBrk,
      durMin: Number(lv[0]) || 0,
      sb: lv[1],
      bb: lv[2],
      ante: lv[3],
      startAt: startAt,
      endAt: endAt,
      isCurrent: i === eff.idx
    });
    cursor = endAt;
  }
  return {
    rows: rows,
    nextBreakAt: nextBreakAt,
    estEndAt: cursor,
    isBeforeStart: isBeforeStart,
    usesScheduledStart: usesScheduledStart
  };
}
var lastScheduleSig = "";
function syncScheduledStartInputs(){
  var inp = $("tm-start-at");
  var autoChk = $("tm-auto-start");
  var t = state.timer;
  if(inp && document.activeElement !== inp){
    var nextVal = (typeof t.scheduledStartAt === "number" && Number.isFinite(t.scheduledStartAt))
      ? formatDatetimeLocalValue(t.scheduledStartAt) : "";
    if(inp.value !== nextVal) inp.value = nextVal;
  }
  if(autoChk && document.activeElement !== autoChk){
    autoChk.checked = !!t.autoStart;
  }
}

function updateMiniTimerBar(eff, L, isBreak, playNo, isPaused, countdownMs){
  var lvEl = $("mini-timer-level");
  var stEl = $("mini-timer-state");
  var clkEl = $("mini-timer-clock");
  var blEl = $("mini-timer-blinds");
  var playEl = $("mini-timer-play");
  if(!lvEl || !clkEl || !blEl || !playEl) return;
  if(countdownMs != null){
    lvEl.textContent = "開始まで";
    lvEl.classList.remove("is-break");
    if(stEl){
      stEl.textContent = state.timer.autoStart ? "自動開始" : "開始待ち";
      stEl.hidden = false;
    }
    clkEl.textContent = fmtTimerClock(countdownMs);
    blEl.textContent = L && L[4] !== 1 ? fmtTimerNum(L[1]) + " / " + fmtTimerNum(L[2]) : "—";
    playEl.textContent = "▶";
    playEl.setAttribute("aria-label", "タイマー開始");
    playEl.classList.remove("is-running");
    return;
  }
  lvEl.textContent = eff.finished ? "FINISHED" : isBreak ? "BREAK" : "LEVEL " + playNo;
  lvEl.classList.toggle("is-break", !!isBreak && !eff.finished);
  if(stEl){
    if(eff.finished){
      stEl.textContent = "終了";
      stEl.hidden = false;
    }else if(isPaused){
      stEl.textContent = "一時停止";
      stEl.hidden = false;
    }else if(!eff.running){
      stEl.textContent = "開始前";
      stEl.hidden = false;
    }else{
      stEl.hidden = true;
    }
  }
  clkEl.textContent = fmtTimerClock(eff.remainMs);
  blEl.textContent = (isBreak || eff.finished || !L) ? "—" : fmtTimerNum(L[1]) + " / " + fmtTimerNum(L[2]);
  playEl.textContent = eff.running ? "❚❚" : "▶";
  playEl.setAttribute("aria-label", eff.running ? "タイマー一時停止" : "タイマー開始");
  playEl.classList.toggle("is-running", !!eff.running);
}

function renderTimer(){
  var t = state.timer;
  if(!t.levels.length) return;
  var now = Date.now();
  var eff = timerEffective(now);

  /* 開始予定時刻の自動開始・カウントダウン判定 (#44) */
  var countdownMs = null;
  var startStatusMsg = "";
  if(isBeforeTimerStart(t, eff) && typeof t.scheduledStartAt === "number" && Number.isFinite(t.scheduledStartAt)){
    if(now < t.scheduledStartAt){
      countdownMs = t.scheduledStartAt - now;
      startStatusMsg = "開始予定: " + fmtDateTimeLabel(t.scheduledStartAt) +
        (t.autoStart ? "（時刻になると自動で開始します）" : "（時刻になったら再生ボタンで開始）");
    }else if(t.autoStart){
      t.running = true;
      t.endsAt = t.scheduledStartAt + timerLevelDurMs(0);
      t.remainMs = null;
      t.scheduledStartAt = null;
      save();
      eff = timerEffective(now);
      if(!IS_CHILD) syncWakeLock(true);
    }else{
      startStatusMsg = "開始予定時刻（" + fmtDateTimeLabel(t.scheduledStartAt) + "）です。再生ボタンを押して開始してください。";
    }
  }
  syncScheduledStartInputs();
  var statusEl = $("tm-start-at-status");
  if(statusEl){
    statusEl.hidden = !startStatusMsg;
    if(startStatusMsg) statusEl.textContent = startStatusMsg;
  }

  var L = t.levels[eff.idx];
  var isBreak = L && L[4] === 1;
  var playNo = 0, playNumbers = [];
  t.levels.forEach(function(lv, i){ if(lv[4] !== 1) playNo++; playNumbers[i] = playNo; });

  $("tm-title").textContent = activeTournamentName();
  var tournamentTitle=activeTournamentName();
  if(tournamentTitle){
    var browserTitle=tournamentTitle+" — DEALTH";
    if(document.title!==browserTitle)document.title=browserTitle;
  }
  $("tm-level").textContent = countdownMs != null ? "開始まで"
    : eff.finished ? "FINISHED"
    : isBreak ? "BREAK" : "LEVEL " + playNumbers[eff.idx];
  var dur = timerLevelDurMs(eff.idx);
  var isPaused = !t.running && !eff.finished && t.remainMs != null && t.remainMs < dur;
  $("tm-paused").hidden = !isPaused;
  var clockEl = $("tm-clock");
  clockEl.textContent = fmtTimerClock(countdownMs != null ? countdownMs : eff.remainMs);

  /* レベル切替・ブレイク開始／終了・最終レベル終了の点滅と通知音（手動移動時は鳴らさない） */
  if(eff.finished && !timerLastFinished && timerLastIdx !== -1){
    clockEl.classList.remove("flash"); void clockEl.offsetWidth; clockEl.classList.add("flash");
    if(t.running) playTimerSound("finish", false);
  }else if(timerLastIdx !== -1 && eff.idx !== timerLastIdx){
    clockEl.classList.remove("flash"); void clockEl.offsetWidth; clockEl.classList.add("flash");
    if(t.running){
      playTimerSound(isBreak ? "break" : "level", false);
    }
    timerWarn1mPlayedIdx = -1;
  }else if(eff.running && !isBreak && !eff.finished && dur > 60000 &&
           eff.remainMs <= 60000 && eff.remainMs > 55000 && timerWarn1mPlayedIdx !== eff.idx){
    timerWarn1mPlayedIdx = eff.idx;
    if(readSoundSettings().warn1m) playTimerSound("warn1m", false);
  }
  timerLastIdx = eff.idx;
  timerLastFinished = !!eff.finished;

  if(!IS_CHILD){
    var wantWake = !!eff.running;
    if(wantWake !== wakeLockWanted) syncWakeLock(wantWake);
  }
  updateMiniTimerBar(eff, L, isBreak, playNumbers[eff.idx] || 1, isPaused, countdownMs);

  $("tm-progress").style.width =
    (countdownMs != null ? "0%" :
      (dur > 0 ? Math.max(0, Math.min(100, 100*(1 - eff.remainMs/dur))) : 100) + "%");

  if(isBreak || eff.finished){
    $("tm-blinds").textContent = "—";
    $("tm-ante").textContent = "—";
  }else{
    $("tm-blinds").textContent = fmtTimerNum(L[1]) + " / " + fmtTimerNum(L[2]);
    $("tm-ante").textContent = fmtTimerNum(L[3]);
  }
  var nxt = null;
  for(var j=eff.idx+1;j<t.levels.length;j++){
    if(t.levels[j][4] !== 1){ nxt = t.levels[j]; break; }
  }
  $("tm-next").textContent = nxt
    ? fmtTimerNum(nxt[1]) + " / " + fmtTimerNum(nxt[2]) + " (" + fmtTimerNum(nxt[3]) + ")"
    : "—";
  renderChipsBar("tm-chips-bar", "tm-chips-list", "tm-colorup-alert", t.levels, eff.idx, t.chips);

  /* カウンターは参加者データ連動。REBUYでENTRIES（分母）が増える */
  var ent = entriesCount(), bust = bustsCount(), remain = alivePlayers().length;
  var nb = timerNextBreakMs(now);
  var sched = computeTimerSchedule(now, eff);
  $("tm-next-break").textContent = nb == null ? "—" : fmtTimerClock(nb);
  var nbAtEl = $("tm-next-break-at");
  if(nbAtEl){
    if(eff.finished || nb == null){
      nbAtEl.textContent = "";
    }else if(isBreak){
      nbAtEl.textContent = "ブレイク中";
    }else if(sched.nextBreakAt != null){
      nbAtEl.textContent = "予定 " + fmtTimeOfDay(sched.nextBreakAt);
    }else{
      nbAtEl.textContent = "";
    }
  }
  var estEndEl = $("tm-est-end");
  var estEndNoteEl = $("tm-est-end-note");
  if(estEndEl){
    estEndEl.textContent = eff.finished ? "終了" : fmtTimeOfDay(sched.estEndAt);
  }
  if(estEndNoteEl){
    if(eff.finished){
      estEndNoteEl.textContent = "";
    }else if(sched.isBeforeStart && !sched.usesScheduledStart){
      estEndNoteEl.textContent = "予定（今すぐ開始した場合）";
    }else{
      estEndNoteEl.textContent = "予定";
    }
  }
  var schedListEl = $("tm-schedule-list");
  var schedNoteEl = $("tm-schedule-note");
  if(schedListEl){
    var sig = eff.finished ? "fin" : sched.rows.map(function(r){
      return r.idx + ":" + fmtTimeOfDay(r.startAt) + ":" + r.durMin + ":" + r.sb + "/" + r.bb + "/" + r.ante;
    }).join("|");
    if(sig !== lastScheduleSig){
      lastScheduleSig = sig;
      if(schedNoteEl){
        schedNoteEl.textContent = eff.finished ? "すべてのレベルが終了しました。"
          : (sched.isBeforeStart && !sched.usesScheduledStart
              ? "今すぐ開始した場合の予定時刻です（最終レベル終了予定 " + fmtTimeOfDay(sched.estEndAt) + "）。"
              : "現在の残り時間から計算した予定時刻です（最終レベル終了予定 " + fmtTimeOfDay(sched.estEndAt) + "）。");
      }
      if(eff.finished || !sched.rows.length){
        schedListEl.innerHTML = "";
      }else{
        var sh = '<table class="tm-schedule-table"><thead><tr><th>時刻</th><th>レベル</th><th>ブラインド (BB Ante)</th><th>時間</th></tr></thead><tbody>';
        sched.rows.forEach(function(r){
          sh += '<tr class="' + (r.isCurrent ? 'is-current ' : '') + (r.isBreak ? 'is-break' : '') + '">' +
            '<td>' + fmtTimeOfDay(r.startAt) + '</td>' +
            '<td>' + esc(r.label) + '</td>' +
            '<td>' + (r.isBreak ? "ブレイク" : esc(fmtTimerNum(r.sb) + " / " + fmtTimerNum(r.bb) + (Number(r.ante) ? " (" + fmtTimerNum(r.ante) + ")" : ""))) + '</td>' +
            '<td>' + r.durMin + '分</td></tr>';
        });
        sh += '</tbody></table>';
        schedListEl.innerHTML = sh;
      }
    }
  }
  $("tm-players").textContent = remain;
  $("tm-players-sub").textContent = "/ " + ent;
  var addonTotal = addonsCount();
  var totalChips = ent * (t.stack||0) + addonTotal * (t.addonChips||0);
  $("tm-avg").textContent = remain > 0 ? fmtTimerNum(Math.round(totalChips/remain)) : "0";
  $("tm-entries").textContent = ent;
  $("tm-addons").textContent = addonTotal;
  $("tm-start-stack").textContent = fmtTimerNum(t.stack);
  $("tm-total-chips").textContent = fmtTimerNum(totalChips);
  $("tm-cnt-entries").textContent = ent;
  $("tm-cnt-busts").textContent = bust;
  $("tm-cnt-addons").textContent = addonTotal;

  $("tm-play").textContent = t.running ? "❚❚" : "▶";
  $("tm-play").setAttribute("aria-label", t.running ? "Pause" : "Start");
  /* ジャンプ先リスト: 運営が手動で選んだ間だけその選択を保ち、未選択時は現在のレベルへ追随する（#73） */
  var sel = $("tm-jump"), cur = sel.value;
  var needsRebuild = sel.options.length !== t.levels.length;
  if(!needsRebuild){
    var pnChk = 0;
    for(var oi = 0; oi < t.levels.length; oi++){
      var lChk = t.levels[oi];
      var expected = lChk[4] === 1
        ? "BREAK (" + lChk[0] + "分)"
        : "LEVEL " + (++pnChk) + " — " + fmtTimerNum(lChk[1]) + "/" + fmtTimerNum(lChk[2]) + " (" + lChk[0] + "分)";
      if(!sel.options[oi] || sel.options[oi].textContent !== expected){ needsRebuild = true; break; }
    }
  }
  if(needsRebuild){
    sel.innerHTML = "";
    var pn = 0;
    t.levels.forEach(function(lv, i){
      var opt = document.createElement("option");
      opt.value = i;
      if(lv[4] === 1) opt.textContent = "BREAK (" + lv[0] + "分)";
      else { pn++; opt.textContent = "LEVEL " + pn + " — " + fmtTimerNum(lv[1]) + "/" +
        fmtTimerNum(lv[2]) + " (" + lv[0] + "分)"; }
      sel.appendChild(opt);
    });
  }
  if(tmJumpManual && cur !== "" && Number(cur) < t.levels.length){
    sel.value = cur;
  }else if(document.activeElement !== sel){
    sel.value = String(eff.idx);
  }
}
function timerFreeze(){
  var eff = timerEffective(Date.now()), t = state.timer;
  t.lv = eff.idx;
  if(t.running){ t.endsAt = eff.endsAt; t.remainMs = null; }
  else { t.remainMs = eff.remainMs; t.endsAt = null; }
  if(eff.finished){ t.running = false; t.remainMs = 0; t.endsAt = null; }
}
function toggleTimerPlay(){
  unlockTimerAudio();
  timerFreeze();
  var t = state.timer;
  if(t.running){
    t.running = false;
    t.remainMs = Math.max(0, (t.endsAt || Date.now()) - Date.now());
    t.endsAt = null;
  }else{
    var remain = t.remainMs != null ? t.remainMs : timerLevelDurMs(t.lv);
    if(remain <= 0) remain = timerLevelDurMs(t.lv);
    t.running = true;
    t.endsAt = Date.now() + remain;
    t.remainMs = null;
    t.scheduledStartAt = null;
  }
  save(); renderTimer();
  syncWakeLock(!!t.running);
}
function timerGoto(idx, autoStart){
  var t = state.timer;
  idx = Math.max(0, Math.min(t.levels.length - 1, idx));
  t.lv = idx;
  t.remainMs = timerLevelDurMs(idx);
  if(idx > 0 || autoStart || t.running) t.scheduledStartAt = null;
  if(autoStart || t.running){
    t.running = true;
    t.endsAt = Date.now() + t.remainMs;
    t.remainMs = null;
  }else t.endsAt = null;
  tmJumpManual = false;
  /* 手動で移動したときは通知音を鳴らさない */
  timerLastIdx = idx;
  timerLastFinished = false;
  timerWarn1mPlayedIdx = -1;
  save(); renderTimer();
  syncWakeLock(!!t.running);
}
/* 残り時間の±1分調整・直接入力（動作／停止の状態は変えず、1分未満でのマイナスは0秒止め） (#42) */
function adjustTimerRemainMs(deltaMs){
  var now = Date.now();
  var eff = timerEffective(now);
  var t = state.timer;
  if(eff.finished){
    toast("全レベルが終了しています");
    return;
  }
  t.lv = eff.idx;
  var minRemain = (eff.running && deltaMs < 0) ? 1000 : 0;
  var nextRemain = Math.max(minRemain, eff.remainMs + deltaMs);
  if(eff.running){
    t.endsAt = now + nextRemain;
    t.remainMs = null;
  }else{
    t.remainMs = nextRemain;
    t.endsAt = null;
  }
  timerWarn1mPlayedIdx = -1;
  save(); renderTimer();
}
function parseRemainTimeInput(raw){
  var s = String(raw || "").trim();
  if(!s) return null;
  if(/^\d+$/.test(s)){
    var minsOnly = Number(s);
    return Number.isFinite(minsOnly) && minsOnly >= 0 && minsOnly <= 600 ? minsOnly * 60000 : null;
  }
  var m = s.match(/^(\d{1,3}):([0-5]?\d)$/);
  if(m){
    return (Number(m[1]) * 60 + Number(m[2])) * 1000;
  }
  var mh = s.match(/^(\d{1,2}):([0-5]?\d):([0-5]?\d)$/);
  if(mh){
    return (Number(mh[1]) * 3600 + Number(mh[2]) * 60 + Number(mh[3])) * 1000;
  }
  return null;
}
function setTimerRemainFromInput(raw){
  var ms = parseRemainTimeInput(raw);
  if(ms == null){
    toast("MM:SS（例: 15:00）または分数で入力してください");
    return false;
  }
  var now = Date.now();
  var eff = timerEffective(now);
  var t = state.timer;
  t.lv = eff.idx;
  var nextMs = (eff.running && ms === 0) ? 1000 : ms;
  if(eff.running){
    t.endsAt = now + nextMs;
    t.remainMs = null;
  }else{
    t.remainMs = nextMs;
    t.endsAt = null;
  }
  timerWarn1mPlayedIdx = -1;
  save(); renderTimer();
  toast("残り時間を " + fmtTimerClock(nextMs) + " に設定しました");
  return true;
}

/* 全画面表示ボード: Fullscreen API が使えない環境では CSS 固定表示へフォールバック (#14) */
var activeFallbackFsBoard = null;
function syncFullscreenButtons(){
  var nativeFs = document.fullscreenElement || document.webkitFullscreenElement || null;
  [["tm-board","tm-fullscreen-btn"],["child-board","child-fullscreen-btn"]].forEach(function(pair){
    var b = $(pair[0]), btn = $(pair[1]);
    if(!b || !btn) return;
    var on = nativeFs === b || activeFallbackFsBoard === b;
    b.classList.toggle("is-fullscreen", activeFallbackFsBoard === b);
    btn.textContent = on ? "終了" : "全画面";
    btn.setAttribute("aria-label", on ? "全画面を終了" : "全画面表示");
  });
}
function exitBoardFullscreen(){
  var nativeFs = document.fullscreenElement || document.webkitFullscreenElement || null;
  if(nativeFs){
    if(document.exitFullscreen) document.exitFullscreen().catch(function(){});
    else if(document.webkitExitFullscreen) document.webkitExitFullscreen();
  }
  activeFallbackFsBoard = null;
  syncFullscreenButtons();
}
function toggleBoardFullscreen(boardEl){
  if(!boardEl) return;
  var nativeFs = document.fullscreenElement || document.webkitFullscreenElement || null;
  if(nativeFs === boardEl || activeFallbackFsBoard === boardEl){
    exitBoardFullscreen();
    return;
  }
  var req = boardEl.requestFullscreen || boardEl.webkitRequestFullscreen;
  if(typeof req === "function"){
    try{
      var p = req.call(boardEl);
      if(p && typeof p.catch === "function"){
        p.catch(function(){
          activeFallbackFsBoard = boardEl;
          syncFullscreenButtons();
        });
      }
      return;
    }catch(e){}
  }
  activeFallbackFsBoard = boardEl;
  syncFullscreenButtons();
}
document.addEventListener("fullscreenchange", syncFullscreenButtons);
document.addEventListener("webkitfullscreenchange", syncFullscreenButtons);
/* 保存済みストラクチャーをタイマーに適用。keepCurrentLevel=true なら今のレベルと残り時間を保つ（#12） */
function applySavedStructure(sv, keepCurrentLevel){
  var t = state.timer;
  var now = Date.now();
  var eff = timerEffective(now);
  var prevSnap = {
    levels: cloneLevels(t.levels),
    stack: t.stack,
    addonChips: t.addonChips,
    addonUntil: t.addonUntil,
    appliedStructureId: t.appliedStructureId || null,
    appliedStructureName: t.appliedStructureName || "",
    chips: cloneChips(t.chips),
    lv: eff.idx,
    remainMs: eff.remainMs,
    running: eff.running
  };
  var wasInProgress = isTimerInProgress(now);
  t.levels = normalizeLevels(sv.levels);
  t.stack = sv.stack;
  t.addonChips = sv.addonChips;
  t.addonUntil = sv.addonUntil;
  t.appliedStructureId = sv.id;
  t.appliedStructureName = sv.name;
  t.chips = cloneChips(sv.chips);
  if(keepCurrentLevel && wasInProgress){
    var nextLv = Math.min(eff.idx, t.levels.length - 1);
    var nextDur = timerLevelDurMs(nextLv);
    var keepRemain = Math.min(Math.max(0, eff.remainMs), nextDur);
    t.lv = nextLv;
    if(eff.running){
      t.running = true;
      t.endsAt = now + keepRemain;
      t.remainMs = null;
    }else{
      t.running = false;
      t.endsAt = null;
      t.remainMs = keepRemain;
    }
  }else{
    t.lv = 0; t.running = false; t.endsAt = null; t.remainMs = null;
  }
  tmJumpManual = false;
  timerLastIdx = keepCurrentLevel ? t.lv : -1;
  save(); renderAll();
  if(wasInProgress){
    showStructureUndoBanner(prevSnap, sv.name);
  }else{
    hideStructureUndoBanner();
  }
  toast(keepCurrentLevel
    ? "今のレベルを保ったまま「" + sv.name + "」に切り替えました"
    : "「" + sv.name + "」をタイマーに適用しました");
}

/* ---- ストラクチャータブ: 保存済み一覧 ---- */
var pendingDeleteId = null, pendingDeleteTimer = null;
var pendingLoadId = null, pendingLoadTimer = null;
function renderSavedStructures(){
  var box = $("saved-structures");
  if(!state.savedStructures.length){
    box.innerHTML = '<div class="empty">保存済みストラクチャーはありません</div>';
    return;
  }
  box.innerHTML = state.savedStructures.map(function(sv){
    var badges = "";
    if(state.structureEditor && state.structureEditor.id === sv.id)
      badges += '<span class="badge">編集中</span>';
    if(state.timer.appliedStructureId === sv.id)
      badges += '<span class="badge dim">タイマー適用中</span>';
    var delLabel = pendingDeleteId === sv.id ? "もう一度押すと削除" : "削除";
    return '<div class="saved-row"><div class="saved-main">' +
      '<div class="saved-name">' + esc(sv.name) + badges + '</div>' +
      '<div class="saved-meta">' + esc(structureSummaryText(sv.levels, sv.stack)) + '</div></div>' +
      '<div class="saved-actions">' +
      '<button class="mini" data-edit-structure="' + esc(sv.id) + '">編集</button>' +
      '<button class="mini ghost" data-duplicate-structure="' + esc(sv.id) + '">複製</button>' +
      '<button class="mini ' + (pendingDeleteId === sv.id ? "danger" : "ghost") +
        '" data-delete-structure="' + esc(sv.id) + '">' + delLabel + '</button>' +
      '</div></div>';
  }).join("");
}

/* ---- ストラクチャータブ: 編集（下書き） ---- */
function renderEditorMeta(){
  var ed = state.structureEditor;
  var dirty = editorDirty();
  $("editor-status").textContent = !ed.id
    ? "未保存（新規）"
    : dirty ? "未保存の変更あり" : "保存済み";
  $("editor-summary").textContent = structureSummaryText(ed.levels, ed.stack);
  document.querySelectorAll(".ed-save-btn").forEach(function(b){
    b.textContent = ed.id ? "上書き保存" : "名前を付けて保存";
  });
}
function renderStructureEditor(force){
  var ed = state.structureEditor;
  if(!ed) return;
  renderEditorMeta();
  /* 入力中の欄は書き戻さない（打っている途中で消えないように）。
     下書き自体は入力のたびに更新済み */
  var panel = $("panel-structure");
  var active = document.activeElement;
  if(!force && active && panel.contains(active) &&
     (active.tagName === "INPUT" || active.tagName === "SELECT")) return;

  if(document.activeElement !== $("ed-name")) $("ed-name").value = ed.name;
  $("ed-stack").value = ed.stack;
  $("ed-addon-chips").value = ed.addonChips;
  $("gen-players").value = ed.gen.playerCount || "";
  $("gen-level-min").value = ed.gen.levelMin;
  $("gen-target-hours").value = ed.gen.targetHours;
  $("gen-break-every").value = ed.gen.breakEvery;
  $("gen-break-min").value = ed.gen.breakMin;
  if($("gen-start-bb")) $("gen-start-bb").value = ed.gen.startBB || 150;
  if($("gen-min-chip")) $("gen-min-chip").value = ed.gen.minChip || 1;

  var until = $("ed-addon-until");
  until.innerHTML = "";
  var playCount = ed.levels.filter(function(l){ return l[4] !== 1; }).length;
  var maxUntil = Math.max(playCount, ed.addonUntil || 0);
  for(var i=1;i<=maxUntil;i++){
    var o = document.createElement("option");
    o.value = i; o.textContent = "LEVEL " + i + " 終了まで";
    until.appendChild(o);
  }
  var oEnd = document.createElement("option");
  oEnd.value = 0; oEnd.textContent = "制限なし";
  until.appendChild(oEnd);
  until.value = String(ed.addonUntil || 0);

  var chipsBody = $("ed-chips-body");
  if(chipsBody){
    if(!Array.isArray(ed.chips)) ed.chips = [];
    chipsBody.innerHTML = ed.chips.length ? ed.chips.map(function(c, ci){
      return '<tr>' +
        '<td><input type="color" data-chip-idx="' + ci + '" data-chip-field="color" value="' + esc(c.color || "#ffffff") + '" aria-label="チップの色 ' + (ci+1) + '行目" /></td>' +
        '<td><input type="text" maxlength="20" placeholder="例: 白" data-chip-idx="' + ci + '" data-chip-field="colorName" value="' + esc(c.colorName || "") + '" aria-label="チップの色名 ' + (ci+1) + '行目" /></td>' +
        '<td><input type="number" min="1" step="any" inputmode="decimal" placeholder="100" data-chip-idx="' + ci + '" data-chip-field="value" value="' + esc(c.value > 0 ? String(c.value) : "") + '" aria-label="チップの点数 ' + (ci+1) + '行目" /></td>' +
        '<td><button type="button" class="mini ghost" data-chip-del="' + ci + '" aria-label="' + (ci+1) + '行目のチップを削除">×</button></td>' +
        '</tr>';
    }).join("") : '<tr><td colspan="4" class="hint" style="text-align:center;padding:8px">未登録（「＋ チップ追加」から登録できます）</td></tr>';
  }

  var body = $("ed-struct-body");
  body.innerHTML = "";
  var pn = 0;
  ed.levels.forEach(function(lv, idx){
    var isBrk = lv[4] === 1;
    var tr = document.createElement("tr");
    if(isBrk) tr.className = "is-break";
    var tdLv = document.createElement("td");
    tdLv.textContent = isBrk ? "BRK" : String(++pn);
    tr.appendChild(tdLv);
    [[0,lv[0],false],[1,lv[1],isBrk],[2,lv[2],isBrk],[3,lv[3],isBrk]]
    .forEach(function(spec){
      var td = document.createElement("td");
      var inp = document.createElement("input");
      inp.type = "number"; inp.min = "0"; inp.step = spec[0] === 0 ? "1" : "any";
      inp.inputMode = spec[0] === 0 ? "numeric" : "decimal";
      inp.dataset.idx = idx; inp.dataset.col = spec[0];
      inp.value = spec[1]; inp.disabled = spec[2];
      inp.setAttribute("aria-label",
        ["時間（分）","SB","BB","ANTE"][spec[0]] + " " + (idx+1) + "行目");
      td.appendChild(inp);
      tr.appendChild(td);
    });
    var tdKind = document.createElement("td");
    var btnKind = document.createElement("button");
    btnKind.type = "button"; btnKind.className = "rowbtn";
    btnKind.dataset.kind = idx;
    btnKind.textContent = isBrk ? "ブレイク" : "レベル";
    tdKind.appendChild(btnKind);
    tr.appendChild(tdKind);
    var tdOps = document.createElement("td");
    var ops = document.createElement("div");
    ops.className = "struct-ops";
    [["up","↑","上へ"],["down","↓","下へ"],["del","×","行を削除"]].forEach(function(spec){
      var b = document.createElement("button");
      b.type = "button"; b.dataset.op = spec[0]; b.dataset.idx = idx;
      b.textContent = spec[1];
      b.setAttribute("aria-label", (idx+1) + "行目を" + spec[2]);
      if(spec[0] === "up" && idx === 0) b.disabled = true;
      if(spec[0] === "down" && idx === ed.levels.length - 1) b.disabled = true;
      if(spec[0] === "del" && ed.levels.length <= 1) b.disabled = true;
      ops.appendChild(b);
    });
    tdOps.appendChild(ops);
    tr.appendChild(tdOps);
    body.appendChild(tr);
  });
}

/* 下書きを名前付きで保存する。asNew なら常に新規として保存 */
function saveEditorStructure(asNew){
  var ed = state.structureEditor;
  var name = (ed.name || "").trim();
  if(!name){
    toast("ストラクチャー名を入れてください");
    $("ed-name").focus();
    return false;
  }
  var issue = structureIssue(ed.levels);
  if(issue){ toast(issue); return false; }
  var targetId = (!asNew && ed.id && savedById(ed.id)) ? ed.id : null;
  var dup = state.savedStructures.some(function(sv){
    return sv.name === name && sv.id !== targetId;
  });
  if(dup){
    toast("「" + name + "」は既にあります。名前を変えるか、そのストラクチャーを編集してください");
    return false;
  }
  var record = {
    id: targetId || newStructureId(state.savedStructures),
    name: name, stack: ed.stack, addonChips: ed.addonChips,
    addonUntil: ed.addonUntil,
    gen: {levelMin:ed.gen.levelMin, targetHours:ed.gen.targetHours,
          breakEvery:ed.gen.breakEvery, breakMin:ed.gen.breakMin,
          startBB:ed.gen.startBB||150, minChip:ed.gen.minChip||1},
    chips: normalizeChips(ed.chips),
    levels: normalizeLevels(ed.levels)
  };
  if(targetId){
    state.savedStructures = state.savedStructures.map(function(sv){
      return sv.id === targetId ? record : sv;
    });
  }else{
    state.savedStructures.push(record);
  }
  ed.id = record.id;
  ed.name = record.name;
  ed.chips = cloneChips(record.chips);
  ed.levels = cloneLevels(record.levels);
  save(); renderAll();
  renderStructureEditor(true);
  toast("「" + name + "」を保存しました。タイマータブで選んで適用できます");
  return true;
}

/* ---- タイマータブ: 選択・適用 ---- */
function renderTimerStructure(){
  var t = state.timer;
  var applied = t.appliedStructureId ? savedById(t.appliedStructureId) : null;
  $("tm-applied-name").textContent =
    applied ? applied.name
    : t.appliedStructureName ? t.appliedStructureName + "（削除済み）"
    : "未適用";
  $("tm-applied-summary").textContent = structureSummaryText(t.levels, t.stack);
  /* 保存済みを直しただけではタイマーは変わらないので、その差を出す */
  var differs = applied && (
    JSON.stringify(normalizeLevels(applied.levels)) !== JSON.stringify(normalizeLevels(t.levels)) ||
    applied.stack !== t.stack || applied.addonChips !== t.addonChips ||
    applied.addonUntil !== t.addonUntil);
  $("tm-applied-diff").hidden = !differs;

  var sel = $("tm-structure-select");
  var cur = sel.value;
  sel.innerHTML = "";
  if(!state.savedStructures.length){
    var o0 = document.createElement("option");
    o0.value = ""; o0.textContent = "保存済みストラクチャーがありません";
    sel.appendChild(o0);
  }
  state.savedStructures.forEach(function(sv){
    var o = document.createElement("option");
    o.value = sv.id;
    o.textContent = sv.name + "（" + structureSummaryText(sv.levels, sv.stack) + "）";
    sel.appendChild(o);
  });
  if(cur && savedById(cur)) sel.value = cur;
  else if(t.appliedStructureId && savedById(t.appliedStructureId))
    sel.value = t.appliedStructureId;
}

/* ================================================================
   描画
   ================================================================ */
function renderStats(){
  $("st-entries").textContent = entriesCount();
  $("st-remaining").textContent = alivePlayers().length;
  $("st-tables").textContent = state.tables.length;
  /* 空き席 = テーブル数×1テーブルの席数 − 座っている生存者
     （BUST・離席した人の席は空き。未配席の配席可否と同じ数え方） */
  $("st-empty-seats").textContent = freeSeatCount();
}
/* NO MORE ENTRY の状態と、締切後の追加系コントロールの無効化 */
var noMoreArmed = false, noMoreArmTimer = null;
var cancelCloseArmed = false, cancelCloseArmTimer = null;
function disarmEntryClose(){
  noMoreArmed = false; cancelCloseArmed = false;
  clearTimeout(noMoreArmTimer); clearTimeout(cancelCloseArmTimer);
}
function renderEntryClose(){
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
function renderPlayers(){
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
function renderSeats(){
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
function seatOf(playerId){
  for(var ti=0; ti<state.tables.length; ti++){
    for(var i=0; i<state.tables[ti].length; i++){
      if(state.tables[ti][i].playerId === playerId) return {ti:ti, entry:state.tables[ti][i]};
    }
  }
  return null;
}
function seatSinglePlayerRandom(playerId){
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
function renderPayout(){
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
function renderStructure(){
  renderSavedStructures();
  renderStructureEditor(false);
}
function renderResults(){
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
function renderAll(){
  renderStats(); renderEntryClose(); renderPlayers(); renderSeats();
  renderTimer(); renderTimerStructure(); syncTournamentNameUI();
  renderPayout(); renderStructure(); renderResults();
}

/* ================================================================
   操作の配線
   ================================================================ */
/* タブ切替 */
document.querySelectorAll("nav.tabs button").forEach(function(btn){
  btn.addEventListener("click", function(){
    document.querySelectorAll("nav.tabs button").forEach(function(b){
      b.setAttribute("aria-selected", b === btn ? "true" : "false");
    });
    document.querySelectorAll("section.panel").forEach(function(p){ p.classList.remove("on"); });
    $("panel-" + btn.dataset.tab).classList.add("on");
    window.scrollTo(0,0);
  });
});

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

/* タイマー */
syncSoundSettingsUI();
$("tm-play").addEventListener("click", toggleTimerPlay);
if($("mini-timer-play"))$("mini-timer-play").addEventListener("click", toggleTimerPlay);
if($("mini-timer-open"))$("mini-timer-open").addEventListener("click", function(){
  document.querySelector('nav.tabs button[data-tab="timer"]').click();
});
if($("tm-sound-enabled"))$("tm-sound-enabled").addEventListener("change", function(){
  var s = readSoundSettings();
  s.enabled = this.checked;
  saveSoundSettings(s);
  if(s.enabled) unlockTimerAudio();
});
if($("tm-sound-warn1m"))$("tm-sound-warn1m").addEventListener("change", function(){
  var s = readSoundSettings();
  s.warn1m = this.checked;
  saveSoundSettings(s);
  if(s.warn1m) unlockTimerAudio();
});
if($("tm-sound-volume"))$("tm-sound-volume").addEventListener("input", function(){
  var s = readSoundSettings();
  s.volume = Math.min(1, Math.max(0, Number(this.value) / 100));
  saveSoundSettings(s);
  if($("tm-sound-volume-val")) $("tm-sound-volume-val").textContent = Math.round(s.volume * 100) + "%";
});
if($("tm-sound-test"))$("tm-sound-test").addEventListener("click", function(){
  unlockTimerAudio();
  var prev = readSoundSettings();
  if(!prev.enabled){
    toast("通知音がオフになっています。オンにしてお試しください");
    return;
  }
  playTimerSound("level", false);
});
if($("tm-minus-1m"))$("tm-minus-1m").addEventListener("click", function(){
  adjustTimerRemainMs(-60000);
});
if($("tm-plus-1m"))$("tm-plus-1m").addEventListener("click", function(){
  adjustTimerRemainMs(60000);
});
if($("tm-set-time-btn"))$("tm-set-time-btn").addEventListener("click", function(){
  var inp = $("tm-set-time");
  if(inp && setTimerRemainFromInput(inp.value)) inp.value = "";
});
if($("tm-set-time"))$("tm-set-time").addEventListener("keydown", function(e){
  if(e.key === "Enter"){
    e.preventDefault();
    if(setTimerRemainFromInput(this.value)) this.value = "";
  }
});
if($("tm-fullscreen-btn"))$("tm-fullscreen-btn").addEventListener("click", function(){
  toggleBoardFullscreen($("tm-board"));
});
if($("tm-start-at-apply"))$("tm-start-at-apply").addEventListener("click", function(){
  var inp = $("tm-start-at");
  if(!inp || !inp.value){
    toast("開始予定時刻を入力してください");
    return;
  }
  var ms = new Date(inp.value).getTime();
  if(!Number.isFinite(ms)){
    toast("開始予定時刻の形式を確認してください");
    return;
  }
  if(state.timer.running){
    toast("タイマー進行中は開始予定時刻を設定できません。停止してリセットしてから設定してください");
    return;
  }
  state.timer.scheduledStartAt = ms;
  state.timer.autoStart = !!($("tm-auto-start") && $("tm-auto-start").checked);
  save(); renderTimer();
  toast("開始予定時刻を " + fmtDateTimeLabel(ms) + " に設定しました");
});
if($("tm-start-at-clear"))$("tm-start-at-clear").addEventListener("click", function(){
  state.timer.scheduledStartAt = null;
  if($("tm-start-at")) $("tm-start-at").value = "";
  save(); renderTimer();
  toast("開始予定時刻を解除しました");
});
if($("tm-auto-start"))$("tm-auto-start").addEventListener("change", function(){
  state.timer.autoStart = !!this.checked;
  save(); renderTimer();
});
/* タイマー用キーボードショートカット (#69) */
document.addEventListener("keydown", function(e){
  var modal = $("timer-confirm-modal");
  var modalOpen = !!(modal && !modal.hidden);
  if(e.key === "Escape"){
    if(modalOpen){
      e.preventDefault();
      var onCancel = timerConfirmHandlers && timerConfirmHandlers.onCancel;
      closeTimerConfirm();
      if(typeof onCancel === "function") onCancel();
      return;
    }
    var nativeFs = document.fullscreenElement || document.webkitFullscreenElement || null;
    if(nativeFs || activeFallbackFsBoard){
      e.preventDefault();
      exitBoardFullscreen();
    }
    return;
  }
  if(modalOpen || e.ctrlKey || e.metaKey || e.altKey) return;
  var target = e.target;
  var tag = target && target.tagName ? target.tagName.toUpperCase() : "";
  if(tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (target && target.isContentEditable)){
    return;
  }
  if(e.key === "f" || e.key === "F"){
    e.preventDefault();
    toggleBoardFullscreen(IS_CHILD ? $("child-board") : $("tm-board"));
    return;
  }
  if(IS_CHILD) return;
  if(tag === "BUTTON" || tag === "A") return;
  if(e.key === " " || e.code === "Space"){
    e.preventDefault();
    toggleTimerPlay();
    return;
  }
  if(e.key === "ArrowLeft" || e.key === "ArrowRight"){
    e.preventDefault();
    var eff = timerEffective(Date.now());
    var delta = e.key === "ArrowLeft" ? -1 : 1;
    var nextIdx = Math.max(0, Math.min(state.timer.levels.length - 1, eff.idx + delta));
    if(nextIdx === eff.idx) return;
    var nextLabel = formatTimerLevelLabel(state.timer.levels, nextIdx);
    openTimerConfirm({
      title: delta < 0 ? "前のレベルに戻りますか？" : "次のレベルへ進みますか？",
      body: formatTimerLevelLabel(state.timer.levels, eff.idx) + " から " + nextLabel + " へ移動します。",
      okLabel: delta < 0 ? "前のレベルへ" : "次のレベルへ",
      onOk: function(){ timerGoto(nextIdx, false); }
    });
  }
});
$("tm-next-btn").addEventListener("click", function(){
  timerGoto(timerEffective(Date.now()).idx + 1, false);
});
$("tm-prev").addEventListener("click", function(){
  timerGoto(timerEffective(Date.now()).idx - 1, false);
});
$("tm-reset").addEventListener("click", function(){
  timerGoto(timerEffective(Date.now()).idx, false);
});
$("tm-jump").addEventListener("change", function(){
  tmJumpManual = true;
});
$("tm-jump-btn").addEventListener("click", function(){
  var targetIdx = Number($("tm-jump").value);
  if(isNaN(targetIdx) || targetIdx < 0 || targetIdx >= state.timer.levels.length) return;
  var now = Date.now();
  var eff = timerEffective(now);
  var targetLabel = formatTimerLevelLabel(state.timer.levels, targetIdx);
  var targetDur = fmtTimerClock(timerLevelDurMs(targetIdx));
  if(isTimerInProgress(now)){
    var curLabel = formatTimerLevelLabel(state.timer.levels, eff.idx);
    openTimerConfirm({
      title: "指定レベルから開始しますか？",
      body: "現在の " + curLabel + "（残り " + fmtTimerClock(eff.remainMs) + "）から " +
        targetLabel + " へ移動します。残り時間は最初から（" + targetDur + "）になります。",
      okLabel: "このレベルで開始",
      onOk: function(){ timerGoto(targetIdx, true); }
    });
    return;
  }
  timerGoto(targetIdx, true);
});
/* 保存済みストラクチャーの選択: 進行中／途中停止中は確認モーダルを表示（#12） */
$("tm-structure-select").addEventListener("change", function(){
  var sel = this;
  var sv = savedById(sel.value);
  if(!sv) return;
  var prevId = state.timer.appliedStructureId || "";
  var now = Date.now();
  if(!isTimerInProgress(now)){
    applySavedStructure(sv, false);
    return;
  }
  var eff = timerEffective(now);
  var curLabel = formatTimerLevelLabel(state.timer.levels, eff.idx);
  openTimerConfirm({
    title: "ストラクチャーを切り替えますか？",
    body: "現在 " + curLabel + "（残り " + fmtTimerClock(eff.remainMs) + "）です。「" + sv.name +
      "」を最初から適用すると、レベル1の停止状態にリセットされます。",
    okLabel: "最初から適用する",
    okDanger: true,
    altLabel: "今のレベルを保って切り替える",
    onOk: function(){ applySavedStructure(sv, false); },
    onAlt: function(){ applySavedStructure(sv, true); },
    onCancel: function(){
      if(prevId && savedById(prevId)) sel.value = prevId;
      else renderTimerStructure();
    }
  });
});
$("tm-structure-undo-btn").addEventListener("click", restoreStructureUndo);
$("tm-structure-undo-dismiss").addEventListener("click", hideStructureUndoBanner);
$("timer-confirm-ok").addEventListener("click", function(){
  var h = timerConfirmHandlers;
  closeTimerConfirm();
  if(h && typeof h.onOk === "function") h.onOk();
});
$("timer-confirm-alt").addEventListener("click", function(){
  var h = timerConfirmHandlers;
  closeTimerConfirm();
  if(h && typeof h.onAlt === "function") h.onAlt();
});
$("timer-confirm-cancel").addEventListener("click", function(){
  var h = timerConfirmHandlers;
  closeTimerConfirm();
  if(h && typeof h.onCancel === "function") h.onCancel();
});
$("timer-confirm-modal").addEventListener("click", function(e){
  if(e.target !== this) return;
  var h = timerConfirmHandlers;
  closeTimerConfirm();
  if(h && typeof h.onCancel === "function") h.onCancel();
});
$("tm-edit-structure").addEventListener("click", function(){
  document.querySelector('nav.tabs button[data-tab="structure"]').click();
});
$("tournament-name-input").addEventListener("input", function(){
  state.tournamentName = this.value;
  state.tournamentNameManual = !!this.value.trim();
  save();
  renderTimer();
  syncTournamentNameUI();
});
$("tournament-name-input").addEventListener("change", function(){
  state.tournamentName = this.value.trim();
  state.tournamentNameManual = !!state.tournamentName;
  this.value = state.tournamentName;
  save();
  renderTimer();
  syncTournamentNameUI();
});
$("tournament-name-input").addEventListener("keydown", function(e){
  if(e.key === "Enter") this.blur();
});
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

/* ストラクチャー（編集・生成・保存はここだけ） */
$("saved-structures").addEventListener("click", function(e){
  var editBtn = e.target.closest("[data-edit-structure]");
  var dupBtn = e.target.closest("[data-duplicate-structure]");
  var delBtn = e.target.closest("[data-delete-structure]");
  if(editBtn){
    var sv = savedById(editBtn.dataset.editStructure);
    if(!sv) return;
    if(state.structureEditor.id === sv.id && !editorDirty()){
      toast("「" + sv.name + "」を編集中です");
      return;
    }
    /* 未保存の下書きを上書きで消さないよう、2回押しで読み込む */
    if(editorDirty() && pendingLoadId !== sv.id){
      pendingLoadId = sv.id;
      clearTimeout(pendingLoadTimer);
      pendingLoadTimer = setTimeout(function(){ pendingLoadId = null; }, 4000);
      toast("未保存の変更があります。もう一度「編集」を押すと「" + sv.name + "」を読み込みます");
      return;
    }
    pendingLoadId = null;
    var keepPlayers = state.structureEditor.gen.playerCount;
    var keepManual = state.structureEditor.gen.playersManual;
    state.structureEditor = editorFromSaved(sv, keepPlayers, keepManual);
    save(); renderAll(); renderStructureEditor(true);
    toast("「" + sv.name + "」を読み込みました");
  }else if(dupBtn){
    var src = savedById(dupBtn.dataset.duplicateStructure);
    if(!src) return;
    var srcGen = src.gen || defaultGenParams();
    var copy = {
      id: newStructureId(state.savedStructures),
      name: uniqueStructureName(state.savedStructures, src.name + " コピー"),
      stack: src.stack, addonChips: src.addonChips, addonUntil: src.addonUntil,
      gen: {levelMin:srcGen.levelMin || 30, targetHours:srcGen.targetHours || 6,
            breakEvery:srcGen.breakEvery || 4,
            breakMin:srcGen.breakMin != null ? srcGen.breakMin : 10},
      levels: cloneLevels(src.levels)
    };
    state.savedStructures.push(copy);
    save(); renderAll();
    toast("「" + copy.name + "」を作りました");
  }else if(delBtn){
    var target = savedById(delBtn.dataset.deleteStructure);
    if(!target) return;
    if(pendingDeleteId !== target.id){
      pendingDeleteId = target.id;
      clearTimeout(pendingDeleteTimer);
      pendingDeleteTimer = setTimeout(function(){
        pendingDeleteId = null; renderSavedStructures();
      }, 4000);
      renderSavedStructures();
      return;
    }
    clearTimeout(pendingDeleteTimer);
    pendingDeleteId = null;
    state.savedStructures = state.savedStructures.filter(function(x){ return x.id !== target.id; });
    /* 編集中・適用中の内容自体は残す（下書きは未保存、タイマーはそのまま） */
    if(state.structureEditor.id === target.id) state.structureEditor.id = null;
    if(state.timer.appliedStructureId === target.id){
      state.timer.appliedStructureId = null;
      state.timer.appliedStructureName = target.name;
    }
    save(); renderAll(); renderStructureEditor(true);
    toast("「" + target.name + "」を削除しました");
  }
});
$("ed-new").addEventListener("click", function(){
  if(editorDirty() && pendingLoadId !== "__new__"){
    pendingLoadId = "__new__";
    clearTimeout(pendingLoadTimer);
    pendingLoadTimer = setTimeout(function(){ pendingLoadId = null; }, 4000);
    toast("未保存の変更があります。もう一度押すと新規作成します");
    return;
  }
  pendingLoadId = null;
  var keepPlayers = state.structureEditor.gen.playerCount;
  var keepManual = state.structureEditor.gen.playersManual;
  state.structureEditor = {
    id: null, name: "", stack: 300, addonChips: 300, addonUntil: 0,
    gen: {playerCount: keepPlayers, playersManual: keepManual,
          levelMin:30, targetHours:6, breakEvery:4, breakMin:10,
          startBB:150, minChip:1},
    chips: [],
    levels: [[30,1,2,2,0]]
  };
  save(); renderAll(); renderStructureEditor(true);
  $("ed-name").focus();
  toast("新しいストラクチャーを編集中です。生成するか、レベルを足して名前をつけて保存してください");
});
/* 下書きの欄は入力のたびに下書きへ写す（保存は明示操作） */
$("ed-name").addEventListener("input", function(){
  state.structureEditor.name = this.value;
  save(); renderEditorMeta();
});
[["ed-stack","stack"],["ed-addon-chips","addonChips"]].forEach(function(pair){
  $(pair[0]).addEventListener("input", function(){
    state.structureEditor[pair[1]] = Math.max(0, Number(this.value)||0);
    save(); renderEditorMeta();
  });
});
$("ed-addon-until").addEventListener("change", function(){
  state.structureEditor.addonUntil = Number(this.value)||0;
  save(); renderEditorMeta();
});
[["gen-level-min","levelMin"],["gen-target-hours","targetHours"],
 ["gen-break-every","breakEvery"],["gen-break-min","breakMin"],
 ["gen-start-bb","startBB"],["gen-min-chip","minChip"]].forEach(function(pair){
  $(pair[0]).addEventListener("input", function(){
    state.structureEditor.gen[pair[1]] = Number(this.value)||0;
    save(); renderEditorMeta();
  });
});
$("gen-players").addEventListener("input", function(){
  state.structureEditor.gen.playerCount = Math.max(0, Number(this.value)||0);
  state.structureEditor.gen.playersManual = true;
  save(); renderEditorMeta();
});
$("generate-structure").addEventListener("click", generateStructure);
/* レベル表の編集: 値・種別・並び替え・削除 */
$("ed-struct-body").addEventListener("input", function(e){
  var inp = e.target.closest("input[data-col]");
  if(!inp) return;
  var idx = Number(inp.dataset.idx), col = Number(inp.dataset.col);
  var row = state.structureEditor.levels[idx];
  if(!row) return;
  row[col] = Math.max(0, Number(inp.value)||0);
  /* BBを入力すると ANTE に同じ値が自動で入る（逆はしない） */
  if(col === 2){
    row[3] = row[2];
    var ante = inp.closest("tr").querySelector('input[data-col="3"]');
    if(ante) ante.value = inp.value;
  }
  save(); renderEditorMeta();
});
$("ed-struct-body").addEventListener("click", function(e){
  var ed = state.structureEditor;
  var kindBtn = e.target.closest("[data-kind]");
  if(kindBtn){
    var kIdx = Number(kindBtn.dataset.kind);
    /* ブレイクにしてもブラインド値は下書きに残し、戻したら復活する。
       保存・適用時にブレイク行は0に正規化される */
    ed.levels[kIdx][4] = ed.levels[kIdx][4] === 1 ? 0 : 1;
    save(); renderAll(); renderStructureEditor(true);
    return;
  }
  var opBtn = e.target.closest("[data-op]");
  if(!opBtn || opBtn.disabled) return;
  var idx = Number(opBtn.dataset.idx), op = opBtn.dataset.op;
  if(op === "del"){
    if(ed.levels.length <= 1) return;
    ed.levels.splice(idx, 1);
  }else{
    var swap = op === "up" ? idx - 1 : idx + 1;
    if(swap < 0 || swap >= ed.levels.length) return;
    var tmp = ed.levels[idx];
    ed.levels[idx] = ed.levels[swap];
    ed.levels[swap] = tmp;
  }
  save(); renderAll(); renderStructureEditor(true);
});
if($("ed-add-chip"))$("ed-add-chip").addEventListener("click", function(){
  if(!Array.isArray(state.structureEditor.chips)) state.structureEditor.chips = [];
  if(state.structureEditor.chips.length >= 20){
    toast("チップは最大20種類まで登録できます");
    return;
  }
  var defaults = [
    {color:"#f2f2f2",colorName:"白",value:100},
    {color:"#d94545",colorName:"赤",value:500},
    {color:"#2d8a5b",colorName:"緑",value:1000},
    {color:"#2c6fb8",colorName:"青",value:5000},
    {color:"#2b2b2b",colorName:"黒",value:10000}
  ];
  var preset = defaults[state.structureEditor.chips.length] || {color:"#888888",colorName:"",value:25000};
  state.structureEditor.chips.push({color:preset.color,colorName:preset.colorName,value:preset.value});
  save(); renderEditorMeta(); renderStructureEditor(true);
});
if($("ed-chips-body")){
  $("ed-chips-body").addEventListener("input", function(e){
    var idxAttr = e.target.dataset && e.target.dataset.chipIdx;
    var field = e.target.dataset && e.target.dataset.chipField;
    if(idxAttr === undefined || !field) return;
    var idx = Number(idxAttr);
    var chips = state.structureEditor.chips || [];
    if(!chips[idx]) return;
    if(field === "color") chips[idx].color = e.target.value;
    else if(field === "colorName") chips[idx].colorName = e.target.value.slice(0, 20);
    else if(field === "value") chips[idx].value = Math.max(0, Number(e.target.value) || 0);
    save(); renderEditorMeta();
  });
  $("ed-chips-body").addEventListener("click", function(e){
    var btn = e.target.closest("[data-chip-del]");
    if(!btn) return;
    var idx = Number(btn.dataset.chipDel);
    if(!Array.isArray(state.structureEditor.chips)) return;
    state.structureEditor.chips.splice(idx, 1);
    save(); renderEditorMeta(); renderStructureEditor(true);
  });
}
$("ed-add-level").addEventListener("click", function(){
  var levels = state.structureEditor.levels;
  var last = null;
  for(var i=levels.length-1;i>=0;i--){ if(levels[i][4] !== 1){ last = levels[i]; break; } }
  var lastBb = last ? Math.max(1, Number(last[2])||1) : 2;
  var nextSb = Math.max(1, Math.round(lastBb/2));
  var nextBb = lastBb * 2;
  levels.push(last ? [last[0], nextSb, nextBb, nextBb, 0] : [30,1,2,2,0]);
  save(); renderAll(); renderStructureEditor(true);
});
$("ed-add-break").addEventListener("click", function(){
  state.structureEditor.levels.push([10,0,0,0,1]);
  save(); renderAll(); renderStructureEditor(true);
});
document.querySelectorAll(".ed-save-btn").forEach(function(b){
  b.addEventListener("click", function(){ saveEditorStructure(false); });
});
$("copy-structure").addEventListener("click", function(){
  var ed = state.structureEditor;
  var lines = [(ed.name.trim() || "ストラクチャー") + " / スタートスタック " + ed.stack,
               "Lv\tSB/BB/BB Ante\t時間\t開始"];
  var clock = 0, playNo = 0;
  ed.levels.forEach(function(l){
    if(l[4] === 1) lines.push("BREAK\t\t" + l[0] + "分\t" + fmtClock(clock));
    else lines.push((++playNo) + "\t" + fmtBlind(l[1]) + "/" + fmtBlind(l[2]) + "/" +
      fmtBlind(l[3]) + "\t" + l[0] + "分\t" + fmtClock(clock));
    clock += Number(l[0])||0;
  });
  copyText(lines.join("\n"), "ブラインド表をコピーしました");
});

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

/* 起動時: 人数欄の自動追随を反映して描画 */
syncAutoCounts();
renderAll();
setInterval(renderTimer, 250);

/* ================================================================
   子タイマー同期（poker-timer方式）
   静的ホスティングまたはローカルHTTPで利用する。状態をSupabase Realtime Broadcast経由で
   配信し、子画面で登録済み参加者の席・順位を表示する。
   ================================================================ */
var roomParam = new URLSearchParams(location.search).get("room");
var pkParam = new URLSearchParams(location.search).get("pk");
var syncVersionParam = new URLSearchParams(location.search).get("sync");
var IS_CHILD = !!roomParam;
var childRoomCode = roomParam || "";
var childPubKeyParam = pkParam || "";
var childSecretParam = new URLSearchParams(location.hash.slice(1)).get("key") || "";
var childState = null;
var childSelectedId = null;

function b64urlEncode(buf){
  var bytes = new Uint8Array(buf), str = "";
  for(var i=0;i<bytes.length;i++) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function b64urlDecode(str){
  str = str.replace(/-/g,"+").replace(/_/g,"/");
  while(str.length % 4) str += "=";
  var bin = atob(str), bytes = new Uint8Array(bin.length);
  for(var i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function newRoomCode(){
  if(!(window.crypto&&crypto.getRandomValues))throw new Error("安全な乱数を利用できません");
  var arr=crypto.getRandomValues(new Uint8Array(16));
  return b64urlEncode(arr);
}
function createSecureSyncConfig(needsReshare,tournamentName){
  var config={
    version:3,
    room:"",
    encryptionKey:"",
    sequence:0,
    tournamentName:tournamentName||"",
    privJwk:null,
    pubParam:null,
    topicFingerprint:null,
    needsReshare:!!needsReshare,
    syncError:""
  };
  try{
    if(!(window.crypto&&crypto.getRandomValues))throw new Error("安全な乱数を利用できません");
    config.room=newRoomCode();
    config.encryptionKey=b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  }catch(e){config.syncError=e.message||"安全な同期設定を作成できません";}
  return config;
}
function validSecureSyncConfig(config){
  if(!config||config.version!==3||!Number.isSafeInteger(config.sequence)||config.sequence<0)return false;
  try{
    return isRoomCode(config.room) &&
      b64urlDecode(config.encryptionKey).length===32 &&
      /* 秘密鍵はIndexedDBに置くため、公開鍵だけの設定も有効（JWKがあるなら公開鍵も必須） */
      (!config.privJwk||!!config.pubParam);
  }catch(e){return false;}
}
function syncConfig(){
  var saved=null;
  try{saved=JSON.parse(localStorage.getItem(SYNC_KEY)||"null");}catch(e){}
  if(validSecureSyncConfig(saved))return saved;
  return createSecureSyncConfig(!!saved,saved&&saved.tournamentName);
}
var childSync = syncConfig();
var childPrivateKey = null;
var syncEncryptionKey = null;
var childPublishTimer = null;
var childPublishInFlight = false;
var childSyncError = "";
var childViewerEncryptionKey = null;
var childViewerVerificationKey = null;
var childViewerTopic = "";
var usedChildIvs = new Set();

async function syncTopicFingerprint(pubParam){
  var digest=await crypto.subtle.digest("SHA-256",b64urlDecode(pubParam));
  return b64urlEncode(new Uint8Array(digest).slice(0,16));
}
function syncTopicName(room,fingerprint){
  return "poker-timer-"+room+"-"+fingerprint;
}
function isRoomCode(value){
  try{return /^[A-Za-z0-9_-]{22}$/.test(value)&&b64urlDecode(value).length===16;}catch(e){return false;}
}
function isPublicKeyParam(value){
  try{
    var bytes=b64urlDecode(value);
    var key=JSON.parse(new TextDecoder().decode(bytes));
    return !!key&&/^[A-Za-z0-9_-]{43}$/.test(key.x)&&/^[A-Za-z0-9_-]{43}$/.test(key.y)&&
      b64urlDecode(key.x).length===32&&b64urlDecode(key.y).length===32;
  }catch(e){return false;}
}

/* 署名用の秘密鍵は、取り出せない（extractable:false）CryptoKeyとしてIndexedDBに置く。
   localStorageに生の鍵（JWK）を残さないため。IndexedDBが使えないブラウザーだけ従来どおりJWKで保存する。 */
var SIGNING_KEY_DB="dealth-sync-keys-v1";
var SIGNING_KEY_STORE="keys";
var SIGNING_KEY_ID="parent-signing";
function openSigningKeyDb(){
  return new Promise(function(resolve,reject){
    if(!window.indexedDB){reject(new Error("IndexedDBを利用できません"));return;}
    var request=indexedDB.open(SIGNING_KEY_DB,1);
    request.onupgradeneeded=function(){request.result.createObjectStore(SIGNING_KEY_STORE);};
    request.onsuccess=function(){resolve(request.result);};
    request.onerror=function(){reject(request.error||new Error("IndexedDBを開けません"));};
    request.onblocked=function(){reject(new Error("IndexedDBを開けません"));};
  });
}
async function signingKeyDbRequest(mode,run){
  var db=await openSigningKeyDb();
  try{
    return await new Promise(function(resolve,reject){
      var tx=db.transaction(SIGNING_KEY_STORE,mode);
      var request=run(tx.objectStore(SIGNING_KEY_STORE));
      var result;
      request.onsuccess=function(){result=request.result;};
      tx.oncomplete=function(){resolve(result);};
      tx.onerror=tx.onabort=function(){reject(tx.error||request.error||new Error("IndexedDBの操作に失敗しました"));};
    });
  }finally{db.close();}
}
function readStoredSigningKey(){
  return signingKeyDbRequest("readonly",function(store){return store.get(SIGNING_KEY_ID);});
}
function writeStoredSigningKey(record){
  return signingKeyDbRequest("readwrite",function(store){return store.put(record,SIGNING_KEY_ID);});
}
function deleteStoredSigningKey(){
  return signingKeyDbRequest("readwrite",function(store){return store.delete(SIGNING_KEY_ID);});
}
function publicKeyParam(jwk){
  return b64urlEncode(new TextEncoder().encode(JSON.stringify({x:jwk.x,y:jwk.y})));
}
async function generateSigningKey(){
  try{
    var pair=await crypto.subtle.generateKey(
      {name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
    var pubParam=publicKeyParam(await crypto.subtle.exportKey("jwk",pair.publicKey));
    await writeStoredSigningKey({pubParam:pubParam,privateKey:pair.privateKey});
    childSync.privJwk=null;
    childSync.pubParam=pubParam;
    childPrivateKey=pair.privateKey;
  }catch(e){
    /* IndexedDBに保存できない環境だけ、従来どおり再読み込み後も使えるJWKで持つ */
    console.warn("[DEALTH timer sync] IndexedDB unavailable; storing signing key as JWK",e);
    var legacyPair=await crypto.subtle.generateKey(
      {name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
    childSync.privJwk=await crypto.subtle.exportKey("jwk",legacyPair.privateKey);
    childSync.pubParam=publicKeyParam(await crypto.subtle.exportKey("jwk",legacyPair.publicKey));
    childPrivateKey=legacyPair.privateKey;
  }
}
async function setupChildKeys(){
  if(!(window.crypto&&crypto.subtle))throw new Error("このブラウザーは安全な暗号化に対応していません");
  if(typeof CompressionStream==="undefined")throw new Error("このブラウザーは圧縮同期に対応していません");
  if(!validSecureSyncConfig(childSync))throw new Error("同期設定を安全に初期化できません");
  syncEncryptionKey=await crypto.subtle.importKey(
    "raw",b64urlDecode(childSync.encryptionKey),{name:"AES-GCM"},false,["encrypt"]);
  if(childSync.privJwk){
    if(!(childSync.privJwk.x&&childSync.privJwk.y))throw new Error("同期署名鍵が不完全です");
    if(publicKeyParam(childSync.privJwk)!==childSync.pubParam)throw new Error("同期署名鍵が一致しません");
    /* 以前の保存形式（localStorageのJWK）: 取り出せない鍵として読み直し、IndexedDBへ移す。
       公開鍵は変わらないので、共有済みの子タイマーURLはそのまま使える */
    childPrivateKey=await crypto.subtle.importKey("jwk",childSync.privJwk,
      {name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
    try{
      await writeStoredSigningKey({pubParam:childSync.pubParam,privateKey:childPrivateKey});
      childSync.privJwk=null;
    }catch(e){
      console.warn("[DEALTH timer sync] Could not move signing key to IndexedDB",e);
    }
  }else if(childSync.pubParam){
    var stored=null;
    try{stored=await readStoredSigningKey();}catch(e){stored=null;}
    if(stored&&stored.pubParam===childSync.pubParam&&stored.privateKey){
      childPrivateKey=stored.privateKey;
    }else{
      /* 鍵が見つからない（ブラウザーのデータ削除など）: 作り直す。以前の子タイマーURLは使えなくなる */
      await generateSigningKey();
      childSync.needsReshare=true;
    }
  }else{
    await generateSigningKey();
  }
  childSync.topicFingerprint=await syncTopicFingerprint(childSync.pubParam);
  if(!persistChildSync())throw new Error("同期設定をブラウザーに保存できません");
}
function persistChildSync(){
  try{localStorage.setItem(SYNC_KEY,JSON.stringify(childSync));return true;}catch(e){return false;}
}
function childSnapshot(){
  var tournamentName = activeTournamentName();
  return {
    updatedAt:Date.now(),
    tournamentName:tournamentName,
    timer:{
      name:tournamentName,
      stack:state.timer.stack, addonChips:state.timer.addonChips,
      levels:state.timer.levels, lv:state.timer.lv, running:state.timer.running,
      endsAt:state.timer.endsAt, remainMs:state.timer.remainMs,
      scheduledStartAt:(typeof state.timer.scheduledStartAt==="number"&&Number.isFinite(state.timer.scheduledStartAt))
        ? state.timer.scheduledStartAt : null,
      chips:cloneChips(state.timer.chips)
    },
    entries:entriesCount(),
    busts:bustsCount(),
    addons:addonsCount(),
    players:state.players.map(function(p){
      return {id:p.id,no:p.no,name:p.name||"",busted:!!p.busted};
    }),
    tables:state.tables.map(function(t){
      return t.map(function(s){ return {playerId:s.playerId,seat:s.seat}; });
    }),
    noMoreEntry:state.noMoreEntry ? {
      aliveIds:state.noMoreEntry.aliveIds.slice(),
      preBustedIds:(state.noMoreEntry.preBustedIds||[]).slice(),
      entries:state.noMoreEntry.entries
    } : null,
    finishOrder:state.finishOrder.slice()
  };
}
function envelopeSigningBytes(envelope){
  return new TextEncoder().encode([
    "DEALTH-sync-v3",envelope.room,String(envelope.v),envelope.messageId,
    String(envelope.sequence),String(envelope.generatedAt),envelope.iv,
    envelope.ciphertext,envelope.compression
  ].join("\n"));
}
function envelopeAdditionalData(envelope){
  return new TextEncoder().encode([
    "DEALTH-sync-v3",envelope.room,String(envelope.v),envelope.messageId,
    String(envelope.sequence),String(envelope.generatedAt),envelope.compression
  ].join("\n"));
}
async function nextChildSequence(){
  async function allocate(){
    var latest=Number.isSafeInteger(childSync.sequence)?childSync.sequence:0;
    try{
      var saved=JSON.parse(localStorage.getItem(SYNC_KEY)||"null");
      if(saved&&saved.room===childSync.room&&Number.isSafeInteger(saved.sequence)){
        latest=Math.max(latest,saved.sequence);
      }
    }catch(e){}
    var sequence=Math.max(Date.now(),latest+1);
    if(!Number.isSafeInteger(sequence))throw new Error("同期番号を安全に更新できません");
    childSync.sequence=sequence;
    if(!persistChildSync())throw new Error("同期番号をブラウザーに保存できません");
    return sequence;
  }
  if(navigator.locks&&navigator.locks.request){
    return navigator.locks.request("dealth-sync-sequence-"+childSync.room,allocate);
  }
  return allocate();
}
function freshChildIv(){
  for(var attempt=0;attempt<10;attempt++){
    var iv=crypto.getRandomValues(new Uint8Array(12));
    var encoded=b64urlEncode(iv);
    if(!usedChildIvs.has(encoded)){
      usedChildIvs.add(encoded);
      return iv;
    }
  }
  throw new Error("一意な暗号化IVを生成できません");
}
async function transformBytes(bytes,transform,maxOutputBytes){
  var stream=new Blob([bytes]).stream().pipeThrough(new transform("gzip"));
  if(!maxOutputBytes)return new Uint8Array(await new Response(stream).arrayBuffer());
  var reader=stream.getReader(),chunks=[],total=0;
  while(true){
    var part=await reader.read();
    if(part.done)break;
    total+=part.value.length;
    if(total>maxOutputBytes){
      await reader.cancel();
      throw new Error("子タイマーの受信データが大きすぎます");
    }
    chunks.push(part.value);
  }
  var output=new Uint8Array(total),offset=0;
  chunks.forEach(function(chunk){output.set(chunk,offset);offset+=chunk.length;});
  return output;
}
async function createChildEnvelope(payload){
  var compressed=await transformBytes(new TextEncoder().encode(JSON.stringify(payload)),CompressionStream);
  var sequence=await nextChildSequence();
  var messageId=b64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
  var iv=freshChildIv();
  var envelope={
    v:3,room:childSync.room,messageId:messageId,sequence:sequence,
    generatedAt:payload.updatedAt,iv:b64urlEncode(iv),ciphertext:"",compression:"gzip"
  };
  var ciphertext=await crypto.subtle.encrypt({
    name:"AES-GCM",iv:iv,additionalData:envelopeAdditionalData(envelope)
  },syncEncryptionKey,compressed);
  envelope.ciphertext=b64urlEncode(ciphertext);
  envelope.signature=b64urlEncode(await crypto.subtle.sign(
    {name:"ECDSA",hash:"SHA-256"},childPrivateKey,envelopeSigningBytes(envelope)));
  return envelope;
}
var childSyncOffline=false;
async function publishChildNow(){
  if(IS_CHILD||storageWriteBlocked||childPublishInFlight||!childPrivateKey||!syncEncryptionKey||!childSync.topicFingerprint)return;
  childPublishInFlight=true;
  try{
    var envelope=await createChildEnvelope(childSnapshot());
    if("BroadcastChannel" in window){
      try{
        var channel=new BroadcastChannel(syncTopicName(childSync.room,childSync.topicFingerprint));
        channel.postMessage(envelope);
        channel.close();
      }catch(channelError){console.warn("[DEALTH timer sync] BroadcastChannel publish failed",channelError);}
    }
    if(navigator.onLine===false){
      if(!childSyncOffline||childSyncError){
        childSyncOffline=true;
        childSyncError="";
        renderChildShare();
      }
      return;
    }
    if(!cloudClient&&!initCloudClient())throw new Error("Supabase同期リレーが設定されていません");
    var result=await cloudClient.functions.invoke("publish-timer-snapshot",{
      body:{room:childSync.room,pk:childSync.pubParam,envelope:envelope}
    });
    if(result.error)throw result.error;
    if(!result.data||result.data.published!==true)throw new Error("Supabaseへの同期送信を確認できません");
    if(childSyncError||childSyncOffline){
      childSyncError="";
      childSyncOffline=false;
      renderChildShare();
    }
  }catch(e){
    if(navigator.onLine===false){
      childSyncOffline=true;
      childSyncError="";
    }else{
      console.error("[DEALTH timer sync] Snapshot publish failed",e);
      childSyncError=e&&e.message?e.message:"同期送信に失敗しました";
    }
    renderChildShare();
  }finally{
    childPublishInFlight=false;
  }
}
function scheduleChildPublish(){
  if(IS_CHILD || storageWriteBlocked) return;
  clearTimeout(childPublishTimer);
  childPublishTimer = setTimeout(publishChildNow, 400);
}
function childViewerURL(){
  var base = location.protocol + "//" + location.host + location.pathname;
  if((location.protocol!=="https:"&&location.protocol!=="http:")||!location.host||
      !isRoomCode(childSync.room)||!childSync.topicFingerprint||!childSync.encryptionKey||
      !childSync.pubParam){
    return "";
  }
  var url = base + "?room=" + encodeURIComponent(childSync.room);
  if(childSync.pubParam) url += "&pk=" + encodeURIComponent(childSync.pubParam);
  url += "&sync=3";
  return url+"#key="+encodeURIComponent(childSync.encryptionKey);
}
function renderChildShare(){
  var url = childViewerURL();
  var link = $("child-url"), warning = $("child-share-warning"), qr = $("child-qr");
  syncTournamentNameUI();
  link.textContent = url || "HTTP/HTTPSで公開したページのURLが必要です";
  var messages=[];
  if(childSync.needsReshare)messages.push("同期方式を安全化しました。以前の子タイマーURLは使用できません。新しいURLを再共有してください。以前のトピックに送信済みのデータは、この変更では削除されません。");
  if(navigator.onLine===false||childSyncOffline){
    messages.push("現在オフラインです。大会運営はこのまま続けられ、通信が戻ると別端末の子タイマー同期も自動で再開します。");
  }else if(childSyncError){
    messages.push(childSyncError+"。Supabaseのpublish-timer-snapshot Edge Functionを確認してください。");
  }
  if(!url)messages.push("安全な同期設定の準備中、またはHTTPS/HTTPで公開したURLが必要です。");
  warning.hidden=!messages.length;
  warning.textContent=messages.join(" ");
  qr.innerHTML = "";
  if(url && window.QRCode){
    new QRCode(qr,{text:url,width:148,height:148,correctLevel:QRCode.CorrectLevel.M});
  }else if(!url)qr.textContent = "公開URLが必要";
}

var childTimerLastIdx = -1;
function childEffective(s, now){
  var t = s.timer, idx = Math.max(0, Math.min(t.lv||0,(t.levels||[]).length-1));
  var remain, finished=false;
  if(t.running && t.endsAt!=null){
    var ends=t.endsAt;
    while(now>=ends){
      idx++;
      if(idx>=t.levels.length){finished=true;idx=t.levels.length-1;ends=now;break;}
      ends += (Number(t.levels[idx][0])||0)*60000;
    }
    remain=finished?0:ends-now;
  }else remain=t.remainMs!=null?t.remainMs:(Number(t.levels[idx][0])||0)*60000;
  return {idx:idx,remainMs:remain,finished:finished};
}
function childDisplayName(p){return p.name&&p.name.trim()?p.name.trim():String(p.no);}
function renderChild(){
  if(!childState) return;
  var childNow=Date.now();
  var s=childState, t=s.timer, eff=childEffective(s,childNow), L=t.levels[eff.idx], isBreak=L&&L[4]===1;
  var childDur0=(Number(t.levels[0]&&t.levels[0][0])||0)*60000;
  var childCountdownMs=(!t.running&&!eff.finished&&eff.idx===0&&
    (t.remainMs==null||t.remainMs>=childDur0)&&
    typeof t.scheduledStartAt==="number"&&Number.isFinite(t.scheduledStartAt)&&
    childNow<t.scheduledStartAt) ? (t.scheduledStartAt-childNow) : null;
  $("child-title").textContent=s.tournamentName||t.name||"—";
  var pn=0, numbers=[];
  t.levels.forEach(function(l,i){if(l[4]!==1){pn++;}numbers[i]=pn;});
  $("child-level").textContent=childCountdownMs!=null?"開始まで":eff.finished?"FINISHED":isBreak?"BREAK":"LEVEL "+numbers[eff.idx];
  var childClockEl=$("child-clock");
  childClockEl.textContent=fmtTimerClock(childCountdownMs!=null?childCountdownMs:eff.remainMs);
  if(eff.finished&&!childTimerLastFinished&&childTimerLastIdx!==-1){
    childClockEl.classList.remove("flash");void childClockEl.offsetWidth;childClockEl.classList.add("flash");
    if(t.running)playTimerSound("finish",true);
  }else if(childTimerLastIdx!==-1&&eff.idx!==childTimerLastIdx){
    childClockEl.classList.remove("flash");void childClockEl.offsetWidth;childClockEl.classList.add("flash");
    if(t.running)playTimerSound(isBreak?"break":"level",true);
  }
  childTimerLastIdx=eff.idx;
  childTimerLastFinished=!!eff.finished;
  var dur=(Number(L[0])||0)*60000;
  $("child-progress").style.width=childCountdownMs!=null?"0%":(dur>0?Math.max(0,Math.min(100,100*(1-eff.remainMs/dur)))+"%":"100%");
  $("child-blinds").textContent=isBreak||eff.finished?"—":fmtTimerNum(L[1])+" / "+fmtTimerNum(L[2]);
  $("child-ante").textContent=isBreak||eff.finished?"—":fmtTimerNum(L[3]);
  if($("child-next")){
    var childNxt=null;
    for(var cj=eff.idx+1;cj<t.levels.length;cj++){
      if(t.levels[cj][4]!==1){childNxt=t.levels[cj];break;}
    }
    $("child-next").textContent=childNxt
      ? fmtTimerNum(childNxt[1])+" / "+fmtTimerNum(childNxt[2])+" ("+fmtTimerNum(childNxt[3])+")"
      : "—";
  }
  renderChipsBar("child-chips-bar","child-chips-list","child-colorup-alert",t.levels,eff.idx,t.chips);
  if($("child-next-break")){
    var cnb=null;
    if(!eff.finished){
      if(isBreak)cnb=0;
      else{
        var cTotal=eff.remainMs;
        for(var cb=eff.idx+1;cb<t.levels.length;cb++){
          if(t.levels[cb][4]===1){cnb=cTotal;break;}
          cTotal+=(Number(t.levels[cb][0])||0)*60000;
        }
      }
    }
    $("child-next-break").textContent=cnb==null?"—":fmtTimerClock(cnb);
  }
  var remain=s.entries-s.busts;
  $("child-players").textContent=Math.max(0,remain)+ " / "+s.entries;
  var total=s.entries*(t.stack||0)+(s.addons||0)*(t.addonChips||0);
  $("child-avg").textContent=remain>0?fmtTimerNum(Math.round(total/remain)):"0";

  var list=$("child-player-list"); list.innerHTML="";
  s.players.forEach(function(p){
    var o=document.createElement("option");o.value=childDisplayName(p);list.appendChild(o);
  });
  renderChildPlayerStatus();
  renderChildResults();
}
function childPlayerByName(raw){
  if(!childState)return null;
  var value=String(raw||"").trim();
  return childState.players.filter(function(p){return childDisplayName(p)==value || String(p.no)==value;})[0]||null;
}
function childFinalRank(playerId){
  if(!childState || !childState.noMoreEntry) return null;
  var snapshot=childState.noMoreEntry;
  var aliveN=snapshot.aliveIds.length;
  var finishIndex=childState.finishOrder.indexOf(playerId);
  if(finishIndex>=0) return aliveN-finishIndex;
  var remaining=snapshot.aliveIds.filter(function(id){
    return childState.finishOrder.indexOf(id)<0;
  });
  return remaining.length===1 && remaining[0]===playerId &&
    childState.finishOrder.length===aliveN-1 ? 1 : null;
}
function childEntryCount(){
  if(!childState || !childState.noMoreEntry) return 0;
  var snapshot=childState.noMoreEntry;
  var entries=Number(snapshot.entries);
  return entries>0 ? entries :
    snapshot.aliveIds.length+(snapshot.preBustedIds||[]).length;
}
function renderChildPlayerStatus(){
  var card=$("child-player-status");
  if(!childSelectedId){card.hidden=true;return;}
  var p=childState.players.filter(function(x){return x.id===childSelectedId;})[0];
  if(!p){card.hidden=true;return;}
  card.hidden=false;
  $("child-player-status-name").textContent=childDisplayName(p);
  var seat=null;
  for(var ti=0;ti<childState.tables.length;ti++){
    var found=childState.tables[ti].filter(function(s){return s.playerId===p.id;})[0];
    if(found){seat={table:ti+1,seat:found.seat};break;}
  }
  $("child-player-seat").textContent=p.busted?"BUST / 離席":seat?"TABLE "+seat.table+" — SEAT "+seat.seat:"席未配席";
  var rank=childFinalRank(p.id);
  $("child-player-rank").textContent=rank
    ?"最終順位："+rank+"位/"+childEntryCount()+"エントリー"
    :p.busted?"順位は記録待ち":"現在残存中";
}
function renderChildResults(){
  var box=$("child-result");
  if(!childState||!childState.noMoreEntry){box.innerHTML='<li><span>NO MORE ENTRY待ち</span></li>';return;}
  var snap=childState.noMoreEntry, aliveN=snap.aliveIds.length, rows=[];
  childState.finishOrder.forEach(function(id,i){rows.push({place:aliveN-i,id:id});});
  var left=snap.aliveIds.filter(function(id){return childState.finishOrder.indexOf(id)<0;});
  if(left.length===1)rows.push({place:1,id:left[0]});
  rows.sort(function(a,b){return a.place-b.place});
  var html=rows.map(function(r){
    var p=childState.players.filter(function(x){return x.id===r.id;})[0];
    return "<li><span>"+r.place+"位</span><span>"+esc(p?childDisplayName(p):"?")+"</span></li>";
  }).join("");
  (snap.preBustedIds||[]).forEach(function(id){
    var p=childState.players.filter(function(x){return x.id===id;})[0];
    html+="<li><span>"+(aliveN+1)+"位以下</span><span>"+esc(p?childDisplayName(p):"?")+"</span></li>";
  });
  box.innerHTML=html||'<li><span>順位記録待ち</span></li>';
}
function isRecord(value){return !!value&&typeof value==="object"&&!Array.isArray(value);}
function validSnapshot(s){
  if(!isRecord(s)||!Number.isSafeInteger(s.updatedAt)||typeof s.tournamentName!=="string"||
      s.tournamentName.length>200||!isRecord(s.timer))return false;
  var t=s.timer;
  if(typeof t.name!=="string"||t.name.length>200||!Number.isFinite(Number(t.stack))||Number(t.stack)<0||
      !Number.isFinite(Number(t.addonChips))||Number(t.addonChips)<0||
      !Array.isArray(t.levels)||t.levels.length<1||t.levels.length>500||
      !Number.isInteger(t.lv)||t.lv<0||t.lv>=t.levels.length||typeof t.running!=="boolean"||
      !(t.endsAt===null||Number.isFinite(t.endsAt))||
      !(t.remainMs===null||Number.isFinite(t.remainMs))||
      !(t.scheduledStartAt===undefined||t.scheduledStartAt===null||Number.isFinite(t.scheduledStartAt)))return false;
  if(t.chips!==undefined){
    if(!Array.isArray(t.chips)||t.chips.length>20)return false;
    for(var chi=0;chi<t.chips.length;chi++){
      var chip=t.chips[chi];
      if(!isRecord(chip)||typeof chip.color!=="string"||chip.color.length>20||
          typeof chip.colorName!=="string"||chip.colorName.length>20||
          !Number.isFinite(Number(chip.value))||Number(chip.value)<=0)return false;
    }
  }
  for(var li=0;li<t.levels.length;li++){
    var level=t.levels[li];
    if(!Array.isArray(level)||level.length!==5||
        !level.slice(0,4).every(function(n){return Number.isFinite(Number(n))&&Number(n)>=0;})||
        !(level[4]===0||level[4]===1))return false;
  }
  if(!Number.isSafeInteger(s.entries)||s.entries<0||!Number.isSafeInteger(s.busts)||
      s.busts<0||s.busts>s.entries||!Number.isSafeInteger(s.addons)||s.addons<0||
      !Array.isArray(s.players)||s.players.length>500||!Array.isArray(s.tables)||
      s.tables.length>100||!Array.isArray(s.finishOrder)||s.finishOrder.length>500)return false;
  var idSet=new Set();
  function validId(id){return (typeof id==="string"&&id.length>0&&id.length<=128)||
    (typeof id==="number"&&Number.isSafeInteger(id));}
  function idKey(id){return typeof id+":"+String(id);}
  for(var pi=0;pi<s.players.length;pi++){
    var player=s.players[pi];
    if(!isRecord(player)||!validId(player.id)||!Number.isSafeInteger(player.no)||player.no<0||
        typeof player.name!=="string"||player.name.length>200||typeof player.busted!=="boolean")return false;
    var key=idKey(player.id);
    if(idSet.has(key))return false;
    idSet.add(key);
  }
  var assigned=new Set();
  for(var ti=0;ti<s.tables.length;ti++){
    if(!Array.isArray(s.tables[ti])||s.tables[ti].length>500)return false;
    for(var si=0;si<s.tables[ti].length;si++){
      var seat=s.tables[ti][si];
      if(!isRecord(seat)||!validId(seat.playerId)||!Number.isSafeInteger(seat.seat)||
          seat.seat<0||!idSet.has(idKey(seat.playerId)))return false;
      var assignedKey=idKey(seat.playerId);
      if(assigned.has(assignedKey))return false;
      assigned.add(assignedKey);
    }
  }
  if(s.noMoreEntry!==null){
    if(!isRecord(s.noMoreEntry)||!Array.isArray(s.noMoreEntry.aliveIds)||
        !Array.isArray(s.noMoreEntry.preBustedIds)||!Number.isSafeInteger(s.noMoreEntry.entries)||
        s.noMoreEntry.entries<0||s.noMoreEntry.aliveIds.length>500||
        s.noMoreEntry.preBustedIds.length>500)return false;
    var rankIds=new Set();
    var groups=[s.noMoreEntry.aliveIds,s.noMoreEntry.preBustedIds];
    for(var gi=0;gi<groups.length;gi++){
      for(var ii=0;ii<groups[gi].length;ii++){
        var id=groups[gi][ii], keyId=idKey(id);
        if(!validId(id)||!idSet.has(keyId)||rankIds.has(keyId))return false;
        rankIds.add(keyId);
      }
    }
  }
  var finishIds=new Set();
  for(var fi=0;fi<s.finishOrder.length;fi++){
    var finishId=s.finishOrder[fi], finishKey=idKey(finishId);
    if(!validId(finishId)||!idSet.has(finishKey)||finishIds.has(finishKey))return false;
    finishIds.add(finishKey);
  }
  return true;
}
function validChildEnvelope(e){
  var expectedKeys=["v","room","messageId","sequence","generatedAt","iv","ciphertext","compression","signature"];
  if(!isRecord(e)||Object.keys(e).length!==expectedKeys.length||
      expectedKeys.some(function(key){return !Object.prototype.hasOwnProperty.call(e,key);})||
      e.v!==3||e.room!==childRoomCode||!Number.isSafeInteger(e.sequence)||e.sequence<=0||
      !Number.isSafeInteger(e.generatedAt)||e.generatedAt<=0||e.compression!=="gzip"||
      typeof e.messageId!=="string"||typeof e.iv!=="string"||
      typeof e.ciphertext!=="string"||typeof e.signature!=="string")return false;
  try{
    return /^[A-Za-z0-9_-]{22}$/.test(e.messageId)&&b64urlDecode(e.messageId).length===16&&
      b64urlDecode(e.iv).length===12&&b64urlDecode(e.ciphertext).length>=16&&
      b64urlDecode(e.ciphertext).length<=8192&&b64urlDecode(e.signature).length===64;
  }catch(error){return false;}
}
var childLastSequence=0;
var childAcceptedMessageIds=new Set();
var childAcceptQueue=Promise.resolve();
async function processChildEnvelope(value){
  var envelope=value;
  if(typeof value==="string"){
    try{envelope=JSON.parse(value);}catch(e){return false;}
  }
  if(!validChildEnvelope(envelope))return false;
  var now=Date.now();
  if(envelope.generatedAt>now+10000||now-envelope.generatedAt>60000||
      envelope.sequence<=childLastSequence||childAcceptedMessageIds.has(envelope.messageId))return false;
  try{
    var verified=await crypto.subtle.verify(
      {name:"ECDSA",hash:"SHA-256"},childViewerVerificationKey,
      b64urlDecode(envelope.signature),envelopeSigningBytes(envelope));
    if(!verified)return false;
    var plaintext=await crypto.subtle.decrypt({
      name:"AES-GCM",iv:b64urlDecode(envelope.iv),additionalData:envelopeAdditionalData(envelope)
    },childViewerEncryptionKey,b64urlDecode(envelope.ciphertext));
    var decompressed=await transformBytes(new Uint8Array(plaintext),DecompressionStream,200000);
    var parsed=JSON.parse(new TextDecoder().decode(decompressed));
    if(parsed.updatedAt!==envelope.generatedAt||!validSnapshot(parsed))return false;
    childState=parsed;
    childLastSequence=envelope.sequence;
    childAcceptedMessageIds.add(envelope.messageId);
    if(childAcceptedMessageIds.size>256){
      childAcceptedMessageIds.delete(childAcceptedMessageIds.values().next().value);
    }
    try{localStorage.setItem("poker-child-archive-v3-"+childRoomCode,JSON.stringify(envelope));}catch(e){}
  }catch(e){return false;}
  var status=$("child-sync-status");
  if(status)status.textContent="親タイマーと同期中";
  renderChild();
  return true;
}
function acceptChildEnvelope(value){
  var result=childAcceptQueue.then(function(){return processChildEnvelope(value);});
  childAcceptQueue=result.then(function(){},function(){});
  return result;
}
function createChildRealtimeClient(){
  if(!dealthCloudConfigured())return null;
  try{
    return window.supabase.createClient(dealthConfig().url,dealthConfig().anonKey,{
      auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}
    });
  }catch(e){return null;}
}
async function initChildMode(){
  var wrap=document.querySelector(".wrap");
  if(wrap)wrap.hidden=true;
  $("viewer-app").hidden=false;
  var status=$("child-sync-status");
  if(syncVersionParam!=="3"||!isRoomCode(childRoomCode)||!isPublicKeyParam(childPubKeyParam)||!childSecretParam){
    status.textContent="この共有リンクは旧形式または不完全です。親画面で新しい安全な子タイマーURLを作成して再共有し、この画面を新しいURLで開き直してください。";
    return;
  }
  if(typeof DecompressionStream==="undefined"){
    status.textContent="このブラウザーは圧縮同期に対応していません。対応ブラウザーで開いてください。";
    return;
  }
  try{
    var keyBytes=b64urlDecode(childSecretParam);
    if(keyBytes.length!==32)throw new Error("共有鍵が不正です");
    var publicData=JSON.parse(new TextDecoder().decode(b64urlDecode(childPubKeyParam)));
    childViewerEncryptionKey=await crypto.subtle.importKey("raw",keyBytes,{name:"AES-GCM"},false,["decrypt"]);
    childViewerVerificationKey=await crypto.subtle.importKey("jwk",{
      kty:"EC",crv:"P-256",x:publicData.x,y:publicData.y,ext:true
    },{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
    childViewerTopic=syncTopicName(childRoomCode,await syncTopicFingerprint(childPubKeyParam));
  }catch(e){
    status.textContent="共有リンクの鍵を読み込めません。親画面から新しいURLを取得してください。";
    return;
  }
  try{
    var archived=JSON.parse(localStorage.getItem("poker-child-archive-v3-"+childRoomCode)||"null");
    if(archived)await acceptChildEnvelope(archived);
  }catch(e){}
  if(status&&!childState){
    status.textContent=navigator.onLine===false
      ? "オフラインです。通信が戻ると親タイマーと同期します。"
      : "接続中。親タイマーからの同期を待っています。";
  }
  subscribeChildRealtimeChannel();
  try{
    if("BroadcastChannel" in window){
      var channel=new BroadcastChannel(childViewerTopic);
      channel.onmessage=function(e){acceptChildEnvelope(e.data);};
    }
  }catch(e){}
  if($("child-sound-toggle")){
    $("child-sound-toggle").checked=readChildSoundEnabled();
    $("child-sound-toggle").addEventListener("change",function(){
      saveChildSoundEnabled(this.checked);
      if(this.checked){
        unlockTimerAudio();
        playTimerSound("level",true);
      }else{
        setSoundBlockedHint(false);
      }
    });
  }
  if($("child-fullscreen-btn")){
    $("child-fullscreen-btn").addEventListener("click",function(){
      toggleBoardFullscreen($("child-board"));
    });
  }
  if($("child-wakelock-toggle")){
    var wlOn=readChildWakeLockEnabled();
    $("child-wakelock-toggle").checked=wlOn;
    if(wlOn)syncWakeLock(true);
    $("child-wakelock-toggle").addEventListener("change",function(){
      saveChildWakeLockEnabled(this.checked);
      syncWakeLock(this.checked);
    });
  }
  setInterval(renderChild,250);
  $("child-player-open").addEventListener("click",function(){
    var p=childPlayerByName($("child-player-name").value);
    if(!p){toast("登録済みの名前を入力してください");return;}
    childSelectedId=p.id;
    renderChildPlayerStatus();
  });
  $("child-player-name").addEventListener("keydown",function(e){
    if(e.key==="Enter"){
      e.preventDefault();
      $("child-player-open").click();
    }
  });
  $("child-share-twitter").addEventListener("click",function(){
    if(!childState||!childState.noMoreEntry){toast("順位記録待ちです");return;}
    if(!childSelectedId){toast("先に参加者名を入力して表示してください");return;}
    var player=childState.players.filter(function(p){return p.id===childSelectedId;})[0];
    if(!player){toast("参加者情報が見つかりません");return;}
    var rank=childFinalRank(player.id);
    if(!rank){toast("この参加者の順位はまだ確定していません");return;}
    var tournamentName=childState.tournamentName||childState.timer.name||"ポーカー大会";
    var text=childDisplayName(player)+"は"+tournamentName+"で"+
      rank+"位/"+childEntryCount()+"エントリーでした\n\n";
    text+="ポーカートーナメント運営アプリ DEALTH\nhttps://dealth.mokusei.date";
    window.open("https://twitter.com/intent/tweet?text="+encodeURIComponent(text),"_blank","noopener,noreferrer");
  });
}

var childRealtimeClient=null;
var childRealtimeChannel=null;
function subscribeChildRealtimeChannel(){
  if(!IS_CHILD||!childViewerTopic)return;
  var status=$("child-sync-status");
  if(navigator.onLine===false){
    if(status){
      status.textContent=childState
        ? "オフライン（最後の受信データを表示中・通信が戻ると同期を再開します）"
        : "オフラインです。通信が戻ると親タイマーと同期します。";
    }
    return;
  }
  if(!childRealtimeClient)childRealtimeClient=createChildRealtimeClient();
  if(!childRealtimeClient){
    if(status&&!childState)status.textContent="同期先（Supabase）が設定されていません";
    return;
  }
  if(childRealtimeChannel){
    try{childRealtimeClient.removeChannel(childRealtimeChannel);}catch(e){}
    childRealtimeChannel=null;
  }
  var rtChannel=childRealtimeClient.channel(childViewerTopic,{
    config:{broadcast:{self:false},private:false}
  });
  childRealtimeChannel=rtChannel;
  rtChannel.on("broadcast",{event:"snapshot"},function(message){
    if(message&&message.payload)acceptChildEnvelope(message.payload);
  }).subscribe(function(channelStatus){
    if(!status)return;
    if(channelStatus==="SUBSCRIBED"){
      status.textContent=childState?"親タイマーと同期中":"接続中。親タイマーからの同期を待っています。";
    }else if(channelStatus==="CHANNEL_ERROR"||channelStatus==="TIMED_OUT"||channelStatus==="CLOSED"){
      status.textContent="再接続中（定期更新で復旧します）";
    }
  });
}

async function initParentSync(){
  try{
    await setupChildKeys();
    renderChildShare();
    await publishChildNow();
    setInterval(publishChildNow,10000);
  }catch(e){
    console.error("[DEALTH timer sync] Secure setup failed",e);
    childSyncError=e&&e.message?e.message:"安全な同期設定を初期化できません";
    renderChildShare();
  }
}

var swRegistration=null;
var pendingWaitingSw=null;
var swReloadApproved=false;
function showAppUpdateBanner(worker){
  if(!worker||IS_CHILD)return;
  pendingWaitingSw=worker;
  var banner=$("app-update-banner");
  if(banner)banner.hidden=false;
}
function trackInstallingWorker(worker){
  if(!worker)return;
  worker.addEventListener("statechange",function(){
    if(worker.state==="installed"&&navigator.serviceWorker.controller){
      showAppUpdateBanner(worker);
    }
  });
}
function initServiceWorkerAndConnectivity(){
  if($("app-update-apply")){
    $("app-update-apply").addEventListener("click",function(){
      if(!pendingWaitingSw){
        if(swRegistration&&swRegistration.waiting)pendingWaitingSw=swRegistration.waiting;
      }
      if(!pendingWaitingSw){
        $("app-update-banner").hidden=true;
        return;
      }
      swReloadApproved=true;
      $("app-update-apply").disabled=true;
      pendingWaitingSw.postMessage({type:"SKIP_WAITING"});
    });
  }
  if($("app-update-dismiss")){
    $("app-update-dismiss").addEventListener("click",function(){
      $("app-update-banner").hidden=true;
    });
  }
  if("serviceWorker" in navigator&&(location.protocol==="https:"||location.protocol==="http:")){
    navigator.serviceWorker.addEventListener("controllerchange",function(){
      /* 大会の途中で勝手にリロードしない。運営者が「今すぐ切り替える」を押したときだけ再読み込みする */
      if(swReloadApproved){
        swReloadApproved=false;
        location.reload();
      }
    });
    navigator.serviceWorker.register("./sw.js").then(function(reg){
      swRegistration=reg;
      if(reg.waiting&&navigator.serviceWorker.controller){
        showAppUpdateBanner(reg.waiting);
      }
      if(reg.installing){
        trackInstallingWorker(reg.installing);
      }
      reg.addEventListener("updatefound",function(){
        trackInstallingWorker(reg.installing);
      });
    }).catch(function(err){
      console.warn("[DEALTH SW] Service Worker registration skipped/failed",err);
    });
  }

  window.addEventListener("offline",function(){
    if(IS_CHILD){
      var status=$("child-sync-status");
      if(status){
        status.textContent=childState
          ? "オフライン（最後の受信データを表示中・通信が戻ると同期を再開します）"
          : "オフラインです。通信が戻ると親タイマーと同期します。";
      }
      return;
    }
    childSyncOffline=true;
    renderChildShare();
    if(cloudUser&&!cloudConflictRow&&!storageWriteBlocked){
      setCloudStatus("","オフライン（端末保存中）","通信が戻るとクラウド同期を再開します");
    }
  });

  window.addEventListener("online",function(){
    if(swRegistration){
      try{swRegistration.update().catch(function(){});}catch(e){}
    }
    if(IS_CHILD){
      subscribeChildRealtimeChannel();
      return;
    }
    childSyncOffline=false;
    renderChildShare();
    publishChildNow();
    if(cloudClient&&cloudUser&&!storageWriteBlocked&&!passwordRecoveryActive&&!cloudConflictRow){
      if(checkedCloudUserId!==cloudUser.id){
        loadCloudTournament();
      }else if(cloudPendingOfflineSave||cloudStatusMode==="failed"){
        saveCloudNow(false);
      }else{
        setCloudStatus("saved","クラウド保存済み");
      }
    }
  });
}

if(IS_CHILD){
  initChildMode();
}else{
  initParentSync();
  $("child-new-room").addEventListener("click",function(){
    openSaveForNewRoom();
  });
  $("child-copy-url").addEventListener("click",function(){
    var url=childViewerURL();
    if(!url){toast("HTTP/HTTPSで公開してから共有してください");return;}
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(url).then(function(){toast("子タイマーのURLをコピーしました");});
    }else copyText(url,"子タイマーのURLをコピーしました");
  });
  $("child-open").addEventListener("click",function(){
    var url=childViewerURL();
    if(!url){toast("HTTP/HTTPSで公開してから開いてください");return;}
    window.open(url,"_blank","noopener");
  });
}
if(!IS_CHILD){
  initAppNavigation();
  initAccount();
}
initServiceWorkerAndConnectivity();
