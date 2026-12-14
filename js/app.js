import {syncDataset,getCachedRecord,fastReady} from "./data/dataLoader.js";
import {DATASETS} from "./data/dataRegistry.js";
import {setDatasetVersion} from "./core/datasetState.js";
import {loadVendor} from "./core/vendor.js";
import {registerPWA} from "./core/pwa.js";
import {uniqueSorted} from "./filters/filters.js";
import {render as renderProvince} from "./dashboards/overview.js";
import {renderMap} from "./dashboards/map.js";
import {isLoggedIn, login, logout, isAdmin, getUser, hasSessionResidue, endSession, warmUp, canUseMenu, canUseAgent, me} from "./auth/auth.js";
import {USE_SECURE_BACKEND} from "./core/constants.js";
/* داشبوردهای سنگین (رتبه/مصرف/مالی/گزارش) فقط هنگام اولین ورود به تب Load می‌شوند */
const VIEW_LOADERS={
  analytics:()=>import("./dashboards/analytics.js"),
  anomaly:()=>import("./dashboards/anomaly.js"),
  finance:()=>import("./dashboards/finance.js"),
  report:()=>import("./dashboards/report.js"),
  trend:()=>import("./dashboards/trend.js")
};
const viewMods={}, viewLoading={};
function loadView(name){
  if(viewMods[name]) return Promise.resolve(viewMods[name]);
  return viewLoading[name]??=VIEW_LOADERS[name]().then(m=>viewMods[name]=m).catch(e=>{delete viewLoading[name];throw e});
}
import {onChange as onSettingsChange, get as getSetting} from "./settings/settings.js";
import {thresholdClasses} from "./engines/analyticsEngine.js";
import {invalidateFinanceCache} from "./engines/financeEngine.js";
import {initSettingsMenu} from "./settings/settingsMenu.js";
import {ARMED_USAGE, ARMED, ARMED_ORDER, SETTLEMENT, SETTLEMENT_ORDER, nextOf, armedRows, settlementRows as settlementRowsBy} from "./filters/scopeFilters.js";
/* تنظیمات ناهنجاری: موتور آن هنگام ورود به تب «مصرف» یا باز شدن منوی تنظیمات Load و ثبت می‌شود */
const ensureAnomalySettings=()=>import("./engines/anomalyEngine.js");
import "./engines/financeEngine.js"; /* ثبت تنظیمات «تحلیل مالی و عملکردی» در رجیستری */
import "./engines/zeroWatchEngine.js"; /* ثبت تنظیمات گروه جدای «پایش صفرها» در رجیستری */
import "./engines/trendEngine.js"; /* ثبت تنظیمات تب «روند» در رجیستری */

let state={
  rows:[],
  mode:"stats",
  loaded:false,
  view:"home",
  chartArea:"",
  selectedAreas:[],   // multi-select areas from dropdown or map
  selectedUsages:[],  // multi-select usages
  settlement:"all",   // نوع سکونتگاه: all | city | rural (فیلتر چرخشی نوار بالا)
  armedForces:"without", // نیروهای مسلح: with (عادی) | without | only (فیلتر چرخشی نوار بالا) — دیفولت بدون نیروی مسلح
  selectedCities:[],  // فیلتر شهر/بخش — فقط وقتی دقیقاً یک امور فعال است
  datasetKey:""       // شناسهٔ دادهٔ فعال (hash|version)
};
const $=s=>document.querySelector(s);
const $$=s=>[...document.querySelectorAll(s)];

// خواندن Cache از لحظهٔ نمایش فرم ورود آغاز می‌شود؛ رکورد فقط پس از احراز هویت مصرف/نمایش می‌شود.
let mainCachePromise = null;
function readMainCache(){
  if(!mainCachePromise) mainCachePromise = getCachedRecord("main").catch(e=>{ console.warn("cache read failed",e); return null; });
  return mainCachePromise;
}
const MODE_METRICS={
  stats:["customers","consumption","income","collection","debtEnd"],
  percapita:["perConsumption","perIncome","perCollection","perDebt","perConsumptionDay","perIncomeDay","perCollectionDay"],
  indices:["idxCollection","idxPrice","idxCycle","debtGrowth","debtRisk"]
};
window.__MAP_METRIC=MODE_METRICS.stats[0];

