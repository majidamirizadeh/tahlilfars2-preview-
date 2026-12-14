/* دستیار تحلیلی آبفا: فهم سؤال با Groq؛ محاسبات فقط در موتورهای داخلی ۱۵۲۰ و ۱۵۰ انجام می‌شود. */
import {getCachedRecord, syncDataset} from "../data/dataLoader.js";
import {canUseAgent, parseAgentQuestion} from "../auth/auth.js";
import {META, calc} from "../engines/metrics.js";
import {prepare, filterRecs, sumItems, over, MAIN, METRICS as TREND_METRICS, PARTS, fmtFa, forecastMetric, yearEnd, addMonths} from "../engines/trendEngine.js";
import {analyzeAnomalies} from "../engines/anomalyEngine.js";
import {analyzeFinance, buildFinView} from "../engines/financeEngine.js";
import {scopeRows, ARMED_DEFAULT} from "../filters/scopeFilters.js";

let initialized=false, recognition=null, listening=false;
const $=(s,root=document)=>root.querySelector(s);
const normalize=value=>String(value??"").replace(/[۰-۹]/g,d=>"۰۱۲۳۴۵۶۷۸۹".indexOf(d))
 .replace(/[٠-٩]/g,d=>"٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/ي/g,"ی").replace(/ك/g,"ک")
 .replace(/[‌\s]+/g," ").replace(/[؟?،,؛;.!:()\[\]{}]/g," ").trim().toLowerCase();

const BASE_METRICS=[
 {id:"idxCycle",words:["دوره وصول مطالبات","دوره وصول","مدت وصول","چرخه وصول"]},
 {id:"idxCollection",words:["درصد وصول","درصد جذب","نرخ وصول","درصد جذب وصول"]},
 {id:"debtRisk",words:["ریسک بدهی","شاخص ریسک"]},{id:"debtGrowth",words:["رشد بدهی","درصد رشد بدهی"]},
 {id:"idxPrice",words:["قیمت هر متر","قیمت آب","قیمت فروش"]},
 {id:"perCollection",words:["سرانه وصول","وصول سرانه","وصول هر مشترک","وصول به ازای هر مشترک","متوسط وصول هر مشترک"]},{id:"perIncome",words:["سرانه درآمد","درآمد سرانه","درآمد هر مشترک","درآمد به ازای هر مشترک","متوسط درآمد هر مشترک"]},
 {id:"perConsumption",words:["سرانه مصرف","مصرف سرانه","مصرف هر مشترک","مصرف به ازای هر مشترک","متوسط مصرف هر مشترک","مصرف ماهانه هر مشترک"]},{id:"perDebt",words:["سرانه بدهی","بدهی سرانه","بدهی هر مشترک","بدهی به ازای هر مشترک"]},
 {id:"debtStart",words:["بدهی اول دوره","بدهی ابتدای دوره"]},{id:"debtEnd",words:["بدهی","مانده مطالبات","مانده بدهی"]},
 {id:"collection",words:["وصول","دریافتی","وصولی"]},{id:"consumption",words:["مصرف","آب مصرفی"]},
 {id:"income",words:["درآمد","فروش","آب بها"]},{id:"customers",words:["مشترک","اشتراک"]}
];
const BASE_LABELS={idxCycle:"دوره وصول مطالبات",idxCollection:"درصد وصول",debtRisk:"شاخص ریسک بدهی",debtGrowth:"درصد رشد بدهی",
 idxPrice:"قیمت هر مترمکعب",debtStart:"بدهی ابتدای دوره",debtEnd:"بدهی پایان دوره",collection:"وصول",consumption:"مصرف",
 income:"درآمد",customers:"تعداد مشترک",perCollection:"سرانه وصول",perIncome:"سرانه درآمد",perConsumption:"سرانه مصرف",perDebt:"سرانه بدهی"};
const MONTHS=["فروردین","اردیبهشت","خرداد","تیر","مرداد","شهریور","مهر","آبان","آذر","دی","بهمن","اسفند"];
const TREND_KEYS=[
 {id:"consumption",words:["مصرف","آب مصرفی"]},{id:"income",words:["درآمد خالص","درآمد","فروش"]},
 {id:"collection",words:["وصول","وصولی","دریافتی"]},{id:"ratio",words:["درصد وصول","نرخ وصول","درصد جذب"]},
 {id:"water",words:["آب بها","آب‌بها"]},{id:"sewage",words:["فاضلاب بها","فاضلاب‌بها"]},
 {id:"excess",words:["مازاد ظرفیت"]},{id:"hot",words:["فصل گرم"]},
 {id:"tax",words:["مالیات"]},{id:"other",words:["سایر درآمد"]}
];
function contains(q,words){return words.some(w=>q.includes(normalize(w)));}
/* فرهنگ مترادف‌های محاوره‌ای آبفا؛ فقط متن سؤال را استاندارد می‌کند و به داده/فرمول دست نمی‌زند. */
function canonicalizeQuestion(value){
 let q=normalize(value);
 const aliases=[
  ["درصد جذب وصول","درصد وصول"],["نرخ جذب وصول","درصد وصول"],["نرخ جذب","درصد وصول"],["درصد وصولی","درصد وصول"],
  ["دوره گردش مطالبات","دوره وصول مطالبات"],["مدت گردش مطالبات","دوره وصول مطالبات"],["مدت زمان وصول","دوره وصول مطالبات"],
  ["میزان مصرف","مصرف"],["حجم مصرف","مصرف"],["آب مصرفی","مصرف"],["میزان فروش","درآمد"],["فروش آب","درآمد"],
  ["مشترکین","مشترک"]
 ];
 for(const [from,to] of aliases)q=q.split(normalize(from)).join(normalize(to));
 return q;
}
/* دوره وصول باید قبل از کلیدواژه عمومی «وصول» تشخیص داده شود؛ این شاخص متعلق به گزارش پایه ۱۵۲۰ است. */
function detectCycleMetric(q){
 const aliases=["دوره وصول مطالبات","متوسط دوره وصول مطالبات","میانگین دوره وصول مطالبات","متوسط دوره وصول","میانگین دوره وصول","دوره وصول","مدت وصول مطالبات","مدت زمان وصول مطالبات","چند روز طول میکشد مطالبات وصول شود","چند روز طول می کشد مطالبات وصول شود","dso"];
 return contains(q,aliases)?"idxCycle":"";
}
function detectBaseMetric(q){
 const cycle=detectCycleMetric(q);if(cycle)return cycle;
 for(const x of BASE_METRICS)if(contains(q,x.words))return x.id;
 return "";
}
function detectTrendMetric(q){
 // درصد وصول باید پیش از «وصول» و درآمد خالص پیش از «درآمد» شناسایی شود.
 const priority=["ratio","income","collection","consumption","water","sewage","excess","hot","tax","other"];
 for(const id of priority){const x=TREND_KEYS.find(k=>k.id===id);if(x&&contains(q,x.words))return id;}
 return "";
}
function fmtBase(v,id){const m=META[id]||{},n=m.format?m.format(v):Number(v||0).toLocaleString("fa-IR",{maximumFractionDigits:1}),u=m.unitFor?m.unitFor(v):m.unit||"";return u?n+" "+u:n;}
async function loadRecord(id){
 let rec=await getCachedRecord(id);
 if(!rec){const r=await syncDataset(id);rec=r?.record||await getCachedRecord(id);}
 if(!rec?.processedData?.rows?.length)throw new Error("داده پردازش‌شدهٔ فایل "+(id==="trend"?"۱۵۰ (روند)":"۱۵۲۰")+" پیدا نشد. ابتدا داشبورد را به‌روزرسانی کنید.");
 return rec;
}
/* تشخیص محدوده از روی نام واقعی امور/شهرها؛ وجود واژهٔ «شهر» الزامی نیست. */
function detectBaseScope(rows,q){
 const values=k=>[...new Set((rows||[]).map(r=>String(r[k]||"").trim()).filter(Boolean))];
 const matchValues=list=>list.filter(v=>v&&q.includes(normalize(v))).sort((a,b)=>normalize(b).length-normalize(a).length);
 const cityNames=matchValues(values("city"));
 // عنوان امور در فایل معمولاً با پیشوند «امور» ذخیره شده؛ نام کوتاه آن هم برای سؤال‌های محاوره‌ای تطبیق داده می‌شود.
 const areaNames=values("area").filter(v=>q.includes(normalize(v))||q.includes(normalize(v).replace(/^امور\s*/,""))).sort((a,b)=>normalize(b).length-normalize(a).length);
 const asksArea=q.includes("امور");
 // تشخیص کاربری از نام کامل یا عبارت رایج آن؛ نوشتن واژه «کاربری» الزامی نیست.
 const usageValues=values("usage");
 const usageAliases=[
  {terms:["نیروی مسلح","نیروهای مسلح","مسلح"],test:v=>/نیرو(?:ی|های)\s*مسلح/.test(normalize(v))},
  {terms:["فضای سبز"],test:v=>normalize(v).includes("فضای سبز")},
  {terms:["عمومی دولتی"],test:v=>normalize(v).includes("عمومی دولتی")}
 ];
 const usageNames=usageValues.filter(v=>{
  const nv=normalize(v);
  return (nv.length>=3&&q.includes(nv))||usageAliases.some(a=>a.test(v)&&a.terms.some(t=>q.includes(normalize(t))));
 }).sort((a,b)=>normalize(b).length-normalize(a).length);
 // «بدون» باید کاربری را از مجموعه حذف کند، نه اینکه جست‌وجوی کاربری را نامعتبر کند.
 const usageExclusions=usageValues.filter(v=>q.includes("بدون "+normalize(v))||(normalize(v).includes("فضای سبز")&&q.includes("بدون فضای سبز")));
 const asksUsage=q.includes("کاربری")||usageNames.length>0||usageExclusions.length>0;
 const asksRural=contains(q,["روستا","روستاها","روستایی","روستاییان"]);
 const asksUrban=contains(q,["شهرها","شهرهای","شهری"])&&!q.includes("بخش");
 const asksCityWord=q.includes("شهر")||q.includes("بخش");
 const provinceAsked=contains(q,["استان فارس","کل استان","استان"]);
 let filtered=rows||[],label="استان فارس",level="province";
 // اگر نام شهر در بیش از یک امور تکرار شده باشد، بدون تأیید کاربر انتخاب نمی‌کنیم.
 let cityName=cityNames[0]||"";
 /* اگر نام امور و شهر یکسان باشد، بدون تصریح «شهر» منظور را کل امور می‌گیریم؛ شهر با عبارت «شهر مرودشت» قابل درخواست است. */
 const sameAreaCity=cityName&&areaNames.some(v=>normalize(v).replace(/^امور\s*/,"")===normalize(cityName));
 if(cityName&&sameAreaCity&&!asksCityWord){
   const areaName=areaNames.find(v=>normalize(v).replace(/^امور\s*/,"")===normalize(cityName));
   filtered=filtered.filter(r=>normalize(r.area)===normalize(areaName));
   label=areaName;level="area";
 }else if(cityName){
   const parents=[...new Set(filtered.filter(r=>normalize(r.city)===normalize(cityName)).map(r=>String(r.area||"").trim()))];
   if(parents.length>1&&!asksArea)return {rows:[],label:cityName,level:"city",clarification:"نام «"+cityName+"» در بیش از یک امور دیده می‌شود. نام امور مربوط را هم مشخص کنید تا محدوده اشتباه انتخاب نشود."};
   filtered=filtered.filter(r=>normalize(r.city)===normalize(cityName));
   if(asksArea){
     const areaName=areaNames[0];
     if(!areaName)return {rows:[],label:"امور نامشخص",level:"area",clarification:"نام امور در سؤال آمده، اما نام آن در داده پیدا نشد. نام امور را دقیق‌تر بنویسید."};
     filtered=filtered.filter(r=>normalize(r.area)===normalize(areaName));
     if(!filtered.length)return {rows:[],label:areaName+" / "+cityName,level:"city",clarification:"شهر «"+cityName+"» در امور «"+areaName+"» پیدا نشد. نام شهر یا امور را تأیید کنید."};
     label=areaName+" / "+cityName;
   }else label=(parents[0]?parents[0]+" / ":"")+cityName;
   level="city";
 }else if(asksArea){
   const areaName=areaNames[0];
   if(!areaName)return {rows:[],label:"امور نامشخص",level:"area",clarification:"نام امور در سؤال آمده، اما در داده پیدا نشد. نام امور را دقیق‌تر بنویسید."};
   filtered=filtered.filter(r=>normalize(r.area)===normalize(areaName));
   label=areaName;level="area";
 }else if(areaNames.length&&!asksCityWord&&!asksUrban&&!asksRural){
   // نام دقیق یکی از امور بدون واژهٔ «امور»
   const areaName=areaNames[0];
   filtered=filtered.filter(r=>normalize(r.area)===normalize(areaName));
   label=areaName;level="area";
 }else if(asksRural||asksUrban){
   const type=asksRural?"روستا":"شهر";
   filtered=filtered.filter(r=>normalize(r.settlementType)===normalize(type));
   label=asksRural?"روستاها":"شهرها";level="settlement";
 }else if(asksCityWord){
   return {rows:[],label:"شهر مشخص نشده",level:"city",clarification:"نام شهر یا بخش را مشخص کنید؛ برای مثال «مصرف شهر کازرون»."};
 }else if(!provinceAsked&&!asksUsage){
   return {rows:[],label:"محدوده مشخص نشده",level:"unknown",clarification:"محدوده سؤال مشخص نیست. نام یک امور، شهر، کاربری یا «کل استان فارس» را بنویسید."};
 }
 if(asksRural||asksUrban){
   const type=asksRural?"روستا":"شهر";
   filtered=filtered.filter(r=>normalize(r.settlementType)===normalize(type));
   label=(label==="استان فارس"?"":label+" / ")+(asksRural?"روستاها":"شهرها");
   level="settlement";
 }
 if(usageExclusions.length){
   const excluded=new Set(usageExclusions.map(normalize));
   filtered=filtered.filter(r=>!excluded.has(normalize(r.usage)));
   label=(label==="استان فارس"?"":label+" / ")+"بدون "+usageExclusions.join("، ");level="usage";
 }else if(asksUsage){
   const usages=usageNames;
   if(!usages.length)return {rows:[],label,level,clarification:"کاربری موردنظر در داده شناسایی نشد. نام دقیق کاربری را بنویسید."};
   const usage=usages[0];
   filtered=filtered.filter(r=>normalize(r.usage)===normalize(usage));
   label=(label==="استان فارس"?"":label+" / ")+usage;level="usage";
 }
 return {rows:filtered,label:label||"استان فارس",level};
}
function answerBase(q,rec,intent){
 const rows=rec.processedData.rows,id=intent?.metric&&BASE_LABELS[intent.metric]?intent.metric:detectBaseMetric(q);
 if(!id)return "شاخص گزارش ۱۵۲۰ مشخص نیست. درباره تعداد مشترک، مصرف، درآمد، وصول، بدهی، درصد وصول، دوره وصول، ریسک بدهی و سرانه‌ها سؤال کنید.";
 const scope=detectBaseScope(rows,q);if(scope.clarification)return scope.clarification;if(!scope.rows.length)return "برای محدوده‌ای که مشخص کردید رکوردی در گزارش ۱۵۲۰ پیدا نکردم؛ نام محدوده را بررسی کنید."
 window.__REPORT_MONTHS=rec.processedData.period?.months||1;window.__REPORT_DAYS=rec.processedData.period?.days||1;
 let out="در "+scope.label+"، "+BASE_LABELS[id]+" برابر **"+fmtBase(calc(scope.rows,id),id)+"** است.";
 if(contains(q,["مشکل","مشکلات","تحلیل","علت","چرا","ناهنجاری"])&&id!=="consumption")
   out+="\n\nتوجه: این عدد از محاسبهٔ شاخص واقعی به‌دست آمده است؛ اما موتور تشخیص ناهنجاری فعلی فقط برای مصرف طراحی شده و برای این شاخص، علت یا رتبهٔ مشکل را محاسبه نمی‌کند. برای تشخیص دقیق‌تر باید تحلیل مالی مستقل اضافه شود.";
 return out;
}

/* تحلیل توصیفی مصرف با موتور رسمی ناهنجاری */
function answerAnomaly(q,rec){
 const rows=scopeRows(rec.processedData.rows||[],{armed:ARMED_DEFAULT,settlement:"all"}),scope=detectBaseScope(rows,q);
 if(scope.clarification)return scope.clarification;
 if(!scope.rows.length)return "برای محدوده موردنظر داده‌ای در گزارش ۱۵۲۰ پیدا نشد؛ نام محدوده را بررسی کنید."
 const keys=new Set(scope.rows.map(r=>[r.area,r.city,r.usage].join("\u0000")));
 const result=analyzeAnomalies(rows),selected=result.records.filter(r=>keys.has([r.area,r.city,r.usage].join("\u0000")));
 if(!selected.length)return "برای این محدوده رکورد قابل تحلیل پیدا نشد.";
 const labels={veryHighPer:"سرانه بسیار بالا",veryLowPer:"سرانه بسیار پایین",zero:"صفرمصرف",highZeroRate:"نرخ بالای صفرمصرف",ciVeryHigh:"تمرکز مصرف بالا",ciVeryLow:"تمرکز مصرف پایین",highVolume:"حجم مصرف بالا",manyCustLowUse:"مشترک زیاد با مصرف کم"};
 const rows2=selected.map(r=>({r,a:r.affairsAnalysis||{}}));
 const flagged=rows2.filter(x=>x.a.alertTypes?.length||x.r.status==="invalid"||x.r.status==="partial").sort((x,y)=>(y.a.priorityScore??-1)-(x.a.priorityScore??-1));
 const zero=rows2.filter(x=>x.r.customers>0&&(x.a.zeroRate||0)>0);
 const cons=rows2.reduce((s,x)=>s+(x.r.consumption||0),0),cust=rows2.reduce((s,x)=>s+(x.r.customers||0),0);
 const out=["تحلیل مصرف "+scope.label+":","رکورد بررسی‌شده: "+fmtFa(rows2.length)+"؛ مشترک: "+fmtFa(cust)+"؛ مصرف: "+fmtFa(cons)+" مترمکعب؛ سرانه کل: "+(cust?fmtFa(cons/cust,2):"—")+" مترمکعب به‌ازای هر مشترک.","هشدارهای آماری در مقایسه با شهرهای همان امور: "+fmtFa(flagged.length)+"؛ رکورد صفرمصرف یا زیر آستانه: "+fmtFa(zero.length)+"."];
 if(flagged.length){out.push("موارد اولویت‌دار:");
  flagged.slice(0,8).forEach((x,i)=>{const a=x.a,issue=(a.alertTypes||[]).map(k=>labels[k]||k).join("، ")||(x.r.status==="invalid"?"کیفیت داده نامعتبر":x.r.status==="partial"?"داده ناقص":"نیازمند بررسی");out.push((i+1)+") "+x.r.city+" — "+x.r.usage+": "+issue+"؛ مشترک "+fmtFa(x.r.customers)+"؛ مصرف "+fmtFa(x.r.consumption)+"؛ سرانه "+(x.r.per==null?"—":fmtFa(x.r.per,2))+"؛ صدک "+(a.percentile==null?"—":fmtFa(a.percentile,1))+"؛ CI "+(a.ci==null?"—":fmtFa(a.ci,2))+"؛ اولویت "+(a.priorityScore==null?"—":fmtFa(a.priorityScore,1))+".");});
 }else out.push("با آستانه‌های فعلی موتور، هشدار فعالی ثبت نشده است؛ این موضوع نبود قطعی مشکل را ثابت نمی‌کند.");
 if(zero.length)out.push("اقدام پیشنهادی برای صفرمصرف‌ها: بررسی قرائت، کنتور، ثبت اطلاعات و دوره صدور.");
 if(flagged.some(x=>x.a.alertTypes?.includes("veryHighPer")||x.a.alertTypes?.includes("ciVeryHigh")))out.push("برداشت آماری: بخشی از رکوردها سرانه یا تمرکز مصرف بالاتری از جامعه مرجع دارند؛ کاربری، ترکیب مشترکان و صحت قرائت باید بررسی شود.");
 out.push("این هشدارها اولویت بررسی‌اند، نه اثبات هدررفت، تخلف یا علت فیزیکی. آستانه‌ها تابع تنظیمات تب تحلیل ناهنجاری هستند.");
 return out.join("\n");
}

/* تحلیل مالی و هشدارهای وصول/بدهی از موتور رسمی مالی پروژه؛ مدل زبانی فقط متن را توضیح می‌دهد. */
function answerFinanceAnalysis(q,rec){
 const rows=scopeRows(rec.processedData.rows||[],{armed:ARMED_DEFAULT,settlement:"all"});
 const scope=detectBaseScope(rows,q);
 if(scope.clarification)return scope.clarification;
 if(!scope.rows.length)return "برای محدوده موردنظر داده‌ای در گزارش ۱۵۲۰ پیدا نشد.";
 const days=Number(rec.processedData.period?.days)||1;
 const fin=analyzeFinance(rows,{days,tag:rec.version||""});
 if(fin.errors?.length)return "تحلیل مالی به‌دلیل خطای محاسباتی کامل نشد؛ داده و تنظیمات تحلیل مالی باید بررسی شود.";
 const area=scope.level==="area"||scope.level==="city"||scope.level==="usage" ? (scope.rows[0]?.area||"") : "";
 const city=scope.level==="city" ? (scope.rows[0]?.city||"") : "";
 const usage=scope.level==="usage" ? (scope.rows[0]?.usage||"") : "";
 const view=buildFinView(fin,{area,city,usage});
 const c=view.counts||{}, sev=c.sev||{};
 const out=[
  "تحلیل مالی "+scope.label+":",
  "موارد بررسی‌شده: "+fmtFa(view.scopeCount||0)+"؛ موارد دارای هشدار: "+fmtFa(c.any||0)+"؛ عملکرد مطلوب: "+fmtFa(c.good||0)+".",
  "شدت هشدارها — مهم: "+fmtFa(sev[3]||0)+"؛ هشدار: "+fmtFa(sev[2]||0)+"؛ قابل‌توجه: "+fmtFa(sev[1]||0)+"."
 ];
 if(view.causes?.length)out.push("علت‌های غالب ثبت‌شده در موتور: "+view.causes.slice(0,4).map(x=>x.label+" ("+fmtFa(x.n)+" مورد)").join("؛ ")+".");
 if(view.top?.length){
  out.push("موارد دارای اولویت بررسی:");
  view.top.slice(0,7).forEach((x,i)=>out.push((i+1)+") "+x.area+" / "+x.city+" / "+x.usage+" — "+(x.text||"نیازمند بررسی") ));
 }else out.push("با تنظیمات فعلی موتور، مورد مالی دارای هشدار ثبت نشده است؛ این به معنی نبود قطعی مشکل نیست.");
 if(view.drill?.length && scope.level!=="usage"){
  out.push("واحدهای نیازمند توجه:");
  view.drill.filter(x=>x.matched>0).slice(0,5).forEach((x,i)=>out.push((i+1)+") "+x.name+" — "+fmtFa(x.matched)+" مورد هشدار؛ "+(x.cause||"علت غالب مشخص نشده")));
 }
 out.push("مبنای تشخیص، مقایسه آماری با گروه‌های مشابه و آستانه‌های تنظیم‌شده پروژه است؛ این نتایج علت قطعی، تخلف یا قصور را اثبات نمی‌کند.");
 return out.join("\n");
}

/* رتبه‌بندی تک‌شاخصی و قطعی؛ رتبه مرکب بدون وزن مصوب ساخته نمی‌شود. */
function answerRanking(q,rec,intent){
 const rows=scopeRows(rec.processedData.rows||[],{armed:ARMED_DEFAULT,settlement:"all"});
 const id=(intent?.metric&&BASE_LABELS[intent.metric])?intent.metric:detectBaseMetric(q);
 if(!id)return "برای رتبه‌بندی، شاخص را مشخص کنید؛ مانند درصد وصول، دوره وصول، سرانه بدهی یا سرانه مصرف.";
 window.__REPORT_MONTHS=rec.processedData.period?.months||1;
 window.__REPORT_DAYS=rec.processedData.period?.days||1;
 const normQ=normalize(q);
 const hasArea=rows.some(r=>normQ.includes(normalize(r.area))||normQ.includes(normalize(r.area).replace(/^امور\s*/,"")));
 const hasCity=rows.some(r=>normQ.includes(normalize(r.city)));
 let scopeRows0=rows,scopeLabel="استان فارس";
 if(hasArea||hasCity){
  const s=detectBaseScope(rows,normQ);
  if(s.clarification)return s.clarification;
  scopeRows0=s.rows;scopeLabel=s.label;
 }
 const byUsage=normQ.includes("کاربری");
 const byCity=!byUsage&&(normQ.includes("شهرها")||normQ.includes("شهرهای")||hasArea);
 const groups=new Map();
 for(const r of scopeRows0){
  const key=byUsage?r.usage:byCity?(r.area+" / "+r.city):r.area;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(r);
 }
 const ranked=[...groups.entries()].map(([name,rs])=>({name,value:calc(rs,id),n:rs.length,customers:rs.reduce((s,r)=>s+(Number(r.customers)||0),0)}))
  .filter(x=>Number.isFinite(x.value)&&x.n>0);
 if(!ranked.length)return "برای این رتبه‌بندی داده معتبر کافی وجود ندارد.";
 const reverse=!!META[id]?.reverse;
 const high=[...ranked].sort((a,b)=>b.value-a.value).slice(0,5);
 const low=[...ranked].sort((a,b)=>a.value-b.value).slice(0,5);
 const fmt=x=>fmtBase(x.value,id);
 const target=byUsage?"کاربری‌ها":byCity?"شهرها":"امور";
 const out=["رتبه‌بندی "+target+" بر اساس "+BASE_LABELS[id]+" — محدوده: "+scopeLabel+".",
  "بیشترین مقدار: "+high.map((x,i)=>(i+1)+") "+x.name+" — "+fmt(x)).join("؛ ")+".",
  "کمترین مقدار: "+low.map((x,i)=>(i+1)+") "+x.name+" — "+fmt(x)).join("؛ ")+"."
 ];
 out.push(reverse?"در این شاخص مقدار کمتر وضعیت مطلوب‌تری دارد؛ بنابراین فهرست کمترین‌ها از نظر جهت شاخص مناسب‌تر است.":"این رتبه‌بندی صرفاً بر اساس مقدار شاخص است؛ بیشتر بودن شاخص لزوماً به معنی عملکرد بهتر نیست.");
 out.push("رتبه‌بندی چندشاخصی یا امتیاز کلی بدون تعیین و تصویب وزن شاخص‌ها انجام نشده است.");
 return out.join("\n");
}

/* گزارش مدیریتی فشرده استان؛ شاخص‌ها از گزارش ۱۵۲۰ و هشدارهای مالی از موتور مستقل پروژه می‌آیند. */
function answerProvinceOverview(rec){
 const rows=scopeRows(rec.processedData.rows||[],{armed:ARMED_DEFAULT,settlement:"all"});
 if(!rows.length)return "داده‌ای برای تحلیل استان در دسترس نیست.";
 window.__REPORT_MONTHS=rec.processedData.period?.months||1;
 window.__REPORT_DAYS=rec.processedData.period?.days||1;
 const metrics=["customers","consumption","income","collection","debtEnd","idxCollection","idxCycle","perConsumption","perIncome","perCollection","perDebt"];
 const out=["گزارش مدیریتی استان فارس:"];
 for(const id of metrics)out.push((BASE_LABELS[id]||META[id]?.label||id)+": "+fmtBase(calc(rows,id),id));
 const fin=analyzeFinance(rows,{days:Number(rec.processedData.period?.days)||1,tag:rec.version||""});
 if(fin.errors?.length)out.push("تحلیل مالی تکمیلی به‌دلیل خطای موتور کامل نشد.");
 else{
  const v=buildFinView(fin,{});
  out.push("تحلیل مالی: "+fmtFa(v.counts?.any||0)+" مورد دارای هشدار از "+fmtFa(v.scopeCount||0)+" ترکیب امور/شهر/کاربری؛ "+fmtFa(v.counts?.good||0)+" مورد با عملکرد مطلوب.");
  if(v.causes?.length)out.push("علت‌های پرتکرار: "+v.causes.slice(0,5).map(x=>x.label+" ("+fmtFa(x.n)+")").join("، "));
  if(v.top?.length){out.push("اولویت‌های بررسی:");v.top.slice(0,7).forEach((x,i)=>out.push((i+1)+") "+x.area+" / "+x.city+" / "+x.usage+" — "+(x.text||"نیازمند بررسی")));}
 }
 out.push("این گزارش تشخیصی است؛ برای تصمیم اجرایی باید کیفیت داده، گروه مقایسه و آستانه‌های تنظیم‌شده نیز بررسی شود.");
 return out.join("\n");
}

/* تحلیل چندشاخصی برای هر محدوده؛ محاسبات از موتورهای قطعی موجود انجام می‌شود و امتیاز مرکب ساخته نمی‌شود. */
function answerMultiMetric(q,rec){
 const rows=scopeRows(rec.processedData.rows||[],{armed:ARMED_DEFAULT,settlement:"all"});
 const scope=detectBaseScope(rows,q);
 if(scope.clarification)return scope.clarification;
 if(!scope.rows.length)return "برای محدوده موردنظر داده‌ای در گزارش ۱۵۲۰ پیدا نشد.";
 window.__REPORT_MONTHS=rec.processedData.period?.months||1;
 window.__REPORT_DAYS=rec.processedData.period?.days||1;
 const ids=["customers","consumption","income","collection","idxCollection","idxCycle","debtEnd","perConsumption","perIncome","perCollection","perDebt"];
 const out=["ارزیابی چندشاخصی "+scope.label+":","شاخص‌های محاسبه‌شده:"];
 for(const id of ids)out.push("• "+BASE_LABELS[id]+": "+fmtBase(calc(scope.rows,id),id));
 const fin=analyzeFinance(rows,{days:Number(rec.processedData.period?.days)||1,tag:rec.version||""});
 if(fin.errors?.length)out.push("تحلیل هشدارهای مالی تکمیل نشد؛ موتور مالی خطا گزارش کرد.");
 else{
  const area=["area","city","usage"].includes(scope.level)?(scope.rows[0]?.area||""):"";
  const city=scope.level==="city"?(scope.rows[0]?.city||""):"";
  const usage=scope.level==="usage"?(scope.rows[0]?.usage||""):"";
  const view=buildFinView(fin,{area,city,usage}),c=view.counts||{},sev=c.sev||{};
  out.push("هشدارهای مالی: "+fmtFa(c.any||0)+" مورد از "+fmtFa(view.scopeCount||0)+" مورد؛ مهم "+fmtFa(sev[3]||0)+"؛ هشدار "+fmtFa(sev[2]||0)+"؛ قابل‌توجه "+fmtFa(sev[1]||0)+".");
  if(view.causes?.length)out.push("علت‌های پرتکرار ثبت‌شده: "+view.causes.slice(0,3).map(x=>x.label+" ("+fmtFa(x.n)+")").join("، ")+".");
  if(view.top?.length)out.push("اولویت بررسی: "+view.top.slice(0,5).map(x=>x.city+" / "+x.usage+" — "+(x.text||"نیازمند بررسی")).join("؛ ")+".");
 }
 // موتور ناهنجاری با کل جامعه مرجع اجرا می‌شود؛ سپس فقط رکوردهای محدوده انتخابی نمایش داده می‌شوند.
 const keys=new Set(scope.rows.map(r=>[r.area,r.city,r.usage].join("\u0000")));
 const anomaly=analyzeAnomalies(rows);
 const selected=(anomaly.records||[]).filter(r=>keys.has([r.area,r.city,r.usage].join("\u0000")));
 const anomalyCount=selected.filter(r=>r.affairsAnalysis?.alertTypes?.length||r.status==="invalid"||r.status==="partial").length;
 out.push("رکوردهای دارای هشدار آماری مصرف/کیفیت داده: "+fmtFa(anomalyCount)+".");
 out.push("این گزارش امتیاز کلی یا رتبه مرکب تولید نمی‌کند؛ برای چنین امتیازی باید وزن شاخص‌ها رسماً تعیین شود. هشدارها نیز اثبات علت یا تخلف نیستند.");
 return out.join("\n");
}

function detectTariffScenario(q,model){
 const m=q.match(/(\d+(?:\.\d+)?)\s*(?:درصد|٪|%)/);
 if(!m||!contains(q,["تعرفه","افزایش نرخ","افزایش تعرفه"]))return null;
 const pct=Number(m[1]);if(!Number.isFinite(pct)||pct < -50||pct>300)return {error:"درصد سناریوی تعرفه باید بین ۵۰- تا ۳۰۰ باشد."};
 let month=0;for(let i=0;i<MONTHS.length;i++)if(q.includes(normalize(MONTHS[i])))month=i+1;
 const last=String(model.months.at(-1)||"");
 if(!month){const next=addMonths(last,1);return {pct,year:+next.slice(0,4),month:+next.slice(4),assumption:"ماه شروع مشخص نشده؛ از ماه بعد از آخرین داده اعمال شد."};}
 const y=q.match(/(?:^|\D)(14\d{2})(?:\D|$)/),year=y?+y[1]:(+last.slice(0,4))+(month<=+last.slice(4)?1:0);
 return {pct,year,month,assumption:y?"سال در سؤال مشخص شده است.":"سال مشخص نشده؛ نزدیک‌ترین ماه آینده در نظر گرفته شد."};
}

function detectTrendScope(model,q){
 const find=items=>items.slice().sort((a,b)=>normalize(b.t).length-normalize(a.t).length).find(x=>q.includes(normalize(x.t)));
 const asksPar=q.includes("امور"),asksCityWord=q.includes("شهر")||q.includes("بخش"),asksBt=q.includes("کاربری");
 const asksRural=contains(q,["روستا","روستاها","روستایی","روستاییان"]);
 const asksUrban=contains(q,["شهرها","شهرهای","شهری"])&&!q.includes("بخش");
 const par=find(model.pars),cityMatches=model.cities.filter(x=>x.t&&q.includes(normalize(x.t))).sort((a,b)=>normalize(b.t).length-normalize(a.t).length),city=cityMatches[0]||null;
 // نام کاربری‌ها از فهرست واقعی فایل ۱۵۰ گرفته می‌شود؛ «نیروی مسلح» همهٔ ردیف‌های علامت‌خورده را پوشش می‌دهد.
 const armedMention=contains(q,["نیروی مسلح","نیروهای مسلح","مسلح"]);
 const usageMatches=model.bts.filter(x=>q.includes(normalize(x.t))||
   (/فضای\s*سبز/.test(normalize(x.t))&&q.includes("فضای سبز"))||
   (/نیرو(?:ی|های)\s*مسلح/.test(normalize(x.t))&&armedMention));
 const usageExclude=usageMatches.filter(x=>q.includes("بدون "+normalize(x.t))||
   (normalize(x.t).includes("فضای سبز")&&q.includes("بدون فضای سبز")));
 const usageInclude=usageMatches.filter(x=>!usageExclude.includes(x));
 const asksUsage=asksBt||usageMatches.length>0;
 const armedOnly=armedMention&&!q.includes("بدون");
 let pars=[],cities=[],bts=[],labels=[],settlement="all";
 if(asksPar){if(!par)return {error:"نام امور در سؤال مشخص است اما در فایل ۱۵۰ پیدا نشد."};pars=[par.id];labels.push(par.t);}
 if(cityMatches.length>1&&cityMatches[0].t===cityMatches[1].t&&!asksPar)return {error:"نام «"+city.t+"» در چند امور تکرار شده است. نام امور مربوط را هم مشخص کنید."};
 if(city){cities=[city.id];labels.push(city.t);if(!asksPar)pars=[city.par];}
 else if(asksCityWord&&!asksUrban&&!asksRural)return {error:"نام شهر یا بخش مشخص نشد. نام آن را دقیق‌تر بنویسید."};
 if(asksRural){settlement="rural";if(!labels.includes("روستاها"))labels.push("روستاها");}
 else if(asksUrban){settlement="urban";if(!labels.includes("شهرها"))labels.push("شهرها");}
 if(asksUsage&&!usageMatches.length)return {error:"نام کاربری در سؤال مشخص است اما در فهرست واقعی کاربری‌های فایل ۱۵۰ پیدا نشد."};
 if(armedOnly)labels.push("نیروهای مسلح");
 else if(usageInclude.length){bts=usageInclude.map(x=>x.id);labels.push(...usageInclude.map(x=>x.t));}
 if(usageExclude.length)labels.push("بدون "+usageExclude.map(x=>x.t).join("، "));
 if(city?.rural&&cities.length)settlement="rural";
 if(!labels.length)return {pars,cities,bts,settlement,armedOnly,excludeBts:usageExclude.map(x=>x.id),label:"کل استان",level:"province"};
 return {pars,cities,bts,settlement,armedOnly,excludeBts:usageExclude.map(x=>x.id),label:labels.join(" / "),level:asksUsage?"bt":cities.length?"city":settlement!=="all"?"settlement":"par"};
}
function detectTime(model,q){
 // سال‌های سه‌رقمی مانند ۴۰۲ تا ۴۰۵ به سال شمسی کامل تبدیل می‌شوند.
 const yearToken=s=>{const n=Number(s);return n>=400&&n<=499?String(1000+n):String(n);};
 const years=[...new Set([...q.matchAll(/(?:^|\D)(14\d{2}|[۳-۴]\d{2}|[34]\d{2})(?=\D|$)/g)].map(m=>yearToken(m[1])))];
 let year=years[0]||"",endYear=years.length>1?years[1]:"",month=0;
 const code=q.match(/(?:^|\D)(14\d{2})(0[1-9]|1[0-2])(?:\D|$)/);if(code){year=code[1];endYear="";month=Number(code[2]);}
 // اگر کاربر ابتدا سال جدیدتر را گفته باشد، بازه به ترتیب صعودی تنظیم می‌شود.
 if(year&&endYear&&Number(endYear)<Number(year)){const swap=year;year=endYear;endYear=swap;}
 for(let i=0;i<MONTHS.length;i++)if(q.includes(normalize(MONTHS[i])))month=i+1;
 if(month&&!year){const last=String(model.months.at(-1)||"");year=last.slice(0,4);}
 return {year,endYear,month,yearRange:!!endYear};
}
function fmtTrend(id,v){
 if(v==null||!Number.isFinite(v))return "—";
 const unit=TREND_METRICS[id]?.k;
 const n=fmtFa(v,unit==="pct"?1:Math.abs(v)>=1e9?2:Math.abs(v)>=1e6?1:0);
 return id==="ratio"?n+"٪":id==="consumption"?n+" مترمکعب":n+" ریال";
}
function answerTrend(q,rec,intent){
 const model=prepare(rec.processedData),M=model.months.length;
 const scope=detectTrendScope(model,q);if(scope.error)return scope.error;
 const filtered0=filterRecs(model,{armed:scope.armedOnly?"only":"with",settlement:scope.settlement,pars:new Set(scope.pars),cities:new Set(scope.cities),bts:new Set(scope.bts)});
 const excluded=new Set(scope.excludeBts||[]);
 const filtered=excluded.size?filtered0.filter(r=>!excluded.has(r.bt)):filtered0;
 if(!filtered.length)return "برای این ترکیب فیلتر در فایل ۱۵۰ داده‌ای پیدا نشد.";
 const it=sumItems(filtered,M),metric=(intent?.metric&&TREND_METRICS[intent.metric]?intent.metric:(detectTrendMetric(q)||(detectTariffScenario(q,model)?"income":""))),detectedTime=detectTime(model,q),tariffMention=!!detectTariffScenario(q,model),forecastQuestion=contains(q,["پیش‌بینی","پیش بینی","تا پایان سال","پایان سال"])||intent?.task==="forecast"||tariffMention,latestYear=String(model.months.at(-1)||"").slice(0,4),time=(forecastQuestion&&(tariffMention||contains(q,["تا پایان سال","پایان سال","آخر سال"])))?{year:latestYear,month:0}:{year:intent?.year?String(intent.year):detectedTime.year,month:intent?.month||detectedTime.month};
 if(!metric)return "این شاخص در موتور روند فایل ۱۵۰ پشتیبانی نمی‌شود؛ برای روند، مصرف، درآمد، وصول، درصد وصول یا اجزای درآمد را بپرسید.";
 const indices=[];for(let i=0;i<M;i++){const c=String(model.months[i]),y=c.slice(0,4);if((!time.year||y>=time.year)&&(!time.endYear||y<=time.endYear)&&(!time.month||Number(c.slice(4))===time.month))indices.push(i);}
 if(!indices.length)return "برای سال/ماه درخواستی داده‌ای در فایل ۱۵۰ وجود ندارد.";
 const title=TREND_METRICS[metric]?.t||metric,first=indices[0],last=indices.at(-1);
 let value;
 if(metric==="ratio"){
   let inc=0,col=0;for(const i of indices){inc+=it.income[i]||0;col+=it.collection[i]||0;}value=inc>0?col/inc*100:0;
 }else value=indices.reduce((s,i)=>s+(it[metric]?.[i]||0),0);
 let out="در "+scope.label+"، "+title;
 if(time.year)out+=time.endYear?" در بازهٔ سال‌های "+time.year+" تا "+time.endYear:" در سال "+time.year;
 if(time.month)out+="، ماه "+MONTHS[time.month-1];
 out+=" برابر **"+fmtTrend(metric,value)+"** است.";
 // بازهٔ چندساله: جمع کل همراه با تفکیک سالانه؛ سال فاقد داده صریحاً گزارش می‌شود.
 if(time.endYear&&!time.month){
   const years=[];for(let y=Number(time.year);y<=Number(time.endYear);y++)years.push(String(y));
   const breakdown=years.map(y=>{const ix=indices.filter(i=>String(model.months[i]).slice(0,4)===y);if(!ix.length)return y+": داده موجود نیست";const inc=ix.reduce((z,i)=>z+(it.income[i]||0),0),col=ix.reduce((z,i)=>z+(it.collection[i]||0),0);const v=metric==="ratio"?(inc>0?col/inc*100:0):ix.reduce((z,i)=>z+(it[metric]?.[i]||0),0);return y+": "+fmtTrend(metric,v);});
   out+="\\n\\nتفکیک سالانه:\\n"+breakdown.join("\\n");
 }
 if(!time.month&&indices.length>1){
   if(q.includes("ماهانه")||q.includes("روند ماه")||q.includes("جزئیات ماه")){
     const monthly=indices.slice(-12).map(i=>{const v=metric==="ratio"?(it.income[i]>0?it.collection[i]/it.income[i]*100:0):(it[metric]?.[i]||0);return String(model.months[i]).slice(0,4)+"/"+String(model.months[i]).slice(4)+": "+fmtTrend(metric,v);});
     out+="\n\nمقادیر ماهانه (حداکثر ۱۲ ماه آخر):\n"+monthly.join("\n");
   }
 }
 if((intent?.task==="compare"||intent?.comparison_year)&&!time.endYear){
   const compareYear=String(intent?.comparison_year||"");
   if(!compareYear) out+="\n\nبرای مقایسه، سال مبنا در سؤال مشخص نشده است.";
   else{
     // مقایسه سال‌ها بر مبنای ماه‌های متناظر انجام می‌شود؛ سال جاری ناقص با ۱۲ ماه سال قبل مقایسه نمی‌شود.
     const comparableMonths=new Set(indices.map(i=>Number(String(model.months[i]).slice(4))));
     const compareIndices=[];
     for(let i=0;i<M;i++){const c=String(model.months[i]);if(c.slice(0,4)===compareYear&&comparableMonths.has(Number(c.slice(4))))compareIndices.push(i);}
     if(!compareIndices.length) out+="\n\nبرای سال مقایسه "+compareYear+" داده‌ای در فایل ۱۵۰ وجود ندارد.";
     else{
       const compareIncome=compareIndices.reduce((z,i)=>z+(it.income[i]||0),0);
       const compareValue=metric==="ratio"?(compareIncome>0?compareIndices.reduce((z,i)=>z+(it.collection[i]||0),0)/compareIncome*100:0):compareIndices.reduce((z,i)=>z+(it[metric]?.[i]||0),0);
       const change=value-compareValue;
       const changePct=compareValue!==0?(change/Math.abs(compareValue))*100:null;
       out+="\n\nمقایسه با سال "+compareYear+" در ماه‌های متناظر: **"+fmtTrend(metric,compareValue)+"**.";
       if(metric==="ratio") out+="\n\nتغییر نسبت به سال مقایسه: **"+(change>=0?"+":"")+fmtFa(change,1)+" واحد درصد**.";
       else if(changePct!==null) out+="\n\nتغییر نسبت به سال مقایسه: **"+(changePct>=0?"+":"")+fmtFa(changePct,1)+"٪**.";
       else out+="\n\nدرصد تغییر محاسبه نشد؛ مقدار سال مقایسه صفر است.";
     }
   }
 }
 const wantsForecast=contains(q,["پیش‌بینی","پیش بینی"])||intent?.task==="forecast"||contains(q,["تا پایان سال","پایان سال","آخر سال"])||!!detectTariffScenario(q,model);
 if(wantsForecast){
  const tariff=detectTariffScenario(q,model),scenarioOverride=tariff?{tp:tariff.pct/100,xp:0,tf:String(tariff.year)+String(tariff.month).padStart(2,"0"),xf:"999999"}:undefined;
  const yearEndAsk=contains(q,["تا پایان سال","پایان سال","آخر سال"]),hm=q.match(/(\d+)\s*ماه/),h=Math.max(1,Math.min(12,hm?+hm[1]:3));
  if(tariff?.error)out+="\n\n"+tariff.error;
  else if(metric==="ratio")out+="\n\nدرصد وصول باید از جمع پیش‌بینی وصول تقسیم بر جمع پیش‌بینی درآمد محاسبه شود؛ پیش‌بینی مستقیم آن در این پاسخ ارائه نمی‌شود.";
  else if(yearEndAsk){
   const ye=yearEnd(it,metric,model,{method:"auto",scenarioOverride});
   if(!ye)out+="\n\nبرای سال جاری ماه پیش‌بینی باقی نمانده است.";
   else{out+="\n\nپیش‌بینی پایان سال "+ye.year+" برای "+(TREND_METRICS[metric]?.t||metric)+": **"+fmtTrend(metric,ye.total)+"**؛ واقعی تا "+MONTHS[+String(model.months[ye.r.origin]).slice(4)-1]+" برابر "+fmtTrend(metric,ye.ytd)+" و پیش‌بینی "+fmtFa(ye.left)+" ماه باقی‌مانده. بازه مدل: "+fmtTrend(metric,ye.lo)+" تا "+fmtTrend(metric,ye.hi)+".";if(ye.r.rel?.msg)out+="\nاتکاپذیری مدل: "+ye.r.rel.msg;}
  }else{
   const fc=forecastMetric(it,metric,model,h,{method:"auto",a:0,b:last,scenarioOverride});
   if(fc?.fc?.length)out+="\n\nپیش‌بینی "+fmtFa(fc.fc.length)+" ماه آینده: "+fc.fc.map((v,i)=>"ماه "+(i+1)+": "+fmtTrend(metric,v)).join("؛ ")+".";
   if(fc?.note)out+="\n"+fc.note;
  }
  if(tariff){
   out+="\n\nسناریوی تعرفه: افزایش "+fmtFa(tariff.pct,1)+"٪ از "+MONTHS[tariff.month-1]+" "+tariff.year+" اعمال شد. "+tariff.assumption;
   if(metric==="consumption")out+="\nاین سناریو پیش‌بینی مصرف فیزیکی را تغییر نمی‌دهد؛ در موتور فعلی کشش قیمتی/رفتاری برای برآورد تغییر مصرف تعریف نشده است. عدد مصرف، پیش‌بینی پایه است.";
   for(const mid of ["income","collection"]){if(metric===mid)continue;if(yearEndAsk){const sy=yearEnd(it,mid,model,{method:"auto",scenarioOverride});if(sy)out+="\nپیش‌بینی سناریویی پایان سال "+sy.year+" برای "+TREND_METRICS[mid].t+": **"+fmtTrend(mid,sy.total)+"** (با فرض ثابت ماندن ترکیب اجزای درآمد و نسبت وصول).";}else{const alt=forecastMetric(it,mid,model,h,{method:"auto",a:0,b:last,scenarioOverride});if(alt?.fc?.length)out+="\nپیش‌بینی سناریویی "+TREND_METRICS[mid].t+" در همین افق: "+alt.fc.map((v,i)=>"ماه "+(i+1)+": "+fmtTrend(mid,v)).join("؛ ")+". (با فرض ثابت ماندن ترکیب اجزای درآمد و نسبت وصول).";}}
  }
 }
 return out;
}
function intentDescription(q,rec,intent,useTrend,metric){
 const metricName=BASE_LABELS[metric]||TREND_METRICS[metric]?.t||BASE_LABELS[intent?.metric]||TREND_METRICS[intent?.metric]?.t||"شاخص در حال تشخیص";
 const parts=["شاخص: "+metricName];
 if(useTrend){
  const model=prepare(rec.processedData),scope=detectTrendScope(model,q),time=detectTime(model,q);
  parts.push("محدوده: "+(scope.error||scope.label||"کل استان"));
  if(time.year)parts.push("سال: "+(time.endYear?time.year+" تا "+time.endYear:time.year));
  if(time.month)parts.push("ماه: "+MONTHS[time.month-1]);
  if(scope.armedOnly)parts.push("فیلتر: نیروهای مسلح");
 }else{
  const scope=detectBaseScope(rec.processedData.rows||[],q);
  parts.push("محدوده: "+(scope.clarification||scope.label||"نیازمند تعیین محدوده"));
 }
 if(intent?.usage)parts.push("کاربری: "+intent.usage);
 if(intent?.settlement==="rural")parts.push("نوع سکونت: روستا");
 if(intent?.settlement==="urban")parts.push("نوع سکونت: شهر");
 if(intent?.task==="forecast")parts.push("درخواست: پیش‌بینی");
 if(intent?.comparison_year)parts.push("سال مقایسه: "+intent.comparison_year);
 return "برداشت دستیار — "+parts.join(" | ");
}
function addIntentPreview(message,summary,question,input,status){
 const preview=document.createElement("div");preview.className="abfa-agent-intent";preview.textContent=summary;
 const edit=document.createElement("button");edit.type="button";edit.textContent="اصلاح سؤال";
 edit.addEventListener("click",()=>{input.value=question;input.focus();status.textContent="سؤال را اصلاح کنید و دوباره ارسال کنید؛ محاسبه قبلی تغییر نمی‌کند.";});
 preview.appendChild(edit);message.insertBefore(preview,message.firstChild);
}
function readAgentFeedback(){
 try{const x=JSON.parse(localStorage.getItem("abfaAgentFeedbackV1")||"[]");return Array.isArray(x)?x:[];}catch{return [];}
}
function saveAgentFeedback(item){
 try{const rows=readAgentFeedback();rows.push(item);localStorage.setItem("abfaAgentFeedbackV1",JSON.stringify(rows.slice(-200)));return true;}catch{return false;}
}
function exportAgentFeedback(){
 const rows=readAgentFeedback();if(!rows.length)return false;
 const blob=new Blob([JSON.stringify(rows,null,2)],{type:"application/json;charset=utf-8"});
 const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="abfa-agent-feedback.json";a.click();URL.revokeObjectURL(url);return true;
}
function renderAnswer(el,text){
 const safe=String(text).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\*\*(.*?)\*\*/g,"<strong>$1</strong>").replace(/\n/g,"<br>");
 el.innerHTML=safe;
}
function speak(text){if(!("speechSynthesis"in window))return;window.speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(String(text).replace(/\*\*/g,""));u.lang="fa-IR";u.rate=.94;window.speechSynthesis.speak(u);}
function stopListening(button){listening=false;button?.classList.remove("is-listening");if(recognition){try{recognition.stop();}catch{}}}
function initVoice(input,button,status){
 const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
 if(!SR){status.textContent="تشخیص گفتار در این مرورگر پشتیبانی نمی‌شود؛ سؤال را تایپ کنید.";button.disabled=true;return;}
 button.addEventListener("click",()=>{if(listening){stopListening(button);status.textContent="ضبط متوقف شد.";return;}
 recognition=new SR();recognition.lang="fa-IR";recognition.continuous=false;recognition.interimResults=true;listening=true;button.classList.add("is-listening");status.textContent="در حال شنیدن…";
 recognition.onresult=e=>{let t="";for(let i=0;i<e.results.length;i++)t+=e.results[i][0].transcript;input.value=t;};
 recognition.onerror=e=>{status.textContent=e.error==="not-allowed"?"دسترسی میکروفون داده نشد.":"تشخیص صدا انجام نشد؛ سؤال را تایپ کنید.";stopListening(button);};
 recognition.onend=()=>{listening=false;button.classList.remove("is-listening");if(input.value.trim())status.textContent="متن تشخیص داده‌شده را بررسی و ارسال کنید.";else if(status.textContent==="در حال شنیدن…")status.textContent="صدایی تشخیص داده نشد.";};
 try{recognition.start();}catch{stopListening(button);status.textContent="شروع میکروفون ممکن نشد.";}
 });
}
export function initSmartAgent(){
 if(initialized||!canUseAgent())return;initialized=true;
 const root=document.createElement("div");root.id="abfaAgentRoot";
 root.innerHTML=`
 <button type="button" class="abfa-agent-fab" id="abfaAgentOpen" aria-label="باز کردن دستیار هوشمند" title="دستیار هوشمند"><span aria-hidden="true">✦</span><span class="abfa-agent-fab-label">دستیار</span></button>
 <section class="abfa-agent-panel" id="abfaAgentPanel" role="dialog" aria-modal="false" aria-labelledby="abfaAgentTitle" hidden>
 <header class="abfa-agent-head"><div class="abfa-agent-brand"><span class="abfa-agent-avatar">✦</span><div><strong id="abfaAgentTitle">دستیار آبفا</strong><small>آنلاین · آماده پاسخ‌گویی</small></div></div><div class="abfa-agent-head-actions"><button type="button" id="abfaAgentMenuBtn" aria-label="منوی گفتگو" title="منو">⋮</button><button type="button" id="abfaAgentClose" aria-label="بستن">×</button></div><div class="abfa-agent-menu" id="abfaAgentMenu" hidden><button type="button" id="abfaAgentNew">گفت‌وگوی جدید</button><button type="button" id="abfaAgentClear">پاک‌کردن گفتگو</button><button type="button" id="abfaAgentExportFeedback">دریافت بازخوردها</button></div></header>
 <div class="abfa-agent-messages" id="abfaAgentMessages" aria-live="polite"><div class="abfa-agent-message assistant">سلام. از آمار شاخص‌ها و سرانه‌ها در امور و شهرها بپرسید؛ پیش‌بینی‌ها و علت‌های احتمالی را هم بررسی کنید.</div></div>
 <div class="abfa-agent-reply-preview" id="abfaAgentReplyPreview" hidden><div><small>پاسخ به پیام</small><span id="abfaAgentReplyText"></span></div><button type="button" id="abfaAgentReplyCancel" aria-label="لغو پاسخ">×</button></div>
 <form class="abfa-agent-form" id="abfaAgentForm"><textarea id="abfaAgentInput" rows="2" maxlength="500" placeholder="پیام بنویسید…" aria-label="متن سؤال"></textarea>
 <div class="abfa-agent-controls"><button type="button" id="abfaAgentMic" title="پرسش صوتی" aria-label="پرسش صوتی">🎙</button><button type="submit" id="abfaAgentSend">ارسال</button></div></form>
 <div class="abfa-agent-status" id="abfaAgentStatus">برای پرسش صوتی، اجازه میکروفون را بدهید.</div></section>`;
 document.body.appendChild(root);
 const panel=$("#abfaAgentPanel",root),input=$("#abfaAgentInput",root),messages=$("#abfaAgentMessages",root),status=$("#abfaAgentStatus",root),open=$("#abfaAgentOpen",root),close=$("#abfaAgentClose",root),menu=$("#abfaAgentMenu",root),replyPreview=$("#abfaAgentReplyPreview",root),replyText=$("#abfaAgentReplyText",root);
 let replyContext=null;
 const add=(kind,t)=>{const el=document.createElement("div");el.className="abfa-agent-message "+kind;const body=document.createElement("div");body.className="abfa-agent-message-body";body.textContent=t;el.appendChild(body);messages.appendChild(el);messages.scrollTop=messages.scrollHeight;return el;};
 const setReply=ctx=>{replyContext=ctx;replyPreview.hidden=!ctx;if(ctx){replyText.textContent=ctx.question;input.focus();}};
 const clearChat=()=>{messages.innerHTML="";add("assistant","از آمار شاخص‌ها و سرانه‌ها در امور و شهرها بپرسید؛ پیش‌بینی‌ها و علت‌های احتمالی را هم بررسی کنید.");setReply(null);status.textContent="";};
 /* پایش خودکار پس از دریافت نسخه جدید: فقط روی داده محلی پردازش‌شده، بدون ارسال ردیف‌ها به Groq. */
 let autoAlertVersion="";
 const runAutoAlert=async version=>{
  if(!version||version===autoAlertVersion)return;
  autoAlertVersion=version;
  const work=async()=>{
   try{
    const rec=await loadRecord("main"),rows=scopeRows(rec.processedData.rows||[],{armed:ARMED_DEFAULT,settlement:"all"});
    const fin=analyzeFinance(rows,{days:Number(rec.processedData.period?.days)||1,tag:rec.version||""});
    if(fin.errors?.length)return;
    const view=buildFinView(fin,{});
    const anomaly=analyzeAnomalies(rows);
    const anomalyCount=(anomaly.records||[]).filter(r=>r.affairsAnalysis?.alertTypes?.length||r.status==="invalid"||r.status==="partial").length;
    const c=view.counts||{},sev=c.sev||{};
    const lines=[
     "پایش خودکار داده جدید انجام شد:",
     "هشدار مالی: "+fmtFa(c.any||0)+" مورد؛ مهم: "+fmtFa(sev[3]||0)+"؛ هشدار: "+fmtFa(sev[2]||0)+"؛ قابل‌توجه: "+fmtFa(sev[1]||0)+".",
     "موارد نیازمند بررسی مصرف/کیفیت داده: "+fmtFa(anomalyCount)+"."
    ];
    (view.top||[]).slice(0,3).forEach((x,i)=>lines.push((i+1)+") "+x.area+" / "+x.city+" / "+x.usage+" — "+(x.text||"نیازمند بررسی")));
    lines.push("این موارد هشدار آماری و اولویت بررسی‌اند؛ علت قطعی یا تخلف را اثبات نمی‌کنند.");
    const msg=lines.join("\n");
    add("assistant",msg);
    open.classList.add("has-alert");
    open.title="پایش داده جدید انجام شد؛ برای دیدن خلاصه هشدارها باز کنید.";
    status.textContent="پایش خودکار داده جدید آماده است.";
   }catch(e){console.warn("Agent auto alert:",e);}
  };
  if(window.requestIdleCallback)window.requestIdleCallback(work,{timeout:5000});
  else setTimeout(work,1200);
 };
 window.addEventListener("abfa:data-updated",e=>runAutoAlert(e.detail?.version));
 if(window.__ABFA_AGENT_DATA_VERSION)runAutoAlert(window.__ABFA_AGENT_DATA_VERSION);

 $("#abfaAgentMenuBtn",root).addEventListener("click",()=>{menu.hidden=!menu.hidden;});
 $("#abfaAgentNew",root).addEventListener("click",()=>{clearChat();menu.hidden=true;});
 $("#abfaAgentClear",root).addEventListener("click",()=>{clearChat();menu.hidden=true;});
 $("#abfaAgentExportFeedback",root).addEventListener("click",()=>{const ok=exportAgentFeedback();status.textContent=ok?"فایل بازخوردهای ذخیره‌شده آماده شد.":"بازخوردی برای دریافت ثبت نشده است.";menu.hidden=true;});
 $("#abfaAgentReplyCancel",root).addEventListener("click",()=>setReply(null));
 open.addEventListener("click",()=>{panel.hidden=false;open.hidden=true;open.classList.remove("has-alert");open.title="دستیار هوشمند";input.focus();});
 close.addEventListener("click",()=>{panel.hidden=true;open.hidden=false;stopListening($("#abfaAgentMic",root));});
 document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!panel.hidden){panel.hidden=true;open.hidden=false;stopListening($("#abfaAgentMic",root));}});
 initVoice(input,$("#abfaAgentMic",root),status);
 $("#abfaAgentForm",root).addEventListener("submit",async e=>{
  e.preventDefault();const question=input.value.trim();if(!question)return;input.value="";
  const context=replyContext;setReply(null);
  const contextualQuestion=context&&question.length<300?(("پرسش قبلی: "+String(context.question||"").slice(0,90)+"؛ پاسخ قبلی: "+String(context.answer||"").replace(/\s+/g," ").slice(0,90)+"؛ پیگیری: "+question).slice(0,500)):question;
  add("user",question);
  const pending=add("assistant","در حال بررسی…"),send=$("#abfaAgentSend",root);send.disabled=true;
  try{
   const qNorm=canonicalizeQuestion(question);
   const greeting=contains(qNorm,["سلام","درود","وقت بخیر"]);
   const domainTerms=["آبفا","آب","مصرف","درآمد","فروش","وصول","بدهی","مطالبات","مشترک","سرانه","شاخص","امور","شهر","بخش","کاربری","تعرفه","پیش‌بینی","پیش بینی","روند","دوره وصول","درصد وصول","کنتور","فاضلاب","استان","گزارش مدیریتی","تحلیل جامع","تحلیل","چندشاخصی","وضعیت","رتبه‌بندی","رتبه بندی","هشدار","عملکرد","مقایسه","آمار"];
   if(greeting&&!contains(qNorm,domainTerms))throw new Error("سلام. درباره آمار، شاخص‌ها، سرانه‌ها، عملکرد امور و شهرها، تحلیل و پیش‌بینی آبفا سؤال کنید.");
   if(!contains(qNorm,domainTerms))throw new Error("این پرسش خارج از حوزه دستیار آبفا است. من فقط درباره آمار، شاخص‌ها، سرانه‌ها، تحلیل و پیش‌بینی اطلاعات آبفا پاسخ می‌دهم.");
   /* اگر سرویس تشخیص intent در دسترس نبود، پرسش‌های روشن با تشخیص قطعی محلی ادامه می‌یابند؛ پاسخ عددی همچنان فقط از موتورهای داده ساخته می‌شود. */
   let intent={},localMetric=detectCycleMetric(qNorm)||detectBaseMetric(qNorm)||detectTrendMetric(qNorm);
   try{const parsed=await parseAgentQuestion(contextualQuestion);intent=parsed.intent||{};}
   catch(parseError){
    const clearlyLocal=!!localMetric||contains(qNorm,["تحلیل جامع استان","وضعیت استان","گزارش مدیریتی استان","تحلیل استان","تحلیل ترکیبی","تحلیل چندشاخصی","تحلیل چند شاخصی","چندشاخصی","چند شاخص","وضعیت کلی","ارزیابی کلی","هشدارهای مدیریتی","هشدار مالی","تعرفه","افزایش نرخ","افزایش تعرفه"]);
    if(!clearlyLocal)throw parseError;
    intent={dataset:(contains(qNorm,["روند","ماهانه","پیش‌بینی","پیش بینی","تا پایان سال","پایان سال","مقایسه"])||contains(qNorm,["تعرفه","افزایش نرخ","افزایش تعرفه"]))?"trend":"main",
      metric:localMetric||"unknown",task:contains(qNorm,["پیش‌بینی","پیش بینی","تا پایان سال","پایان سال"])?"forecast":"aggregate"};
    status.textContent="تشخیص خودکار محلی فعال شد؛ پاسخ از داده‌های داشبورد محاسبه می‌شود.";
   }
   const descriptiveQuestion=contains(qNorm,["مشکل","مشکلات","تحلیل","علت","چرا","ناهنجاری","غیرعادی","بررسی کن"])&&!contains(qNorm,["روند","پیش‌بینی","پیش بینی"]);
   // تشخیص دوره وصول بر کلیدواژه عمومی «وصول» و حتی برچسب اشتباه مدل اولویت دارد.
   const cycleMetric=detectCycleMetric(qNorm);
   const hasYearMention=/(?:^|\D)(?:14\d{2}|[۳-۴]\d{2}|[34]\d{2})(?=\D|$)/.test(qNorm);
   const asksTrend=intent.dataset==="trend"||hasYearMention||contains(qNorm,["روند","ماهانه","پیش‌بینی","پیش بینی","تا پایان سال","پایان سال","مقایسه"]);
   localMetric=cycleMetric||(asksTrend?(detectTrendMetric(qNorm)||detectBaseMetric(qNorm)):(detectBaseMetric(qNorm)||detectTrendMetric(qNorm)));
   const wantsMultiMetric=contains(qNorm,["تحلیل ترکیبی","تحلیل چندشاخصی","تحلیل چند شاخصی","چندشاخصی","چند شاخص","وضعیت کلی","ارزیابی کلی"]);
   if(descriptiveQuestion&&!localMetric&&!wantsMultiMetric&&!contains(qNorm,["تحلیل جامع استان","وضعیت استان","گزارش مدیریتی استان","تحلیل استان","هشدار مالی","تحلیل مالی","مشکلات مالی"]))throw new Error("برای تحلیل، شاخص موردنظر مشخص نیست. منظورتان مشکلات مصرف، درصد وصول، دوره وصول مطالبات یا بدهی است؟");
   if(intent.metric==="unknown"&&!descriptiveQuestion&&!wantsMultiMetric&&!localMetric&&!contains(qNorm,["هشدارهای مدیریتی","هشدار مالی","تعرفه","افزایش نرخ","افزایش تعرفه"]))throw new Error("شاخص سؤال مشخص نشد. منظور شما کدام شاخص است؟ برای مثال مصرف، درصد وصول، دوره وصول یا سرانه مصرف.");
   if(descriptiveQuestion&&contains(qNorm,["وصول"])&&!contains(qNorm,["درصد وصول","دوره وصول","مبلغ وصول","وصولی"]))throw new Error("برای بررسی مشکلات وصول، منظورتان کدام مورد است: درصد وصول، دوره وصول مطالبات یا مبلغ وصول؟");
   const metricWords={customers:"تعداد مشترک",consumption:"مصرف",income:"درآمد",collection:"وصول",ratio:"درصد وصول",idxCollection:"درصد وصول",idxCycle:"دوره وصول مطالبات",debtRisk:"شاخص ریسک بدهی",debtGrowth:"درصد رشد بدهی",idxPrice:"قیمت هر مترمکعب",perCollection:"سرانه وصول",perIncome:"سرانه درآمد",perConsumption:"سرانه مصرف",perDebt:"سرانه بدهی",debtStart:"بدهی ابتدای دوره",debtEnd:"مانده بدهی",water:"آب بها",sewage:"فاضلاب بها",excess:"مازاد ظرفیت",hot:"فصل گرم",tax:"مالیات",other:"سایر درآمد"};
   const monthNames=["","فروردین","اردیبهشت","خرداد","تیر","مرداد","شهریور","مهر","آبان","آذر","دی","بهمن","اسفند"];
   const canonical=[metricWords[localMetric]||metricWords[intent.metric]||"",question,intent.office?("امور "+String(intent.office).replace(/^امور\\s*/,"")):"",intent.city?("شهر "+intent.city):"",intent.usage?("کاربری "+intent.usage):"",intent.settlement==="rural"?"روستاها":intent.settlement==="urban"?"شهرها":"",intent.year?String(intent.year):"",intent.month?monthNames[Number(intent.month)]:"",intent.comparison_year?("مقایسه با سال "+intent.comparison_year):"",intent.task==="monthly"?"ماهانه":intent.task==="forecast"?"پیش‌بینی":""].filter(Boolean).join(" ");
   const wantsTariffScenario=contains(qNorm,["تعرفه","افزایش نرخ","افزایش تعرفه"])&&/\d+(?:\.\d+)?\s*(?:درصد|٪|%)/.test(qNorm);
   const wantsForecast=contains(qNorm,["پیش‌بینی","پیش بینی","تا پایان سال","پایان سال"])||intent.task==="forecast"||wantsTariffScenario;
   const wantsOverview=contains(qNorm,["تحلیل جامع استان","وضعیت استان","گزارش مدیریتی استان","تحلیل استان"]);
   const wantsRanking=contains(qNorm,["رتبه‌بندی","رتبه بندی","رتبه امور","رتبه شهر","رتبه کاربری","بهترین امور","ضعیف‌ترین امور","ضعیف ترین امور","بالاترین","بیشترین امور","کمترین امور"]);
   const wantsAlerts=contains(qNorm,["هشدارهای مدیریتی","هشدار مالی","مشکلات مالی","مشکلات وصول","تحلیل بدهی","تحلیل مالی","علت مشکلات بدهی"]);
   /* پرسش عددی سرانه فقط محاسبه می‌شود؛ تحلیل مصرف و تحلیل مالی دو موتور مستقل دارند. */
   const wantsAnomaly=(contains(qNorm,["مشکلات مصرف","مشکل مصرف","تحلیل مصرف","ناهنجاری مصرف","صفرمصرف","سرانه بالا","تمرکز مصرف"])||(descriptiveQuestion&&localMetric==="consumption"))&&!wantsForecast;
   const useTrend=!wantsAnomaly&&!wantsOverview&&!wantsMultiMetric&&!wantsRanking&&!wantsAlerts&&!cycleMetric&&(intent.dataset==="trend"||asksTrend||wantsForecast||wantsTariffScenario);
   const explicitYearRange=/(?:14\d{2}|[34]\d{2})\s*(?:تا|الی|–|-)\s*(?:14\d{2}|[34]\d{2})/.test(qNorm);
   if(intent.task==="compare"&&(!intent.comparison_year||!intent.year)&&!explicitYearRange)throw new Error("سال جاری یا سال مقایسه از سؤال استخراج نشد؛ هر دو سال را مشخص کنید.");
   const rec=await loadRecord(useTrend?"trend":"main");
   const resolvedIntent={...intent,metric:localMetric||intent.metric};
   const summary=intentDescription(qNorm,rec,resolvedIntent,useTrend,localMetric);
   addIntentPreview(pending,summary,question,input,status);
   await new Promise(resolve=>requestAnimationFrame(resolve));
   const answer=wantsOverview?answerProvinceOverview(rec):wantsMultiMetric?answerMultiMetric(qNorm,rec):wantsRanking?answerRanking(qNorm,rec,resolvedIntent):wantsAlerts?answerFinanceAnalysis(qNorm,rec):wantsAnomaly?answerAnomaly(qNorm,rec):(descriptiveQuestion&&localMetric&&localMetric!=="consumption"&&!wantsForecast?answerFinanceAnalysis(qNorm,rec):(useTrend?answerTrend(canonicalizeQuestion(canonical),rec,resolvedIntent):answerBase(qNorm,rec,resolvedIntent)));
   renderAnswer(pending.querySelector(".abfa-agent-message-body"),answer);
   const actions=document.createElement("div");actions.className="abfa-agent-message-actions";
   const replyBtn=document.createElement("button");replyBtn.type="button";replyBtn.textContent="پاسخ";replyBtn.addEventListener("click",()=>setReply({question:contextualQuestion,answer,intent,dataset:useTrend?"trend":"main"}));actions.appendChild(replyBtn);
   const speakBtn=document.createElement("button");speakBtn.type="button";speakBtn.textContent="🔊";speakBtn.title="شنیدن پاسخ";speakBtn.addEventListener("click",()=>speak(answer));actions.appendChild(speakBtn);
   /* گزارش‌های تحلیلی را می‌توان از پنجره چاپ مرورگر به PDF ذخیره کرد؛ فایل داده‌ای به سرور ارسال نمی‌شود. */
   if(answer.length>260){const printBtn=document.createElement("button");printBtn.type="button";printBtn.textContent="چاپ / PDF";printBtn.addEventListener("click",()=>{const w=window.open("","_blank");if(!w){status.textContent="مرورگر پنجره چاپ را مسدود کرد؛ اجازه بازشدن پنجره را فعال کنید.";return;}const safe=String(answer).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\*\*(.*?)\*\*/g,"<strong>$1</strong>").replace(/\n/g,"<br>");w.document.write("<!doctype html><html lang='fa' dir='rtl'><meta charset='utf-8'><title>گزارش آبفا</title><style>body{font-family:Tahoma,sans-serif;line-height:2.1;padding:28px;color:#17211e}h2{font-size:18px;border-bottom:1px solid #bbb;padding-bottom:12px}.body{font-size:13px}</style><h2>گزارش تحلیلی آبفا</h2><div class='body'>"+safe+"</div><script>window.onload=()=>window.print()<\/script></html>");w.document.close();});actions.appendChild(printBtn);}
   if(answer.length>260){const csvBtn=document.createElement("button");csvBtn.type="button";csvBtn.textContent="خروجی Excel";csvBtn.addEventListener("click",()=>{const lines=String(answer).split(/\r?\n/);const csv="\uFEFF"+"\"ردیف\",\"متن گزارش\"\r\n"+lines.map((line,i)=>"\""+(i+1)+"\",\""+line.replace(/"/g,'""')+"\"").join("\r\n");const blob=new Blob([csv],{type:"text/csv;charset=utf-8"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="گزارش-تحلیلی-آبفا.csv";a.click();URL.revokeObjectURL(url);});actions.appendChild(csvBtn);}
   pending.appendChild(actions);
   const feedback=document.createElement("div");feedback.className="abfa-agent-feedback";
   [["up","مفید بود"],["down","اشتباه بود"]].forEach(([vote,label])=>{
    const b=document.createElement("button");b.type="button";b.textContent=label;
    b.addEventListener("click",()=>{
     const ok=saveAgentFeedback({at:new Date().toISOString(),vote,question,answer:String(answer).slice(0,3000),dataset:useTrend?"trend":"main",metric:localMetric||intent.metric||"",scope:summary.slice(0,500)});
     feedback.querySelectorAll("button").forEach(x=>x.disabled=true);
     status.textContent=ok?"بازخورد روی همین دستگاه ذخیره شد؛ برای بررسی و بهبود بعدی می‌توانید آن را از منوی گفتگو دریافت کنید.":"ذخیره بازخورد در این مرورگر ممکن نشد.";
    });
    feedback.appendChild(b);
   });
   pending.appendChild(feedback);
   status.textContent="";
  }catch(err){pending.querySelector(".abfa-agent-message-body").textContent=err.message||"پاسخ آماده نشد.";status.textContent="";}
  finally{send.disabled=false;}
 });
}

// رابط چت پیام‌رسانی، پاسخ به پیام قبلی و پاسخ‌های کوتاه.
