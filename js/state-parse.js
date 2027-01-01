/* 保存データの検査と復元 */
import {isPlainObject, wholeNumber} from "./util.js?v=4";
import {defaultState} from "./state.js?v=4";
import {salvageTemplateList} from "./template-store.js?v=4";
import {
  cloneChips, cloneLevels, defaultGenParams, editorFromSaved, newStructureId, normalizeChips,
  normalizeLevels, structureLevelsToTimer, timerDefaultState, timerPresetLevels,
  uniqueStructureName
} from "./app.js?v=4";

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
export function formatDroppedSummary(d){
  var parts = [];
  if(d.players) parts.push("参加者 " + d.players + "件");
  if(d.seats) parts.push("席・テーブル " + d.seats + "件");
  if(d.structures) parts.push("ストラクチャー " + d.structures + "件");
  if(d.levels) parts.push("レベル " + d.levels + "件");
  if(d.other) parts.push("その他設定 " + d.other + "件");
  return parts.join("、");
}
export function salvageTimerLevels(rawLevels, allowZeroMin, dropped){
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
export function normalizeGenObject(rawGen){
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
/* 参加者・席・ストラクチャー・レベルを1件ずつ確かめ、壊れた項目だけを除いて復元する */
export function parseTournamentState(rawInput, options){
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
export function validateExternalTournamentState(candidate){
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