function esc(s){return String(s??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll('"',"&quot;");}
function setRefreshState(active){const b=$("#refreshBtn");if(!b)return;b.classList.toggle("refreshing",active);b.classList.toggle("refreshed",!active&&state.loaded)}

/* نوع سکونتگاه (چرخشی): all = شهر و روستا · city = فقط شهر · rural = فقط روستا (تعریف مشترک در modules/scopeFilters.js) */
function settlementRows(rows){ return settlementRowsBy(rows,state.settlement); }
function updateSettlementBtn(){
  const b=$("#settlementBtn"); if(!b)return;
  const s=SETTLEMENT[state.settlement];
  b.dataset.state=state.settlement;
  $("#settlementLabel").textContent=s.label; $("#settlementIcon").textContent=s.icon;
}

/* فیلتر کاربری: کلید چرخشی نیروهای مسلح (با / بدون / فقط) — تعریف مشترک در modules/scopeFilters.js.
   کلید «دستگاه‌های اجرایی و فضای سبز» حذف شده است. */
function specialUsageRows(rows){ return armedRows(rows,state.armedForces); }
function updateArmedForcesBtn(){
  const b=$("#armedForcesBtn"); if(!b)return;
  const a=ARMED[state.armedForces];
  b.dataset.state=state.armedForces;
  $("#armedForcesLabel").textContent=a.label; $("#armedForcesIcon").textContent=a.icon;
}
function filteredRows(){
  let rows=settlementRows(state.rows);
  rows=specialUsageRows(rows);
  if(state.selectedUsages.length){
    rows=rows.filter(r=>state.selectedUsages.includes(r.usage));
  }
  if(state.selectedAreas.length){
    rows=rows.filter(r=>state.selectedAreas.includes(r.area));
  }else if(state.chartArea){
    rows=rows.filter(r=>r.area===state.chartArea);
  }
  if(state.selectedCities.length && activeAreas().length===1){
    rows=rows.filter(r=>state.selectedCities.includes(r.city));
  }
  return rows;
}

function chartBaseRows(){
  let rows=settlementRows(state.rows);
  rows=specialUsageRows(rows);
  if(state.selectedUsages.length){
    rows=rows.filter(r=>state.selectedUsages.includes(r.usage));
  }
  return rows;
}

function updateAreaLabel(){
  const label=$("#areaFilterLabel");
  const clearBtn=$("#areaClearBtn");
  if(!label)return;
  if(state.selectedAreas.length===0 && !state.chartArea){
    label.textContent="همه امور";
    if(clearBtn){clearBtn.disabled=true;clearBtn.classList.remove("active")}
  }else if(state.selectedAreas.length===1){
    label.textContent=state.selectedAreas[0];
    if(clearBtn){clearBtn.disabled=false;clearBtn.classList.add("active")}
  }else if(state.selectedAreas.length>1){
    label.textContent=state.selectedAreas.length.toLocaleString("fa-IR")+" امر انتخاب‌شده";
    if(clearBtn){clearBtn.disabled=false;clearBtn.classList.add("active")}
  }else if(state.chartArea){
    label.textContent=state.chartArea;
    if(clearBtn){clearBtn.disabled=false;clearBtn.classList.add("active")}
  }
}

function updateUsageLabel(){
  const label=$("#usageFilterLabel");
  const clearBtn=$("#usageClearBtn");
  if(!label)return;
  if(state.selectedUsages.length===0){
    label.textContent="فیلتر کاربری";
    if(clearBtn){clearBtn.disabled=true;clearBtn.classList.remove("active")}
  }else if(state.selectedUsages.length===1){
    label.textContent=state.selectedUsages[0];
    if(clearBtn){clearBtn.disabled=false;clearBtn.classList.add("active")}
  }else{
    label.textContent=state.selectedUsages.length.toLocaleString("fa-IR")+" کاربری";
    if(clearBtn){clearBtn.disabled=false;clearBtn.classList.add("active")}
  }

}

function fillAreaDropdown(){
  const list=$("#areaDropdownList");
  if(!list)return;
  const areas=uniqueSorted(state.rows,"area");
  list.innerHTML=areas.map(a=>{
    const checked=state.selectedAreas.includes(a) || state.chartArea===a;
    return `<button type="button" class="dropdown-item ${checked?"selected":""}" data-area="${esc(a)}">${esc(a)}</button>`;
  }).join("");
  list.querySelectorAll(".dropdown-item").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const area=btn.dataset.area;
      // multi-select possible; after any selection the list auto-closes
      const idx=state.selectedAreas.indexOf(area);
      if(idx>=0) state.selectedAreas.splice(idx,1);
      else state.selectedAreas.push(area);
      state.chartArea=""; // clear map single select when using dropdown
      updateAreaLabel();
      fillAreaDropdown();
      syncCitySubFilter();
      closeAllDropdowns();
      rerenderHome();
    });
  });
}

/* فیلتر «شهر/بخش» — فقط وقتی دقیقاً یک امور فعال است (از دراپ‌داون یا کلیک نقشه)، به‌صورت جعبه چیپ‌های
   قابل‌انتخاب درون خود نوار فیلتر (نه دراپ‌داون جدا) زیرمجموعه شهرها/بخش‌های همان امور را نشان می‌دهد */
let citySubArea=null;
function syncCitySubFilter(){
  const wrap=$("#citySubInline"); if(!wrap)return;
  const areas=activeAreas();
  if(areas.length!==1){
    if(state.selectedCities.length) state.selectedCities=[];
    citySubArea=null;
    wrap.hidden=true;
    return;
  }
  if(citySubArea!==areas[0]){
    citySubArea=areas[0];
    state.selectedCities=[];
  }
  wrap.hidden=false;
  $("#citySubAreaName").textContent=citySubArea;
  fillCitySubChips();
}
function fillCitySubChips(){
  const wrap=$("#citySubChips");
  if(!wrap||!citySubArea)return;
  const cities=uniqueSorted(state.rows.filter(r=>r.area===citySubArea),"city");
  wrap.innerHTML=cities.map(c=>{
    const checked=state.selectedCities.includes(c);
    return `<button type="button" class="citysub-chip ${checked?"selected":""}" data-city="${esc(c)}">${esc(c)}</button>`;
  }).join("");
  wrap.querySelectorAll(".citysub-chip").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const c=btn.dataset.city;
      const idx=state.selectedCities.indexOf(c);
      if(idx>=0) state.selectedCities.splice(idx,1);
      else state.selectedCities.push(c);
      updateCitySubClear();
      fillCitySubChips();
          rerenderHome();
    });
  });
  updateCitySubClear();
}
function updateCitySubClear(){
  const clearBtn=$("#citySubClearBtn");
  if(!clearBtn)return;
  const on=state.selectedCities.length>0;
  clearBtn.disabled=!on;
  clearBtn.classList.toggle("active",on);
}

