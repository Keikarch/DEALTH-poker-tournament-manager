/* 大会のテンプレートの読み書き */
import {isPlainObject, wholeNumber} from "./util.js?v=4";
import {normalizeGenObject, salvageTimerLevels} from "./state-parse.js?v=4";

export var TEMPLATES_KEY = "dealth-tournament-templates-v1";
export function newTemplateId(list){
  var used = {};
  (list || []).forEach(function(tp){ if(tp && tp.id) used[tp.id] = true; });
  var id;
  do{
    id = "tpl-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  }while(used[id]);
  return id;
}
export function uniqueTemplateName(list, baseName){
  var base = String(baseName || "").trim().slice(0, 60) || "テンプレート";
  var names = {};
  (list || []).forEach(function(tp){ if(tp && tp.name) names[tp.name] = true; });
  if(!names[base]) return base;
  var n = 2;
  while(names[(base.slice(0, 54) + " " + n)]) n++;
  return base.slice(0, 54) + " " + n;
}
export function salvageTemplateList(rawList, dropped){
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
export function readStoredTemplates(){
  try{
    var raw = localStorage.getItem(TEMPLATES_KEY);
    if(!raw) return [];
    var parsed = JSON.parse(raw);
    return salvageTemplateList(parsed, null);
  }catch(e){ return []; }
}
export function persistStoredTemplates(list){
  try{
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(Array.isArray(list) ? list : []));
  }catch(e){}
}
export function mergeSavedTemplates(primaryList, extraList){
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
