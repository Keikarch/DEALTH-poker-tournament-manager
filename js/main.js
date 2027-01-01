/* 起動処理。読み込みと初期化の順番はここで決める */
import {initState} from "./state.js?v=3";
import {syncAutoCounts} from "./tournament.js?v=3";
import {bindPayoutControls} from "./payout.js?v=3";
import {
  IS_CHILD, bindChildShareControls, bindControls, initAccount, initAppNavigation,
  initChildMode, initChildSync, initParentSync, initServiceWorkerAndConnectivity, renderAll,
  renderTimer
} from "./app.js?v=3";

initState();

bindControls();
bindPayoutControls();

/* 起動時: 人数欄の自動追随を反映して描画 */
syncAutoCounts();
renderAll();
setInterval(renderTimer, 250);

initChildSync();
if(IS_CHILD){
  initChildMode();
}else{
  initParentSync();
  bindChildShareControls();
  initAppNavigation();
  initAccount();
}
initServiceWorkerAndConnectivity();