/* پیش‌فرض «۴ کاربری»: میان‌بر برای انتخاب هم‌زمان کاربری‌های مهم (تنظیم‌پذیر در منوی تنظیمات) */

function fillUsageDropdown(){
  const grid=$("#usageDropdownGrid");
  if(!grid)return;
  const usages=uniqueSorted(state.rows,"usage").filter(u=>u!==ARMED_USAGE);   // نیروی مسلح با کلید جداگانه بالا کنترل می‌شود
  const important=(getSetting("usages.important")||[]).filter(u=>usages.includes(u));
  const presetOn=important.length>0 && important.every(u=>state.selectedUsages.includes(u));
  const presetHtml=important.length?`<button type="button" class="usage-item usage-preset ${presetOn?"selected":""}" data-preset="1">۴ کاربری</button>`:"";
  grid.innerHTML=presetHtml+usages.map(u=>{
    const checked=state.selectedUsages.includes(u);
    return `<button type="button" class="usage-item ${checked?"selected":""}" data-usage="${esc(u)}">${esc(u)}</button>`;
  }).join("");
  grid.querySelector(".usage-preset")?.addEventListener("click",()=>{
    if(presetOn) state.selectedUsages=state.selectedUsages.filter(u=>!important.includes(u));
    else state.selectedUsages=[...new Set([...state.selectedUsages,...important])];
    updateUsageLabel();
    fillUsageDropdown();
    rerenderHome();
  });
  grid.querySelectorAll(".usage-item:not(.usage-preset)").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const u=btn.dataset.usage;
      const idx=state.selectedUsages.indexOf(u);
      if(idx>=0) state.selectedUsages.splice(idx,1);
      else state.selectedUsages.push(u);
      updateUsageLabel();
      fillUsageDropdown();
      rerenderHome();
    });
  });
}

/* تب‌های آمارها/سرانه‌ها/شاخص‌ها/رتبه‌بندی (تب «دفتر درآمد»؛ در مصرف/مالی/روند/پرینت مخفی است) */
function syncModeTabs(){
  /* «رتبه‌بندی» (نمای analytics) چهارمین تب همین نوار است؛ در آن نما سه تب دیگر غیرفعال‌اند */
  const cur=state.view==="analytics"?"ranking":state.mode;
  $$('#mapModeTabs .map-mode-tab').forEach(x=>x.classList.toggle('active',x.dataset.mode===cur));
  /* زیرتب‌های «تحلیل»: مصرف و ناهنجاری / مالی و عملکرد */
  $$('#analysisTabs .map-mode-tab').forEach(x=>x.classList.toggle('active',x.dataset.sub===state.view));
}

function activeAreas(){
  return state.selectedAreas.length ? state.selectedAreas : (state.chartArea ? [state.chartArea] : []);
}

function ensureMapMetric(){
  if(!MODE_METRICS[state.mode].includes(window.__MAP_METRIC))
    window.__MAP_METRIC=MODE_METRICS[state.mode][0];
}

function rerenderHome(){
  if(state.view==="trend") return rerenderTrend();   /* تب روند دادهٔ مستقل (150.xlsx) دارد و به بارگذاری گزارش 1520 وابسته نیست */
  if(!state.loaded)return;
  if(state.view==="analytics") return rerenderAnalytics();
  if(state.view==="anomaly") return rerenderAnomaly();
  if(state.view==="finance") return rerenderFinance();
  if(state.view==="report") return rerenderReport();
  renderHomeView();
}

/* «در حال بارگذاری» فقط وقتی ماژول تب هنوز Load نشده */
async function viewModule(name){
  if(!viewMods[name]){ const c=$("#viewContainer"); if(c) c.innerHTML=`<section class="card empty loading-state"><div class="loader"></div><h3>در حال بارگذاری…</h3></section>`; }
  try{ return await loadView(name); }
  catch(e){ console.error(e); const c=$("#viewContainer"); if(c) c.innerHTML=`<section class="card empty"><h3>بارگذاری این بخش انجام نشد</h3><p>اتصال را بررسی و دوباره تلاش کنید.</p></section>`; return null; }
}
/* تب خروجی (چاپ / PDF): همان فیلترهای جاری امور و کاربری فقط برای محاسبات */
async function rerenderReport(){
  if(!state.loaded)return;
  const m=await viewModule("report"); if(!m||state.view!=="report")return;
  m.renderReport({
    rows:filteredRows(), period:state.period, activeAreas:activeAreas(), settlement:SETTLEMENT[state.settlement].label,
    selectedUsages:state.selectedUsages, usageTotal:uniqueSorted(state.rows,"usage").length
  });
  if(window.lucide)lucide.createIcons();
}
/* تب تحلیل/رتبه: baseRows = داده کل استان با همان فیلترهای کاربری/شهروروستا ولی بدون فیلتر امور — مبنای «٪ از استان». */
async function rerenderAnalytics(){
  if(!state.loaded)return;
  const m=await viewModule("analytics"); if(!m||state.view!=="analytics")return;
  m.renderAnalytics({rows:filteredRows(), baseRows:chartBaseRows(), activeAreas:activeAreas()});
  if(window.lucide)lucide.createIcons();
}
function anomalySourceRows(){
  /* دادهٔ کامل؛ فیلتر نیروی مسلح و شهر/روستا را خود تب ناهنجاری (نوار اختصاصی) اعمال می‌کند */
  return state.rows||[];
}
async function rerenderFinance(){
  if(!state.loaded)return;
  const m=await viewModule("finance"); if(!m||state.view!=="finance")return;
  /* فیلتر نیروی مسلح و شهر/روستا را خود تب مالی (نوار اختصاصی) اعمال می‌کند */
  m.renderFinance({rows:state.rows||[], periodDays:window.__REPORT_DAYS||0});
  if(window.lucide)lucide.createIcons();
}
/* ───── تب روند: دادهٔ مستقل data/150.xlsx (Cache → Manifest → Worker) با همان خط‌لوله و رجیستری تب‌های دیگر ───── */
const trend={rec:null,key:"",syncing:null,error:"",checked:false};
function updateHeader(){
  const t=state.view==="trend"&&trend.rec;
  const p=t?trend.rec.processedData.period:state.period; if(!p)return;
  $("#periodFrom").textContent=p.from||"—"; $("#periodTo").textContent=p.to||"—";
  $("#yearDays").textContent=p.yearDay?Number(p.yearDay).toLocaleString("fa-IR"):"—";
  const sn=$("#sourceName"); if(sn) sn.textContent=((t?DATASETS.trend.file:DATASETS.main.file)||"").split("/").pop();
}
function showTrendError(msg){
  const c=$("#viewContainer"); if(!c)return;
  c.innerHTML=`<section class="card empty"><h3>بارگذاری داده‌های روند انجام نشد</h3><p>${esc(msg)}</p><p>فایل مورد انتظار: <b>${esc(DATASETS.trend.file.replace("./",""))}</b></p><p><button type="button" class="tr-set" id="trendRetry">تلاش دوباره</button></p></section>`;
  $("#trendRetry")?.addEventListener("click",()=>{trend.error="";rerenderTrend();});
}
/* مدیر: پس از تبدیل خودکار Excel، نتیجهٔ انتشار نسخهٔ سریع (فقط وقتی واقعاً انجام شد یا شکست خورد) اطلاع داده می‌شود */
function reportPublish(p){
  if(!p||typeof p.then!=="function")return;
  p.then(r=>{
    if(r?.ok) toast("نسخهٔ سریع داده ساخته و برای سایر کاربران منتشر شد.","ok",6000);
    else if(r&&r.reason!=="skip") toast("ساخت نسخهٔ سریع داده انجام نشد؛ برنامه همچنان با خواندن مستقیم Excel کار می‌کند.","warn",9000);
  });
}
async function syncTrend({user=false}={}){
  if(trend.syncing)return trend.syncing;
  trend.syncing=(async()=>{
    try{
      if(!trend.rec){ const c=await getCachedRecord("trend").catch(()=>null); if(c){ trend.rec=c; trend.key=(c.hash||"")+"|"+c.version; if(state.view==="trend"){ updateHeader(); rerenderTrend(); } } }
      const res=await syncDataset("trend",{force:user}); trend.checked=true; reportPublish(res.publish);
      if(res.record){ const k=(res.record.hash||"")+"|"+res.record.version, changed=k!==trend.key; trend.rec=res.record; trend.key=k; if(changed&&state.view==="trend"){ updateHeader(); rerenderTrend(); } }
      if(res.status==="updated"&&user) toast("داده جدید روند دریافت و اعمال شد.","ok",5000);
      else if(res.status==="unchanged"&&user) toast("داده روند تغییری نکرده است.","ok");
      else if(res.status==="rejected") toast("فایل جدید روند پذیرفته نشد و داده قبلی حفظ شد: "+res.problems.join(" · "),"err",12000);
      else if(res.status==="offline"&&user) toast("اتصال به سرور برقرار نشد؛ داده ذخیره‌شده روند نمایش داده می‌شود.","warn",5000);
      else if(res.status==="error"&&!trend.rec){ trend.error=res.problems.join(" · "); if(state.view==="trend") showTrendError(trend.error); }
    }catch(e){ console.error(e); if(!trend.rec){ trend.error=e.message||String(e); if(state.view==="trend") showTrendError(trend.error); } }
    finally{ trend.syncing=null; }
  })();
  return trend.syncing;
}
async function rerenderTrend(){
  if(state.view!=="trend")return;
  if(!trend.rec){
    if(trend.error) return showTrendError(trend.error);
    const c=$("#viewContainer"); if(c) c.innerHTML=`<section class="card empty loading-state"><div class="loader"></div><h3>در حال بارگذاری داده‌های روند…</h3><p>فایل <b>${esc(DATASETS.trend.file.replace("./",""))}</b></p></section>`;
    syncTrend(); return;
  }
  updateHeader();
  const m=await viewModule("trend"); if(!m||state.view!=="trend"||!trend.rec)return;
  m.renderTrend({data:trend.rec.processedData, onSettings:()=>$("#menuBtn")?.click()});
  if(!trend.checked) syncTrend();     // فقط یک‌بار در هر نشست: بررسی Manifest در پس‌زمینه
}
async function rerenderAnomaly(){
  if(!state.loaded)return;
  const m=await viewModule("anomaly"); if(!m||state.view!=="anomaly")return;
  const src=anomalySourceRows();
  m.renderAnomaly({rows:src, baseRows:src, activeAreas:[], periodDays:window.__REPORT_DAYS||0});
  if(window.lucide)lucide.createIcons();
}

function renderHomeView(){
  ensureMapMetric();
  const base=chartBaseRows();
  // for map coloring use all areas filtered only by usage
  renderMap(base,{
    selectedArea: state.chartArea || (state.selectedAreas.length===1?state.selectedAreas[0]:""),
    selectedAreas: state.selectedAreas,
    metric: window.__MAP_METRIC,
    mode: state.mode,
    standardClasses: thresholdClasses,
    onSelect: area=>{
      // map click: single select
      if(state.chartArea===area){
        state.chartArea="";
      }else{
        state.chartArea=area;
        state.selectedAreas=[]; // clear multi when map select
      }
      updateAreaLabel();
      fillAreaDropdown();
      syncCitySubFilter();
      rerenderHome();
    }
  });
  // cards for selected
  const cardRows=filteredRows();
  renderProvince(cardRows,{mode:state.mode,breakdown:"area"});
  if(window.lucide)lucide.createIcons();
}

/* گروه نوار ناوبری: «تحلیل» = مصرف+مالی · «دفتر درآمد» = نقشه/آمار + رتبه‌بندی · روند · پرینت (گزارش) */
const VIEW_GROUP={home:"home",analytics:"home",anomaly:"analysis",finance:"analysis",trend:"trend",report:"report"};
const lastInGroup={home:"home",analysis:"anomaly",trend:"trend",report:"report"};   // آخرین زیرتب هر گروه؛ با بازگشت به گروه همان باز می‌شود
function setView(view){
  if(!canUseMenu(VIEW_GROUP[view]||"home")) return;
  state.view=view;
  lastInGroup[VIEW_GROUP[view]]=view;
  $$('.ribbon-item').forEach(x=>x.classList.toggle('active',x.dataset.group===VIEW_GROUP[view]));
  document.body.classList.toggle("map-view",view==="home");
  document.body.classList.toggle("analytics-view",view==="analytics");
  document.body.classList.toggle("anomaly-view",view==="anomaly");
  document.body.classList.toggle("finance-view",view==="finance");
  document.body.classList.toggle("report-view",view==="report");
  document.body.classList.toggle("trend-view",view==="trend");
  syncModeTabs();
  const vc=$("#viewContainer"); if(vc){ vc.onclick=null; vc.onchange=null; }   // رویداد تب‌های تحلیل/خروجی هنگام خروج آزاد می‌شود
  if(view!=="report") viewMods.report?.clearReportPageStyle();
  if(view!=="trend") viewMods.trend?.leaveTrend?.();
  updateHeader();
  if(view==="home"||view==="analytics"||view==="anomaly"||view==="finance"||view==="report"||view==="trend") rerenderHome();
}

/* ───────── داده: Cache اول (IndexedDB) → Manifest → فقط در صورت تغییر، دانلود + Worker ───────── */
const SOURCE_NAME=(DATASETS.main.file||"").split("/").pop();
function toast(msg,kind="ok",ms=3800){
  let t=$("#appToast");
  if(!t){ t=document.createElement("div"); t.id="appToast"; t.className="app-toast"; t.setAttribute("role","status"); t.setAttribute("aria-live","polite"); document.body.appendChild(t); }
  t.textContent=msg; t.dataset.kind=kind; t.classList.add("show");
  clearTimeout(toast._t); toast._t=setTimeout(()=>t.classList.remove("show"),ms);
}
function showLoadError(message){
  const c=$("#viewContainer"); if(!c||state.view==="trend")return;
  c.innerHTML=`<section class="card empty"><h3>بارگذاری فایل Excel انجام نشد</h3><p>${esc(message)}</p><p>فایل مورد انتظار: <b>${esc(DATASETS.main.file.replace("./",""))}</b></p><p class="hint">برای اجرای محلی از یک سرور ساده استفاده کنید (مثلاً <code>npx serve .</code> یا Live Server در VS Code).</p></section>`;
}
/* اعمال دادهٔ پردازش‌شده — معادل بخش دوم load() قبلی؛ منطق/محاسبات دست‌نخورده */
function applyRecord(rec){
  const key=(rec.hash||"")+"|"+rec.version;
  if(state.loaded && key===state.datasetKey) return false;
  const p=rec.processedData;
  state.datasetKey=key;
  setDatasetVersion(rec.hash||rec.version);
  invalidateFinanceCache();
  state.rows=p.rows; state.loaded=true; state.period=p.period;
  window.__REPORT_MONTHS=p.period.months||1;
  window.__REPORT_DAYS=p.period.days||0;
  updateHeader();
  /* انتخاب‌هایی که در دادهٔ جدید وجود ندارند حذف می‌شوند */
  const areas=new Set(p.rows.map(r=>r.area)), usages=new Set(p.rows.map(r=>r.usage)), cities=new Set(p.rows.map(r=>r.city));
  const before=state.selectedAreas.length+(state.chartArea?1:0)+state.selectedUsages.length+state.selectedCities.length;
  state.selectedAreas=state.selectedAreas.filter(a=>areas.has(a));
  if(state.chartArea&&!areas.has(state.chartArea)) state.chartArea="";
  state.selectedUsages=state.selectedUsages.filter(u=>usages.has(u));
  state.selectedCities=state.selectedCities.filter(c=>cities.has(c));
  const removed=before-(state.selectedAreas.length+(state.chartArea?1:0)+state.selectedUsages.length+state.selectedCities.length);
  if(removed>0) setTimeout(()=>toast(`${removed.toLocaleString("fa-IR")} انتخاب فیلتر که در داده جدید وجود ندارد برداشته شد.`,"warn",6000),0);   // فقط انتخاب فیلتر؛ هیچ داده‌ای حذف نمی‌شود
  fillAreaDropdown(); fillUsageDropdown(); updateAreaLabel(); updateUsageLabel(); updateArmedForcesBtn(); syncCitySubFilter();
  setView(state.view);
  return true;
}
let syncing=false;
async function syncData({user=false}={}){
  if(syncing)return;
  syncing=true; setRefreshState(true);
  try{
    const hadData=state.loaded;
    const res=await syncDataset("main",{force:user});
    reportPublish(res.publish);
    const warn=res.warnings?.length?" ⚠ "+res.warnings[0]:"";
    if(res.record) applyRecord(res.record);
    /* پس از دریافت نسخهٔ واقعاً جدید، پایش خودکار دستیار را در زمان بیکاری مرورگر فعال می‌کنیم. */
    if(res.status==="updated"&&res.record){
      window.__ABFA_AGENT_DATA_VERSION=String(res.record.version||res.record.hash||Date.now());
      window.dispatchEvent(new CustomEvent("abfa:data-updated",{detail:{dataset:"main",version:window.__ABFA_AGENT_DATA_VERSION}}));
    }
    switch(res.status){
      case "updated":
        if(hadData) toast("داده جدید دریافت و اعمال شد."+warn,"ok",5000); else if(warn) toast(warn.trim(),"warn",7000); break;
      case "unchanged":
        if(user) toast(res.downloaded?"داده تغییری نکرده است.":"داده به‌روز است؛ فایل دوباره دانلود نشد.","ok"); break;
      case "offline":
        if(user) toast("اتصال به سرور برقرار نشد؛ داده ذخیره‌شده نمایش داده می‌شود.","warn",5000); break;
      case "rejected":
        toast("فایل جدید پذیرفته نشد و داده قبلی حفظ شد: "+res.problems.join(" · "),"err",12000); break;
      case "error":
        if(state.loaded) toast(res.problems.join(" · "),"err",9000); else { state.loaded=false; showLoadError(res.problems.join(" · ")); } break;
    }
  }catch(e){
    console.error(e);
    if(!state.loaded) showLoadError(e.message||String(e)); else toast("به‌روزرسانی انجام نشد: "+(e.message||e),"err",8000);
  }finally{ syncing=false; setRefreshState(false); }
}
/* شروع: اگر Cache معتبر باشد بلافاصله از آن رندر می‌شود (بدون Excel/XLSX)، سپس در پس‌زمینه Manifest چک می‌شود */
async function boot(){
  const container=$("#viewContainer");
  // کتابخانهٔ آیکن در پس‌زمینه بارگذاری می‌شود و هرگز نمایش دادهٔ Cache را معطل نمی‌کند.
  const lucideReady=window.lucide?Promise.resolve():loadVendor("lucide","lucide").catch(()=>null);
  const cached=await readMainCache();
  if(!cached&&container) container.innerHTML=`<section class="card empty loading-state"><div class="loader"></div><h3>در حال بارگذاری داده…</h3><p>فایل <b>${esc(SOURCE_NAME)}</b></p></section>`;
  if(cached) applyRecord(cached);
  lucideReady.then(()=>window.lucide&&lucide.createIcons());
  await syncData({user:false});
  prefetchTrend();
}
/* تب «روند» را در زمان بیکاریِ مرورگر آماده می‌کند تا هنگام ورود به آن، دادهٔ آماده باشد.
   فقط وقتی که نسخهٔ فشردهٔ تازه روی سرور هست (دانلود کوچک) یا کاربر مدیر است (تبدیل خودکار Excel)؛ برای بقیه، Excel سنگین بی‌دلیل دانلود نمی‌شود. */
function prefetchTrend(){
  if(trend.rec||trend.syncing||trend.checked)return;
  const run=async()=>{ try{ if(trend.rec||trend.syncing||trend.checked)return; if(isAdmin()||await fastReady("trend")) syncTrend(); }catch(e){ console.warn("prefetch trend",e); } };
  if(window.requestIdleCallback) requestIdleCallback(run,{timeout:4000}); else setTimeout(run,1500);
}

// Mode tabs (فقط صفحه هوم؛ در تب تحلیل مخفی است)
$$('#mapModeTabs .map-mode-tab').forEach(b=>{
  b.addEventListener('click',()=>{
    const m=b.dataset.mode;
    if(m==="ranking"){ if(state.view!=="analytics") setView("analytics"); return; }
    state.mode=m;
    if(state.view!=="home"){ setView("home"); return; }   // از «رتبه‌بندی» به نقشه/آمار برمی‌گردد
    syncModeTabs();
    ensureMapMetric();
    rerenderHome();
  });
});
// زیرتب‌های «تحلیل»
$$('#analysisTabs .map-mode-tab').forEach(b=>{
  b.addEventListener('click',()=>{ if(state.view!==b.dataset.sub) setView(b.dataset.sub); });
});

// Dropdown toggles — با موقعیت‌دهی پویا (fixed) تا همیشه روی صفحه و کامل دیده شود، بدون افتادن پشت چیز دیگری و بدون نیاز به اسکرول جداگانه
function closeAllDropdowns(){
  $("#areaDropdown")?.classList.add("hidden");
  $("#usageDropdown")?.classList.add("hidden");
  $("#areaFilterBtn")?.setAttribute("aria-expanded","false");
  $("#usageFilterBtn")?.setAttribute("aria-expanded","false");
}
function positionDropdown(btn,dd){
  if(dd.parentElement!==document.body) document.body.appendChild(dd);   // خروج از هر ancestor که ممکن است containing-block را عوض کند
  const r=btn.getBoundingClientRect();
  const vw=innerWidth, vh=innerHeight, margin=8;
  dd.style.maxHeight=Math.min(360,vh-margin*2)+"px";
  let dw=Math.min(dd.scrollWidth||320, vw-margin*2);
  dd.style.width=dw+"px";
  let left=r.right-dw;               // لبه راست دراپ‌داون هم‌تراز لبه راست دکمه (طبیعی برای راست‌به‌چپ)
  left=Math.max(margin,Math.min(left,vw-dw-margin));
  let top=r.bottom+6;
  const h=dd.offsetHeight||Math.min(360,vh-margin*2);
  if(top+h>vh-margin) top=Math.max(margin,r.top-h-6);   // اگر پایین صفحه جا نبود، بالای دکمه باز شود
  dd.style.left=left+"px";
  dd.style.top=top+"px";
}
function toggleDropdown(btn,dd){
  const open=!dd.classList.contains("hidden");
  closeAllDropdowns();
  if(!open){
    dd.classList.remove("hidden");
    positionDropdown(btn,dd);
    btn.setAttribute("aria-expanded","true");
  }
}
window.addEventListener("resize",()=>{
  const dd=$("#areaDropdown"); if(dd&&!dd.classList.contains("hidden")) positionDropdown($("#areaFilterBtn"),dd);
  const du=$("#usageDropdown"); if(du&&!du.classList.contains("hidden")) positionDropdown($("#usageFilterBtn"),du);
});

$("#areaFilterBtn")?.addEventListener("click",e=>{
  e.stopPropagation();
  toggleDropdown(e.currentTarget,$("#areaDropdown"));
});

$("#usageFilterBtn")?.addEventListener("click",e=>{
  e.stopPropagation();
  toggleDropdown(e.currentTarget,$("#usageDropdown"));
});

document.addEventListener("click",()=>closeAllDropdowns());
$("#areaDropdown")?.addEventListener("click",e=>e.stopPropagation());
$("#usageDropdown")?.addEventListener("click",e=>e.stopPropagation());
$("#citySubInline")?.addEventListener("click",e=>e.stopPropagation());

// فیلتر چرخشی شهر/روستا: هر کلیک حالت بعدی؛ همه محاسبات (هوم، نقشه، تحلیل، خروجی) بر همان اساس
$("#settlementBtn")?.addEventListener("click",()=>{
  state.settlement=nextOf(SETTLEMENT_ORDER,state.settlement);
  updateSettlementBtn();
  rerenderHome();
});

// فیلتر کاربری: کلید چرخشی نیروهای مسلح
$("#armedForcesBtn")?.addEventListener("click",()=>{
  state.armedForces=nextOf(ARMED_ORDER,state.armedForces);
  updateArmedForcesBtn();
  rerenderHome();
});

// منوی همبرگری تنظیمات: با هر تغییر، تب‌های تحلیل/خروجی دوباره محاسبه می‌شوند
initSettingsMenu({
  button:$("#menuBtn"),
  beforeOpen:ensureAnomalySettings,
  getOptions:id=>(id==="usages.important"||id==="anomaly.disabledUsages"||id==="fin.disabledUsages") ? uniqueSorted(state.rows||[],"usage") : []
});
let settingsRaf=0;
onSettingsChange(()=>{
  cancelAnimationFrame(settingsRaf);
  settingsRaf=requestAnimationFrame(()=>{ if(state.view==="analytics"||state.view==="anomaly"||state.view==="finance"||state.view==="report"||state.view==="trend") rerenderHome(); });
});

// کلید پاک‌کن روی کانواس نقشه (هوم): پاک کردن انتخاب امور
window.addEventListener("map-clear-areas",()=>{
  state.selectedAreas=[];
  state.chartArea="";
  updateAreaLabel();
  fillAreaDropdown();
  syncCitySubFilter();
  rerenderHome();
});

// Clear buttons
$("#areaClearBtn")?.addEventListener("click",()=>{
  state.selectedAreas=[];
  state.chartArea="";
  updateAreaLabel();
  fillAreaDropdown();
  syncCitySubFilter();
  rerenderHome();
});
$("#usageClearBtn")?.addEventListener("click",()=>{
  state.selectedUsages=[];
  updateUsageLabel();
  fillUsageDropdown();
  rerenderHome();
});
$("#citySubClearBtn")?.addEventListener("click",()=>{
  state.selectedCities=[];
  fillCitySubChips();
  rerenderHome();
});

$("#logoutBtn")?.addEventListener("click",async()=>{ const b=$("#logoutBtn"); if(b)b.disabled=true; try{ await logout(); }finally{ location.reload(); } });
window.addEventListener("tf-session-ended",()=>location.reload());   // نشست منقضی/باطل شد: داده کش‌شده پاک شده و صفحهٔ ورود نمایش داده می‌شود
$("#refreshBtn").addEventListener("click",()=>{ if(state.view==="trend") return void syncTrend({user:true}); state.loaded?syncData({user:true}):boot(); });   // همان کلید «به‌روزرسانی» موجود

$$('.ribbon-item').forEach(b=>{
  b.addEventListener('click',()=>{
    if(b.disabled)return;
    const g=b.dataset.group;
    if(VIEW_GROUP[state.view]===g) return;                 // همین گروه فعال است؛ زیرتب فعلی حفظ می‌شود
    setView(lastInGroup[g]||b.dataset.view);
  });
});

window.addEventListener("map-metric-change",e=>{
  if(state.view!=="home")return;
  window.__MAP_METRIC=e.detail.metric;
  rerenderHome();
});
window.addEventListener("map-mode-change",e=>{
  if(state.view!=="home")return;
  state.mode=e.detail.mode;
  syncModeTabs();
  ensureMapMetric();
  rerenderHome();
});

if(window.lucide)lucide.createIcons();

/* ---- Auth gate ---- */
function applyMenuPermissions() {
  const map={home:"home",analysis:"analysis",trend:"trend",report:"report"};
  $(".ribbon-item").forEach(el=>{
    const allowed=canUseMenu(map[el.dataset.group]||"home");
    el.hidden=!allowed;
    el.setAttribute("aria-hidden",String(!allowed));
  });
  const allowedGroups=Object.keys(map).filter(k=>canUseMenu(map[k]));
  if(allowedGroups.length && !canUseMenu(VIEW_GROUP[state.view]||"home")){
    const first=allowedGroups[0];
    setView(first==="analysis"?"anomaly":first);
  }
}
function showApp() {
  const overlay = document.getElementById("loginOverlay");
  const shell = document.getElementById("appShell");
  if (overlay) overlay.hidden = true;
  if (shell) shell.hidden = false;
  // دستیار ابتدا با مجوز ذخیره‌شدهٔ نشست بررسی می‌شود تا منتظر پاسخ شبکه نماند.
  const initAgentIfAllowed=()=>{
    if(canUseAgent()) import("./agent/smartAgent.js").then(m=>m.initSmartAgent()).catch(e=>console.warn("Smart Agent load failed",e));
  };
  initAgentIfAllowed();
  // سپس مجوزها از سرور تازه‌سازی و در صورت تغییر دوباره بررسی می‌شوند.
  me().catch(e=>console.warn("Permission refresh failed",e)).finally(()=>{
    applyMenuPermissions();
    initAgentIfAllowed();
  });
  boot();
  registerPWA();
}

function showLogin({preloadCache = true} = {}) {
  const overlay = document.getElementById("loginOverlay");
  const shell = document.getElementById("appShell");
  if (overlay) overlay.hidden = false;
  if (shell) shell.hidden = true;
  // Cache در زمان تایپ آماده می‌شود؛ در نشست منقضی، ابتدا پاک‌سازی کامل و سپس پیش‌خوانی انجام می‌شود.
  if(preloadCache) readMainCache();
  loadVendor("lucide","lucide").then(()=>window.lucide&&lucide.createIcons()).catch(()=>null);
  const form = document.getElementById("loginForm");
  const errEl = document.getElementById("loginError");
  const btn = document.getElementById("loginBtn");
  if (!form) return;
  // چشم نمایش/مخفی رمز
  const passInput = document.getElementById("loginPass");
  const passToggle = document.getElementById("loginPassToggle");
  if (passToggle && passInput) {
    passToggle.onclick = () => {
      const show = passInput.type === "password";
      passInput.type = show ? "text" : "password";
      const icon = document.getElementById("loginPassIcon");
      if (icon) {
        icon.setAttribute("data-lucide", show ? "eye-off" : "eye");
        if (window.lucide) lucide.createIcons({ nodes: [icon] });
      }
      passToggle.setAttribute("aria-label", show ? "مخفی کردن رمز" : "نمایش رمز");
    };
  }
  if (window.lucide) lucide.createIcons();
  warmUp();   // Apps Script همین حالا بیدار می‌شود تا ورود کند نباشد
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    errEl.hidden = true;
    btn.disabled = true;
    btn.textContent = "در حال ورود…";
    try {
      const u = document.getElementById("loginUser").value.trim();
      const p = document.getElementById("loginPass").value;
      await login(u, p);
      showApp();
    } catch (e) {
      errEl.textContent = e.message || "ورود ناموفق";
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = "ورود";
    }
  };
}

if (USE_SECURE_BACKEND) {
  if (isLoggedIn()) {
    showApp();
  } else {
    if (hasSessionResidue()) {
      // ابتدا Cache متعلق به نشست منقضی پاک شود؛ بعد پیش‌خوانی برای ورود جدید شروع شود.
      const cleanup = endSession("expired", { notify: false });
      showLogin({preloadCache: false});
      cleanup.finally(()=>{ mainCachePromise = null; readMainCache(); });
    } else showLogin();
  }
} else {
  showApp();
}
