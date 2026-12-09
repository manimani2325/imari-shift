import { useState, useMemo, useRef, useEffect, useCallback } from 'react'
import { subscribeAll, saveKey, updateKeys, cleanupStaleKeys } from './firebase.js'

// ── 祝日データ 2024〜2026
const HOLIDAYS = new Set([
  "2024-01-01","2024-01-08","2024-02-11","2024-02-12","2024-02-23","2024-03-20",
  "2024-04-29","2024-05-03","2024-05-04","2024-05-05","2024-05-06","2024-07-15",
  "2024-08-11","2024-08-12","2024-09-16","2024-09-22","2024-09-23","2024-10-14",
  "2024-11-03","2024-11-04","2024-11-23","2025-01-01","2025-01-13","2025-02-11",
  "2025-02-23","2025-02-24","2025-03-20","2025-04-29","2025-05-03","2025-05-04",
  "2025-05-05","2025-05-06","2025-07-21","2025-08-11","2025-09-15","2025-09-21",
  "2025-09-22","2025-09-23","2025-10-13","2025-11-03","2025-11-23","2025-11-24",
  "2026-01-01","2026-01-12","2026-02-11","2026-02-23","2026-03-20","2026-04-29",
  "2026-05-03","2026-05-04","2026-05-05","2026-05-06","2026-07-20","2026-08-11",
  "2026-09-21","2026-09-22","2026-09-23","2026-10-12","2026-11-03","2026-11-23",
]);

// ── 等級定義
// J=新人相当, L=中堅, M=中堅〜ベテラン間, SM=ベテラン相当, GM=管理者
const GRADES = ["J","L","M","SM","GM"];
const GRADE_SORT = {GM:0,SM:1,M:2,L:3,J:4};
// 等級別の目標達成率: SM/GM=70%, L/M=60%, J=50%
const TARGET_RATE = {GM:0.7,SM:0.7,M:0.6,L:0.6,J:0.5};
const sortByGrade = arr=>[...arr].sort((a,b)=>(GRADE_SORT[a.grade]??5)-(GRADE_SORT[b.grade]??5));
const GRADE_COLOR = { J:"#34d399", L:"#60a5fa", M:"#facc15", SM:"#f97316", GM:"#e879f9" };
const serif="'Shippori Mincho','Zen Kaku Gothic New',serif";
const GRADE_LABEL = { J:"J", L:"L", M:"M", SM:"SM", GM:"GM" };
// 新人相当: J  中堅相当: L,M  ベテラン相当: SM,GM
const isJunior  = g => g==="J";
const isSenior  = g => g==="SM"||g==="GM";
const isMid     = g => g==="L"||g==="M";

// ── 夜時間
const NIGHT_TIMES = ["17:00","17:15","17:30","18:00"];
const NIGHT_ORDER = ["17:00","17:15","17:30","18:00"];
const NIGHT_TC = {"17:00":"#f43f5e","17:15":"#f97316","17:30":"#8b5cf6","18:00":"#3b82f6"};
const DOW_JP = ["日","月","火","水","木","金","土"];

// ── ユーティリティ
const toStr = (y,m,d) => `${y}-${String(m+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
const getDow = (y,m,d) => new Date(y,m,d).getDay();
const isHol  = (y,m,d) => HOLIDAYS.has(toStr(y,m,d));
const isSpec = (y,m,d) => { const w=getDow(y,m,d); return w===0||w===5||w===6||isHol(y,m,d); };
// 平日＝月〜金のうち祝日でない日。土日祝は平日以外として扱う
const isWeekday = (y,m,d) => { const w=getDow(y,m,d); return w!==0&&w!==6&&!isHol(y,m,d); };
const daysIn = (y,m)   => new Date(y,m+1,0).getDate();
const isClosed=(y,m,d) => { const w=getDow(y,m,d); return w===2||w===3; };
// 2026年7月16日のみ👘マークを選択可能にする特別日
const isKimonoDay = (y,m,d) => y===2026&&m===6&&d===16;
const slotDisplayTime=k=>k.replace(/_\d+$/,'');
const nightCompat=(cand,slot)=>{const s=slotDisplayTime(slot);const si=NIGHT_ORDER.indexOf(s);return si>=0?NIGHT_ORDER.indexOf(cand)<=si:cand<=s;};
// 追加枠（自由入力の時間枠）の振り分け先: 6:00-11:59→朝, 12:00-16:59→仕込み, 17:00以降→夜
const extraSlotCategory=t=>{
  const disp=slotDisplayTime(t);
  const [hh,mm]=disp.split(':').map(Number);
  const mins=hh*60+(mm||0);
  if(mins>=6*60&&mins<12*60) return 'morning';
  if(mins>=12*60&&mins<17*60) return 'prep';
  return 'night';
};
const byTimeStr=(a,b)=>{const da=slotDisplayTime(a),db=slotDisplayTime(b);return da<db?-1:da>db?1:a<b?-1:1;};
// 追加枠の名称・終了時間メタ情報を表示用に整形
const slotTimeRange=(t,meta)=>{const start=slotDisplayTime(t);return meta?.end?`${start}〜${meta.end}`:`${start}〜`;};
const slotNameTag=meta=>meta?.name?.trim()?` (${meta.name.trim()})`:'';

// ── 注意書き
// シフトの中身から毎回組み立てるので、自動生成の直後でも手で直した後でも
// 同じ基準で出る。出すのは次の3種類だけ。
//   ・前日の夜に入っていて翌日の朝にも入っている → 「夜朝連続」
//   ・同じ日の朝と夜の両方に入っている           → 「朝夜連続」
//   ・新人(J)が平日以外（土日祝）の夜に入っている → 「新人検討」
// 「朝」は朝・朝仕込、および朝/仕込みの時間帯に置かれた追加枠を指す。
const dayAssignments=(day,configuredSlots)=>{
  const daytime=new Set(),night=new Set();
  if(!day) return {daytime,night};
  [...(day.morning||[]),...(day.prep||[])].forEach(id=>{if(id!=null&&id!=='_EMPTY_') daytime.add(String(id));});
  Object.entries(day.night||{}).forEach(([t,id])=>{
    if(id==null||id==='_NULL_') return;
    const isConfigured=(configuredSlots||[]).includes(t);
    const cat=isConfigured?'night':extraSlotCategory(t);
    (cat==='night'?night:daytime).add(String(id));
  });
  return {daytime,night};
};
function computeDayWarnings(d,shifts,staffArr,nightSlotConfig,year,month){
  const day=shifts?.[d];
  if(!day) return [];
  const nameOf=id=>{const s=staffArr.find(x=>String(x.id)===String(id));return s?s.name:null;};
  const gradeOf=id=>{const s=staffArr.find(x=>String(x.id)===String(id));return s?s.grade:null;};
  const cur=dayAssignments(day,nightSlotConfig?.[d]);
  const prev=dayAssignments(shifts?.[d-1],nightSlotConfig?.[d-1]);
  const out=[],seen=new Set();
  const add=(id,label)=>{
    const nm=nameOf(id); if(!nm) return;
    const line=`${nm}：${label}`;
    if(seen.has(line)) return;
    seen.add(line); out.push(line);
  };
  cur.daytime.forEach(id=>{ if(prev.night.has(id)) add(id,"夜朝連続"); });
  cur.daytime.forEach(id=>{ if(cur.night.has(id)) add(id,"朝夜連続"); });
  if(!isWeekday(year,month,d)) cur.night.forEach(id=>{ if(gradeOf(id)==="J") add(id,"新人検討"); });
  return out;
}

// ── 候補ウェイト計算（1日単位ではなく重み付き）
// 朝:1, 朝仕込:2, 夜:1, 朝+夜:1, 朝仕込+夜:2
function calcCandWeight(hasMorning, hasPrep, hasNight) {
  if (hasPrep && hasNight) return 2;
  if (hasPrep) return 2;
  if (hasMorning && hasNight) return 1;
  if (hasMorning) return 1;
  if (hasNight) return 1;
  return 0;
}

// ── 自動生成
function generateShifts(staff, year, month, avail, nightSlotConfig, aisaniConfig, kitchenConfig, dayTypeConfig={}) {
  const days = daysIn(year, month);
  const result  = {};
  const worked  = {};
  const workedMorning = {}; // 朝/夜バランス用
  const workedNight   = {};
  const workedDays    = {}; // 日数ベース達成率用
  const workedW       = {}; // 重み付き実績（達成率ソート用: 朝仕込み=1.5, 他=1）
  const candDays      = {}; // 候補数
  staff.forEach(s=>{ worked[s.id]=0; workedMorning[s.id]=0; workedNight[s.id]=0; workedDays[s.id]=new Set(); workedW[s.id]=0; candDays[s.id]=0; });

  const isAvail = (sid,key) => !!avail[sid]?.[key];

  // 事前に候補数を集計
  // 朝+仕込み両チェック=2（朝と朝仕込のどちらにも入れるため）
  // 朝仕込み(_prep)のみ=1.5
  // 朝/夜/アイサニ/キッチン/仕込み夜など有効なシフトあり=1
  // 仕込みのみ・前日夜→翌朝のみ=0
  staff.forEach(s=>{
    for(let d=1;d<=days;d++){
      const hasPrep=isAvail(s.id,`${d}_prep`);
      const hasMorning=isAvail(s.id,`${d}_morning`);
      const hasShimikomi=isAvail(s.id,`${d}_shimikomi`);
      const hasNight=NIGHT_TIMES.some(t=>isAvail(s.id,`${d}_night_${t}`));
      const hasAisani=s.aisaniOK&&isAvail(s.id,`${d}_aisani`);
      const hasKitchen=s.kitchenOK&&isAvail(s.id,`${d}_kitchen`);
      if(!hasMorning&&!hasPrep&&!hasShimikomi&&!hasNight&&!hasAisani&&!hasKitchen) continue;
      if(hasMorning&&hasShimikomi){
        candDays[s.id]+=2;   // 朝・朝仕込のどちらにも入れる
      } else if(hasPrep){
        candDays[s.id]+=1.5; // 朝仕込のみ
      } else {
        const hadPrevNight=d>1&&NIGHT_TIMES.some(t=>isAvail(s.id,`${d-1}_night_${t}`));
        const activeMorning=hasMorning&&!hadPrevNight; // 前日夜がある場合、朝は0（夜朝カウント済み）
        // アイサニ/キッチン/夜/朝(有効)のいずれかがあれば+1、仕込みのみや夜朝の朝のみは0
        if(activeMorning||hasNight||hasAisani||hasKitchen) candDays[s.id]+=1;
      }
    }
  });

  const pick = (candidates, count, opts={}) => {
    const { maxJunior=99, needSeniorIfJunior=false, balanceMode=null, maxFlagged=99, needSeniorIfFlagged=false, lateBias=false } = opts;
    const isFlagged = s => (s.lateAbsentCount||0)>0;
    const sorted = [...candidates].sort((a,b)=>{
      // 達成率（重み付き実績/候補数）が等級別目標に対して低い人を優先（SM/GM=70%, L/M=60%, J=50%）
      const ra=candDays[a.id]>0?(workedW[a.id]/candDays[a.id])/(TARGET_RATE[a.grade]??0.6):0;
      const rb=candDays[b.id]>0?(workedW[b.id]/candDays[b.id])/(TARGET_RATE[b.grade]??0.6):0;
      const rd=ra-rb; if(Math.abs(rd)>0.001) return rd;
      // 大幅遅刻・当日欠勤の回数が多いほど朝シフトの優先度を下げる
      if(lateBias){
        const la=a.lateAbsentCount||0, lb=b.lateAbsentCount||0;
        if(la!==lb) return la-lb;
      }
      // 朝/夜バランス: 朝選出時は夜多め優先、夜選出時は朝多め優先
      if(balanceMode==='morning'){
        const da=(workedMorning[a.id]-workedNight[a.id]),db=(workedMorning[b.id]-workedNight[b.id]);
        if(da!==db) return da-db;
      } else if(balanceMode==='night'){
        const da=(workedNight[a.id]-workedMorning[a.id]),db=(workedNight[b.id]-workedMorning[b.id]);
        if(da!==db) return da-db;
      }
      // 夜はGM最優先→SM→M→L→J、それ以外はSM/GM同等
      const lo = balanceMode==='night' ? {GM:0,SM:1,M:2,L:3,J:4} : {J:3,L:2,M:1,SM:0,GM:0};
      return (lo[a.grade]??5)-(lo[b.grade]??5);
    });
    const buildRes = relaxFlagged => {
      const res=[]; let nb=0, nf=0;
      for(const s of sorted){
        if(res.length>=count) break;
        if(isJunior(s.grade)&&nb>=maxJunior) continue;
        if(isFlagged(s)&&!relaxFlagged&&nf>=maxFlagged) continue;
        res.push(s); if(isJunior(s.grade)) nb++; if(isFlagged(s)) nf++;
      }
      return res;
    };
    let res=buildRes(false);
    // スタッフ不足で枠が埋まらない場合は大幅遅刻/当日欠勤の人数制限を無効化
    if(res.length<count) res=buildRes(true);
    if(needSeniorIfJunior&&res.some(s=>isJunior(s.grade))&&!res.some(s=>isSenior(s.grade))){
      // GM優先、次にSM
      const vet=candidates.find(s=>s.grade==='GM'&&!res.includes(s))||candidates.find(s=>s.grade==='SM'&&!res.includes(s));
      if(vet){ const ri=res.findLastIndex(s=>isMid(s.grade)); if(ri>=0) res[ri]=vet; else{ res.pop(); res.push(vet); } }
    }
    if(needSeniorIfFlagged){
      // 大幅遅刻/当日欠勤履歴のあるJ/L/M等級が入っている日はSM/GM等級を別途1人入れる
      const flaggedMidJr=res.find(s=>isFlagged(s)&&!isSenior(s.grade));
      if(flaggedMidJr&&!res.some(s=>isSenior(s.grade))){
        const vet=candidates.find(s=>s.grade==='GM'&&!res.includes(s))||candidates.find(s=>s.grade==='SM'&&!res.includes(s));
        if(vet){
          const ri=res.findLastIndex(s=>s.id!==flaggedMidJr.id&&!isSenior(s.grade));
          if(ri>=0) res[ri]=vet; else{ res.pop(); res.push(vet); }
        }
      }
    }
    return res.slice(0,count);
  };

  const addWorked=(s,d,type)=>{
    worked[s.id]++;
    workedDays[s.id].add(d);
    if(type==='morning') workedMorning[s.id]++;
    else if(type==='night') workedNight[s.id]++;
    // 重み付き実績: 朝仕込み（_prep または 朝+仕込み両チェック）に入った日は1.5、それ以外は1
    const w=type==='prep'&&(isAvail(s.id,`${d}_prep`)||(isAvail(s.id,`${d}_morning`)&&isAvail(s.id,`${d}_shimikomi`)))?1.5:1;
    workedW[s.id]+=w;
  };

  const shortage={}; const warnings={};

  const morningRisk=(d)=>{
    if(d>days||isClosed(year,month,d)||dayTypeConfig[d]==="closed") return false;
    const mc=staff.filter(s=>isAvail(s.id,`${d}_morning`)||isAvail(s.id,`${d}_prep`)).length;
    const pc=staff.filter(s=>isAvail(s.id,`${d}_prep`)||isAvail(s.id,`${d}_shimikomi`)).length;
    return mc<2||pc<1;
  };

  for(let d=1;d<=days;d++){
    const manualClosed=dayTypeConfig[d]==="closed";
    const morningClosed=dayTypeConfig[d]==="morning_closed";

    if(isClosed(year,month,d)||manualClosed){
      const aiConf=aisaniConfig[d];
      let aisaniId=null,aisaniShortage=0;
      if(aiConf&&aiConf.enabled){
        const aiCands=staff.filter(s=>s.aisaniOK&&isAvail(s.id,`${d}_aisani`));
        const aiPick=pick(aiCands,1);
        aisaniId=aiPick[0]?.id||null;
        if(aiPick[0]) addWorked(aiPick[0],d,'aisani');
        aisaniShortage=aisaniId?0:1;
      }
      result[d]={morning:[],prep:[],night:{},aisani:aisaniId,kitchen:null};
      shortage[d]={morning:0,prep:0,night:{},aisani:aisaniShortage,kitchen:0};
      continue;
    }

    // 朝営業休み: 仕込み1人 + 夜のみ
    if(morningClosed){
      const dayR={morning:[],prep:[],night:{},aisani:null,kitchen:null};
      const dayS={morning:0,prep:0,night:{},aisani:0,kitchen:0};
      const slots=nightSlotConfig[d]||[];
      const prevNight=new Set(d>1?Object.values(result[d-1]?.night||{}).filter(Boolean):[]);

      const shimCandsStrict=staff.filter(s=>(isAvail(s.id,`${d}_shimikomi`)||isAvail(s.id,`${d}_prep`))&&!prevNight.has(s.id));
      const shimCandsAll=staff.filter(s=>isAvail(s.id,`${d}_shimikomi`)||isAvail(s.id,`${d}_prep`));
      const sPick=pick(shimCandsStrict.length>=1?shimCandsStrict:shimCandsAll,1);
      dayR.prep=sPick.map(s=>s.id);
      sPick.forEach(s=>addWorked(s,d,'prep'));
      dayS.prep=Math.max(0,1-sPick.length);

      const prepW=new Set(dayR.prep);
      const assignedNight=new Set();
      slots.forEach(slotTime=>{
        const nCands=staff.filter(s=>{
          if(prepW.has(s.id)) return false;
          if(assignedNight.has(s.id)) return false;
          return NIGHT_TIMES.some(t=>isAvail(s.id,`${d}_night_${t}`)&&nightCompat(t,slotTime));
        });
        const nPick=pick(nCands,1,{balanceMode:'night'});
        if(nPick[0]){
          addWorked(nPick[0],d,'night');
          assignedNight.add(nPick[0].id);
          dayR.night[slotTime]=nPick[0].id;
        } else {
          dayS.night[slotTime]=1;
        }
      });
      result[d]=dayR;
      shortage[d]=dayS;
      continue;
    }
    const spec=isSpec(year,month,d);
    const dayR={morning:[],prep:[],night:{},aisani:null,kitchen:null};
    const dayS={morning:0,prep:0,night:{},aisani:0,kitchen:0};
    const slots=nightSlotConfig[d]||[];

    const prevNight=new Set(d>1?Object.values(result[d-1]?.night||{}).filter(Boolean):[]);
    const nextDayRisk=morningRisk(d+1);

    // ── 仕込みスロット: 朝仕込み > 朝+仕込み > 仕込みのみ の優先で埋める
    const prepStrict=staff.filter(s=>isAvail(s.id,`${d}_prep`)&&!prevNight.has(s.id));
    const prepAll=staff.filter(s=>isAvail(s.id,`${d}_prep`));
    const shimikomiStrict=staff.filter(s=>isAvail(s.id,`${d}_shimikomi`)&&!prevNight.has(s.id));
    const shimikomiAll=staff.filter(s=>isAvail(s.id,`${d}_shimikomi`));
    // 朝+仕込み両方チェック: 朝のみ or 朝仕込みどちらにも割り当て可能（通常扱い・morningTarget=2）
    const shimikomiMorningAll=shimikomiAll.filter(s=>isAvail(s.id,`${d}_morning`));
    const shimikomiMorningStrict=shimikomiStrict.filter(s=>isAvail(s.id,`${d}_morning`));
    // 仕込みのみ: 朝も朝仕込みも持たない → 朝仕込み候補が誰もいない場合のみ例外（朝3人）
    const shimikomiPureAll=shimikomiAll.filter(s=>!isAvail(s.id,`${d}_morning`)&&!isAvail(s.id,`${d}_prep`));
    const shimikomiPureStrict=shimikomiStrict.filter(s=>!isAvail(s.id,`${d}_morning`)&&!isAvail(s.id,`${d}_prep`));

    let pPick=[];
    let morningTarget=2;
    let prepMode="none";

    if(prepAll.length>0){
      pPick=pick(prepStrict.length>=1?prepStrict:prepAll,1);
      morningTarget=2; prepMode="prep";
    } else if(shimikomiMorningAll.length>0){
      // 朝+仕込み両方チェック → 仕込みスロットに割り当て（morningTarget=2）
      pPick=pick(shimikomiMorningStrict.length>=1?shimikomiMorningStrict:shimikomiMorningAll,1);
      morningTarget=2; prepMode="shimikomiMorning";
    } else if(shimikomiPureAll.length>0){
      // 例外：朝・朝仕込み候補が誰もいない場合のみ朝3人+仕込み1人
      pPick=pick(shimikomiPureStrict.length>=1?shimikomiPureStrict:shimikomiPureAll,1);
      morningTarget=3; prepMode="shimikomiOnly";
    } else {
      morningTarget=2; prepMode="none";
    }

    dayR.prep=pPick.map(s=>s.id);
    pPick.forEach(s=>addWorked(s,d,'prep'));
    dayS.prep=Math.max(0,1-pPick.length);

    // ── 朝（morningTarget人）: 朝のみ選択者（または朝+仕込み両方選択者）が対象
    const mStrict=staff.filter(s=>
      isAvail(s.id,`${d}_morning`)&&
      !dayR.prep.includes(s.id)&&!prevNight.has(s.id)
    );
    const mAll=staff.filter(s=>isAvail(s.id,`${d}_morning`)&&!dayR.prep.includes(s.id));
    const mCands=mStrict.length>=morningTarget?mStrict:mAll;
    const mPick=pick(mCands,morningTarget,{maxJunior:1,balanceMode:'morning',maxFlagged:1,needSeniorIfFlagged:true,lateBias:true});
    dayR.morning=mPick.map(s=>s.id);
    mPick.forEach(s=>addWorked(s,d,'morning'));
    dayS.morning=Math.max(0,morningTarget-mPick.length);

    // ── キッチン（夜より先に確定・候補選択者のみ）
    const kitConf=kitchenConfig[d];
    if(kitConf&&kitConf.enabled){
      const alreadyMorning=new Set([...dayR.morning,...dayR.prep]);
      const kitCands=staff.filter(s=>s.kitchenOK&&isAvail(s.id,`${d}_kitchen`)&&!alreadyMorning.has(s.id));
      const kitPick=pick(kitCands,1);
      dayR.kitchen=kitPick[0]?.id||null;
      if(kitPick[0]) addWorked(kitPick[0],d,'kitchen');
      dayS.kitchen=kitPick[0]?0:1;
    }

    // ── アイサニ（夜より先に確定・夜より優先）
    const aiConf=aisaniConfig[d];
    let aisaniAssignedId=null;
    if(aiConf&&aiConf.enabled){
      const aiCands=staff.filter(s=>
        s.aisaniOK&&
        (isAvail(s.id,`${d}_aisani`)||NIGHT_TIMES.some(t=>isAvail(s.id,`${d}_night_${t}`)))&&
        !dayR.morning.includes(s.id)&&!dayR.prep.includes(s.id)&&dayR.kitchen!==s.id
      );
      const aiPick=pick(aiCands,1);
      dayR.aisani=aiPick[0]?.id||null;
      if(aiPick[0]){ addWorked(aiPick[0],d,'aisani'); aisaniAssignedId=aiPick[0].id; }
      dayS.aisani=aiPick[0]?0:1;
    }

    // ── 夜
    const shimikomiCanDoNight=prepMode==="shimikomiOnly"&&pPick[0]&&NIGHT_TIMES.some(t=>isAvail(pPick[0].id,`${d}_night_${t}`))&&mCands.length>=3;
    const prepW=shimikomiCanDoNight?new Set():new Set(dayR.prep);
    const morningW=new Set(dayR.morning);
    const kitchenW=new Set(dayR.kitchen?[dayR.kitchen]:[]);
    const aisaniW=new Set(aisaniAssignedId?[aisaniAssignedId]:[]);
    const assignedNight=new Set();
    const nightPickResults=[];

    const tomorrowMorningConfirmed=new Set();
    if(nextDayRisk&&d<days&&!isClosed(year,month,d+1)&&dayTypeConfig[d+1]!=="closed"){
      staff.filter(s=>isAvail(s.id,`${d+1}_morning`)||isAvail(s.id,`${d+1}_prep`)||isAvail(s.id,`${d+1}_shimikomi`))
        .forEach(s=>tomorrowMorningConfirmed.add(s.id));
    }

    slots.forEach(slotTime=>{
      // 新人の低達成率判定（率≤40%の新人は特別夜もOK）
      const juniorLowRate=s=>isJunior(s.grade)&&candDays[s.id]>0&&(workedDays[s.id].size/candDays[s.id])<=0.4;

      const baseCands=(relaxJunior,relaxMorning)=>staff.filter(s=>{
        if(prepW.has(s.id)) return false;
        if(kitchenW.has(s.id)) return false;
        if(aisaniW.has(s.id)) return false;
        if(assignedNight.has(s.id)) return false;
        // SM/GMは翌日保護対象外（人手不足でも入れる）
        if(tomorrowMorningConfirmed.has(s.id)&&nextDayRisk&&!isSenior(s.grade)) return false;
        if(!relaxMorning&&morningW.has(s.id)) return false;
        // 朝夜連続は人手不足時のみ・M/SM/GM等級に限る（J・Lは不可）
        if(relaxMorning&&morningW.has(s.id)&&!(isMid(s.grade)||isSenior(s.grade))) return false;
        // 新人: 通常は特別夜NG、ただし達成率≤40%なら許可（ベテランと組ませるため）
        if(!relaxJunior&&isJunior(s.grade)&&spec&&!juniorLowRate(s)) return false;
        return NIGHT_TIMES.some(t=>isAvail(s.id,`${d}_night_${t}`)&&nightCompat(t,slotTime));
      });

      const currentNightJuniors=[...assignedNight].filter(id=>isJunior(staffById_local(staff,id)?.grade));
      const nightHasJunior=currentNightJuniors.length>0;
      const maxJ=nightHasJunior?0:1;

      let nCands=baseCands(false,false);
      // 人手が足りないときは条件を順に緩めて候補を探す（緩めたこと自体はマークしない）
      if(!nCands.length) nCands=baseCands(false,true);
      if(!nCands.length) nCands=baseCands(true,false);
      if(!nCands.length) nCands=baseCands(true,true);

      const nPick=pick(nCands,1,{maxJunior:maxJ,needSeniorIfJunior:!nightHasJunior,balanceMode:'night'});
      if(nPick[0]){
        addWorked(nPick[0],d,'night');
        assignedNight.add(nPick[0].id);
        nightPickResults.push({slotTime,person:nPick[0]});
      } else {
        dayS.night[slotTime]=1;
      }
    });

    // 等級の高い順（GM>SM>M>L>J）に早い時間帯へ割り当て
    const sortedSlots=[...nightPickResults.map(r=>r.slotTime)].sort((a,b)=>NIGHT_ORDER.indexOf(a)-NIGHT_ORDER.indexOf(b));
    const sortedByGrade=[...nightPickResults].sort((a,b)=>GRADES.indexOf(b.person.grade)-GRADES.indexOf(a.person.grade));
    sortedSlots.forEach((slotTime,i)=>{
      const{person}=sortedByGrade[i];
      dayR.night[slotTime]=person.id;
      dayS.night[slotTime]=0;
    });

    result[d]=dayR;
    shortage[d]=dayS;
  }

  // 勤務実績カウント: 朝仕込み(_prep avail)=1.5, 朝=1, 仕込みのみ=1, 夜=1, アイサニ/キッチン=1
  // 組み合わせは各1を加算（朝夜=1+1=2, 仕込み夜=1+1=2）
  const workedCounts={};
  staff.forEach(s=>{ workedCounts[s.id]=0; });
  for(let d=1;d<=days;d++){
    const dayR=result[d];
    if(!dayR) continue;
    staff.forEach(s=>{
      const inPrep=(dayR.prep||[]).includes(s.id);
      const inMorning=(dayR.morning||[]).includes(s.id);
      const inNight=Object.values(dayR.night||{}).some(id=>id===s.id);
      const inAisani=dayR.aisani===s.id;
      const inKitchen=dayR.kitchen===s.id;
      if(inPrep){
        // 朝仕込み判定: _prep avail または (朝+仕込み両チェック=shimikomiMorning)
        const isMorningPrep=isAvail(s.id,`${d}_prep`)||(isAvail(s.id,`${d}_morning`)&&isAvail(s.id,`${d}_shimikomi`));
        workedCounts[s.id]+=isMorningPrep?1.5:1;
      }
      if(inMorning) workedCounts[s.id]+=1;
      if(inNight) workedCounts[s.id]+=1;
      if(inAisani||inKitchen) workedCounts[s.id]+=1;
    });
  }
  const totalW=staff.reduce((a,s)=>a+workedCounts[s.id],0);
  const totalC=staff.reduce((a,s)=>a+candDays[s.id],0);
  const avgRate=totalC>0?Math.round(totalW/totalC*100):0;

  return {shifts:result,worked:workedCounts,candW:candDays,shortage,warnings,avgRate,workedDays};
}

function staffById_local(staffArr,id){ return staffArr.find(s=>s.id===id); }

// 朝仕込みを1.5で数えるため実績・候補数は小数になりうる。整数なら整数のまま表示する
const fmtCount=n=>Number.isInteger(n)?`${n}`:n.toFixed(1);

// 勤務実績数をシフト結果から動的計算
// 朝仕込み(_prep avail)=1.5, 朝=1, 仕込みのみ=1, 夜=1, アイサニ/キッチン=1（各加算）
function calcWorkedCount(sid, shifts, avail){
  let count=0;
  Object.entries(shifts||{}).forEach(([dStr,dayR])=>{
    if(!dayR) return;
    const d=parseInt(dStr);
    const inPrep=(dayR.prep||[]).includes(sid);
    const inMorning=(dayR.morning||[]).includes(sid);
    const inNight=Object.values(dayR.night||{}).some(id=>id===sid);
    const inAisani=dayR.aisani===sid;
    const inKitchen=dayR.kitchen===sid;
    if(inPrep){
      // 朝仕込み判定: _prep avail または (朝+仕込み両チェック=shimikomiMorning)
      const isMorningPrep=avail[sid]?.[`${d}_prep`]||(avail[sid]?.[`${d}_morning`]&&avail[sid]?.[`${d}_shimikomi`]);
      count+=isMorningPrep?1.5:1;
    }
    if(inMorning) count+=1;
    if(inNight) count+=1;
    if(inAisani||inKitchen) count+=1;
  });
  return count;
}

// 候補数をavailから動的計算
// 朝+仕込み両チェック=2, 朝仕込み(_prep)のみ=1.5, 朝=1, 夜=1, アイサニ=+1, キッチン=+1
// 仕込みのみ(_shimikomi)=0, 朝夜/仕込み夜/夜朝=1, 前日夜→翌朝は夜側でカウント済み
function calcCandCount(s, avail, year, month){
  const days=daysIn(year,month);
  let count=0;
  for(let d=1;d<=days;d++){
    const hasPrep=!!avail[s.id]?.[`${d}_prep`];
    const hasMorning=!!avail[s.id]?.[`${d}_morning`];
    const hasShimikomi=!!avail[s.id]?.[`${d}_shimikomi`];
    const hasNight=NIGHT_TIMES.some(t=>!!avail[s.id]?.[`${d}_night_${t}`]);
    const hasAisani=s.aisaniOK&&!!avail[s.id]?.[`${d}_aisani`];
    const hasKitchen=s.kitchenOK&&!!avail[s.id]?.[`${d}_kitchen`];
    if(!hasMorning&&!hasPrep&&!hasShimikomi&&!hasNight&&!hasAisani&&!hasKitchen) continue;
    if(hasMorning&&hasShimikomi){
      count+=2;   // 朝・朝仕込のどちらにも入れる
    } else if(hasPrep){
      count+=1.5; // 朝仕込のみ
    } else {
      const hadPrevNight=d>1&&NIGHT_TIMES.some(t=>!!avail[s.id]?.[`${d-1}_night_${t}`]);
      const activeMorning=hasMorning&&!hadPrevNight;
      if(activeMorning||hasNight||hasAisani||hasKitchen) count+=1;
    }
  }
  return count;
}

// result をFirebase保存用にシリアライズ（Sets除去、空配列を_EMPTYマーカー化）
function serializeResult(r){
  if(!r) return null;
  const shifts={};
  Object.entries(r.shifts||{}).forEach(([d,day])=>{
    if(!day){shifts[d]=day;return;}
    const nightSer={};
    Object.entries(day.night||{}).forEach(([t,id])=>{nightSer[t]=(id===null||id===undefined)?'_NULL_':id;});
    shifts[d]={
      ...day,
      morning:(day.morning&&day.morning.length)?day.morning:['_EMPTY_'],
      prep:(day.prep&&day.prep.length)?day.prep:['_EMPTY_'],
      night:nightSer,
      nightMeta:day.nightMeta||{},
    };
  });
  const {workedDays,warnings,...rest}=r;
  return {...rest,shifts};
}
// Firebase/localStorage からロードした result を復元（全フィールドを保証）
function deserializeResult(r){
  try{
    if(!r||!r.shifts) return null;
    const shifts={};
    Object.entries(r.shifts).forEach(([d,day])=>{
      if(!day){shifts[d]=null;return;}
      const nightRaw=(day.night&&typeof day.night==='object')?day.night:{};
      const nightDeser={};
      Object.entries(nightRaw).forEach(([t,id])=>{nightDeser[t]=(id==='_NULL_')?null:id;});
      shifts[d]={
        morning:Array.isArray(day.morning)?day.morning.filter(x=>x!=='_EMPTY_'):[],
        prep:Array.isArray(day.prep)?day.prep.filter(x=>x!=='_EMPTY_'):[],
        night:nightDeser,
        nightMeta:(day.nightMeta&&typeof day.nightMeta==='object')?day.nightMeta:{},
        aisani:day.aisani||null,
        kitchen:day.kitchen||null,
      };
    });
    return {
      shifts,
      worked:r.worked||{},
      candW:r.candW||{},
      shortage:r.shortage||{},
      warnings:r.warnings||{},
      avgRate:r.avgRate||0,
      workedDays:{},
      savedAt:r.savedAt||0,
      ...(r.year!==undefined?{year:r.year,month:r.month}:{}),
    };
  }catch(_){ return null; }
}

// ── localStorage へ result を保存/復元
// ── 確定シフト serialize/deserialize（Firebase 空配列対策）
function serializeConfirmedShift(result, year, month, aisaniConfig={}, kitchenConfig={}, nightSlotConfig={}, dayTypeConfig={}) {
  if (!result) return null;
  const shifts = {};
  Object.entries(result.shifts || {}).forEach(([d, day]) => {
    if (!day) { shifts[d] = null; return; }
    const dn = parseInt(d);
    const morningClosed = dayTypeConfig[dn] === "morning_closed";
    const configuredSlots = nightSlotConfig[dn] || [];
    const filteredNight = {};
    Object.entries(day.night || {}).forEach(([t, id]) => {
      const effectiveId=(id==='_NULL_')?null:id;
      // 設定済みスロット + カスタム追加スロット + 名称/終了時間が設定された未割当スロット（すべて確定シフトに含める）
      const hasMeta=day.nightMeta&&Object.prototype.hasOwnProperty.call(day.nightMeta,t);
      if (configuredSlots.includes(t) || effectiveId != null || hasMeta) filteredNight[t] = effectiveId;
    });
    const filteredNightMeta = {};
    Object.entries(day.nightMeta || {}).forEach(([t, meta]) => {
      if (Object.prototype.hasOwnProperty.call(filteredNight, t)) filteredNightMeta[t] = meta;
    });
    shifts[d] = {
      morning: morningClosed ? ['_EMPTY_'] : ((day.morning && day.morning.length) ? day.morning : ['_EMPTY_']),
      prep:    (day.prep    && day.prep.length)    ? day.prep    : ['_EMPTY_'],
      night:   filteredNight,
      nightMeta: filteredNightMeta,
      aisani:  aisaniConfig[dn]?.enabled  ? (day.aisani  ?? null) : null,
      kitchen: kitchenConfig[dn]?.enabled ? (day.kitchen ?? null) : null,
    };
  });
  return { year, month, shifts };
}
function deserializeConfirmedShift(cs) {
  try {
    if (!cs || !cs.shifts) return null;
    const shifts = {};
    Object.entries(cs.shifts).forEach(([d, day]) => {
      if (!day) { shifts[d] = null; return; }
      shifts[d] = {
        morning: Array.isArray(day.morning) ? day.morning.filter(x => x !== '_EMPTY_') : [],
        prep:    Array.isArray(day.prep)    ? day.prep.filter(x => x !== '_EMPTY_')    : [],
        night:   (day.night && typeof day.night === 'object') ? day.night : {},
        nightMeta: (day.nightMeta && typeof day.nightMeta === 'object') ? day.nightMeta : {},
        aisani:  day.aisani  ?? null,
        kitchen: day.kitchen ?? null,
      };
    });
    return { year: cs.year, month: cs.month, shifts };
  } catch(_) { return null; }
}

const LS_KEY = (ym) => `imari_result_${ym}`;
function saveResultLS(r, ym) {
  try { localStorage.setItem(LS_KEY(ym), JSON.stringify(serializeResult(r))); } catch(_) {}
}
function loadResultLS(ym) {
  try {
    const s = localStorage.getItem(LS_KEY(ym));
    if (s) return deserializeResult(JSON.parse(s));
  } catch(_) {}
  return null;
}

// 月別設定をlocalStorageに即時保存/ロード（月切替時にFirebase待ちなしで即座に復元するため）
const LS_CFG = (key) => `imari_cfg_${key}`;
function saveCfgLS(key, val) {
  try { localStorage.setItem(LS_CFG(key), JSON.stringify(val)); } catch(_) {}
}
function loadCfgLS(key) {
  try { const s = localStorage.getItem(LS_CFG(key)); return s ? JSON.parse(s) : null; } catch(_) { return null; } }

// ══════════════════════════════════════════════════════
const AUTO_SWITCH_DAY=20;
const getJSTDate=()=>new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Tokyo'}));
const getAutoMonth=()=>{
  const jst=getJSTDate();
  const d=jst.getDate(),m=jst.getMonth(),y=jst.getFullYear();
  if(d>=AUTO_SWITCH_DAY) return{y:m===11?y+1:y,m:m===11?0:m+1};
  return{y,m};
};
const getJSTCalendarMonth=()=>{const jst=getJSTDate();return{y:jst.getFullYear(),m:jst.getMonth()};};
// GMの月をlocalStorageに永続保存（セッションをまたいで前回月を復元）
const saveGMMonth=(y,m)=>{try{localStorage.setItem('imari_gm_ym',JSON.stringify({y,m}));}catch(_){}};
const loadGMMonth=()=>{try{const s=localStorage.getItem('imari_gm_ym');return s?JSON.parse(s):null;}catch(_){return null;}};
export default function App(){
  // アプリはスタッフモードで起動するため、初期月はスタッフ用のauto-month
  const {y:initY,m:initM}=getAutoMonth();
  const [year,setYear]=useState(initY);
  const [month,setMonth]=useState(initM);
  const [staff,setStaff]=useState([
    {id:1,name:"田中 蓮",grade:"SM",aisaniOK:true,kitchenOK:false,password:""},
    {id:2,name:"佐藤 彩",grade:"SM",aisaniOK:true,kitchenOK:false,password:""},
    {id:3,name:"鈴木 翔",grade:"M",aisaniOK:false,kitchenOK:false,password:""},
    {id:4,name:"高橋 美咲",grade:"L",aisaniOK:false,kitchenOK:false,password:""},
    {id:5,name:"伊藤 大輝",grade:"J",aisaniOK:false,kitchenOK:false,password:""},
    {id:6,name:"渡辺 ひな",grade:"J",aisaniOK:false,kitchenOK:false,password:""},
  ]);
  const [avail,setAvail]=useState({});
  const [nightSlotConfig,setNightSlotConfig]=useState({});
  const [aisaniConfig,setAisaniConfig]=useState({});
  const [kitchenConfig,setKitchenConfig]=useState({});
  const [dayTypeConfig,setDayTypeConfig]=useState({});
  const [result,_setResultRaw]=useState(null);
  const resultRef=useRef(null);
  // ── 操作履歴（1手ずつ戻す用）
  // シフトを書き換える操作の直前の状態を積んでおく。端末ごとに持ち、
  // リロードしても残るよう localStorage にも保存する
  const UNDO_MAX=10;
  const undoKeyOf=ym=>`imari_undo_${ym}`;
  const undoRef=useRef([]);
  const [undoInfo,setUndoInfo]=useState(null); // {n, label} 表示用
  // setResult: resultRefを同期更新してからReact stateを更新（updaterの非同期問題を回避）
  const setResult=(valOrFn)=>{
    const next=typeof valOrFn==='function'?valOrFn(resultRef.current):valOrFn;
    resultRef.current=next;
    _setResultRaw(next);
  };
  const [confirmedShift,setConfirmedShift]=useState(null);
  const [dayComments,setDayComments]=useState({});
  const [starOverrides,setStarOverrides]=useState({}); // {[d]:{morning:sid|"none",night:sid|"none"}}
  const [kimonoOverrides,setKimonoOverrides]=useState({}); // {[d]:{[sid]:true}} ※2026/7/16限定
  const [view,setView]=useState("slots"); // slots|avail|result
  const [gmMode,setGmMode]=useState(false);
  const [loginStaff,setLoginStaff]=useState(null);
  const [staffTab,setStaffTab]=useState("avail"); // avail|shift
  // スタッフのシフト閲覧専用の月（候補入力やGMのstateとは独立）
  const [staffShiftViewY,setStaffShiftViewY]=useState(()=>getJSTCalendarMonth().y);
  const [staffShiftViewM,setStaffShiftViewM]=useState(()=>getJSTCalendarMonth().m);
  const [newStaff,setNewStaff]=useState({name:"",grade:"L",aisaniOK:false,kitchenOK:false,password:""});
  const [staffPwModal,setStaffPwModal]=useState(null); // パスワード確認中のスタッフ
  const [staffPwInput,setStaffPwInput]=useState("");
  const [staffPwError,setStaffPwError]=useState(false);
  const [staffPanelOpen,setStaffPanelOpen]=useState(false);
  const [shiftPreviewModal,setShiftPreviewModal]=useState(false);
  const [shiftPreviewPwInput,setShiftPreviewPwInput]=useState("");
  const [shiftPreviewPwError,setShiftPreviewPwError]=useState(false);
  const [shiftPreviewOpen,setShiftPreviewOpen]=useState(false);
  const [addSlotState,setAddSlotState]=useState(null); // {d, time, endTime, name} | null
  const [generating,setGenerating]=useState(false);
  const [resultStaffFilter,setResultStaffFilter]=useState(null);
  const shiftRef=useRef(null);

  const days=daysIn(year,month);
  const firstDow=getDow(year,month,1);
  const staffMap=useMemo(()=>{const m={};staff.forEach(s=>m[s.id]=s);return m;},[staff]);

  const prevMonth=()=>{const [y,m]=month===0?[year-1,11]:[year,month-1];updateYearMonth(y,m);};
  const nextMonth=()=>{const [y,m]=month===11?[year+1,0]:[year,month+1];updateYearMonth(y,m);};

  const toggleNightSlot=(d,time)=>{
    const cur=nightSlotConfig[d]||[];
    const next=cur.includes(time)?cur.filter(t=>t!==time):[...cur,time].sort();
    updateNightSlot({...nightSlotConfig,[d]:next});
  };
  const toggleAisani=(d)=>updateAisaniCfg({...aisaniConfig,[d]:{enabled:!aisaniConfig[d]?.enabled}});
  const toggleKitchen=(d)=>updateKitchenCfg({...kitchenConfig,[d]:{enabled:!kitchenConfig[d]?.enabled}});
  const toggleDayType=(d,type)=>{
    const cur=dayTypeConfig[d];
    const next=cur===type?undefined:type;
    const newCfg={...dayTypeConfig};
    if(next===undefined) delete newCfg[d]; else newCfg[d]=next;
    updateDayTypeCfg(newCfg);
  };

  // 候補入力（GM: 任意のスタッフ, スタッフ: 自分のみ）
  const targetSid=gmMode?null:(loginStaff?.id);

  const toggleAvail=(sid,key)=>updateAvail({...avail,[sid]:{...(avail[sid]||{}),[key]:!avail[sid]?.[key]}},sid);
  // 朝・朝仕込み・仕込みは排他選択: 1つをONにすると他2つをOFF
  const MORNING_TYPES=['morning','prep','shimikomi'];
  const toggleMorningTypeAvail=(sid,d,type)=>{
    const cur=avail[sid]||{};
    const key=`${d}_${type}`;
    const newVal=!cur[key];
    const next={...cur,[key]:newVal};
    if(newVal){
      if(type==="prep"){MORNING_TYPES.forEach(t=>{if(t!==type) next[`${d}_${t}`]=false;});}
      else{next[`${d}_prep`]=false;}
    }
    updateAvail({...avail,[sid]:next},sid);
  };
  const setAllMorningTypeAvail=(sid,type)=>{
    const cur=avail[sid]||{};const next={...cur};
    for(let d=1;d<=days;d++){
      if(isClosed(year,month,d)) continue;
      next[`${d}_${type}`]=true;
      if(type==="prep"){MORNING_TYPES.forEach(t=>{if(t!==type) next[`${d}_${t}`]=false;});}
      else{next[`${d}_prep`]=false;}
    }
    updateAvail({...avail,[sid]:next},sid);
  };
  const toggleNightAvail=(sid,d,time)=>{
    const cur=avail[sid]||{};
    const next={...cur};
    NIGHT_TIMES.forEach(t=>{next[`${d}_night_${t}`]=false;});
    if(!cur[`${d}_night_${time}`]) next[`${d}_night_${time}`]=true;
    updateAvail({...avail,[sid]:next},sid);
  };
  const setAllAvail=(sid,type,val)=>{
    const cur=avail[sid]||{};const next={...cur};
    for(let d=1;d<=days;d++) if(!isClosed(year,month,d)) next[`${d}_${type}`]=val;
    updateAvail({...avail,[sid]:next},sid);
  };

  // 書き換える直前の状態を履歴に積む。label は「何を取り消すか」の表示に使う
  const pushUndo=useCallback((label)=>{
    const prev=resultRef.current;
    if(!prev) return;
    const ym=ymRef.current;
    const stack=undoRef.current;
    stack.push({label,at:Date.now(),data:serializeResult(prev)});
    while(stack.length>UNDO_MAX) stack.shift();
    const persist=()=>{try{localStorage.setItem(undoKeyOf(ym),JSON.stringify(stack));return true;}catch(_){return false;}};
    // 容量オーバーなら古い履歴を捨てて入れ直す
    if(!persist()){while(stack.length>3){stack.shift();if(persist())break;}}
    setUndoInfo({n:stack.length,label});
  },[]);

  // 1手だけ戻す
  const undoLast=useCallback(()=>{
    const stack=undoRef.current;
    if(!stack.length) return;
    const entry=stack[stack.length-1];
    if(!window.confirm(`「${entry.label}」を取り消して、その前の状態に戻します。よろしいですか？`)) return;
    const restored=deserializeResult(entry.data);
    if(!restored){alert("この履歴は読み込めませんでした");return;}
    stack.pop();
    const ym=ymRef.current;
    // 他の端末にも反映されるよう savedAt を更新してから保存する
    const next={...restored,savedAt:Date.now()};
    setResult(next);
    saveResultLS(next,ym);
    const rbKey=`resultBackup_${ym}`;
    pendingKeys.current.add(rbKey);
    saveKey(rbKey,serializeResult(next)).catch(()=>{}).finally(()=>pendingKeys.current.delete(rbKey));
    try{localStorage.setItem(undoKeyOf(ym),JSON.stringify(stack));}catch(_){}
    setUndoInfo(stack.length?{n:stack.length,label:stack[stack.length-1].label}:null);
  },[]);

  // 表示月が変わったら、その月の履歴に差し替える
  const loadUndo=useCallback((ym)=>{
    let stack=[];
    try{const raw=localStorage.getItem(undoKeyOf(ym));const v=raw?JSON.parse(raw):[];if(Array.isArray(v)) stack=v;}catch(_){}
    undoRef.current=stack;
    setUndoInfo(stack.length?{n:stack.length,label:stack[stack.length-1].label}:null);
  },[]);

  const swapShiftAssignment=useCallback((d,slotType,slotTime,newId,removeId=null,force=false,meta=null)=>{
    const prev=resultRef.current;
    if(!prev) return;
    const newShifts={...prev.shifts};
    const dayShift={...newShifts[d],night:{...(newShifts[d]?.night||{})}};
    if(meta) dayShift.nightMeta={...(newShifts[d]?.nightMeta||{}),[slotTime]:meta};
    let oldId=null;
    if(slotType==='night'){
      oldId=dayShift.night[slotTime]||null;
      dayShift.night[slotTime]=newId;
    } else if(slotType==='aisani'){
      oldId=dayShift.aisani; dayShift.aisani=newId;
    } else if(slotType==='kitchen'){
      oldId=dayShift.kitchen; dayShift.kitchen=newId;
    } else if(slotType==='prep'){
      if(removeId){
        oldId=removeId; dayShift.prep=[];
      } else {
        oldId=dayShift.prep[0]||null; dayShift.prep=newId?[newId]:[];
      }
    } else if(slotType==='morning'){
      if(removeId){
        oldId=removeId; dayShift.morning=dayShift.morning.filter(id=>id!==removeId);
      } else {
        if(newId&&dayShift.morning.includes(newId)) return;
        const arr=[...dayShift.morning];
        if(arr.length<3){
          if(newId) arr.push(newId);
        } else {
          const ri=arr.reduce((mi,id,i)=>(prev.worked[id]||0)>(prev.worked[arr[mi]]||0)?i:mi,0);
          oldId=arr[ri]; if(newId) arr[ri]=newId; else arr.splice(ri,1);
        }
        dayShift.morning=arr;
      }
    }
    if(!force&&!removeId&&oldId===newId) return;
    newShifts[d]=dayShift;
    const wd={};
    staff.forEach(s=>{wd[s.id]=new Set();});
    Object.entries(newShifts).forEach(([ds,sh])=>{
      const dd=Number(ds);
      [...(sh.morning||[]),...(sh.prep||[])].forEach(id=>{if(wd[id]) wd[id].add(dd);});
      Object.values(sh.night||{}).filter(Boolean).forEach(id=>{if(wd[id]) wd[id].add(dd);});
      if(sh.aisani&&wd[sh.aisani]) wd[sh.aisani].add(dd);
      if(sh.kitchen&&wd[sh.kitchen]) wd[sh.kitchen].add(dd);
    });
    const newWorked={};
    staff.forEach(s=>{newWorked[s.id]=wd[s.id].size;});
    const newShortage={...prev.shortage,[d]:{...(prev.shortage[d]||{})}};
    if(slotType==='night') newShortage[d]={...newShortage[d],night:{...(newShortage[d]?.night||{}),[slotTime]:(newId&&!removeId)?0:1}};
    else if(slotType==='aisani') newShortage[d]={...newShortage[d],aisani:(newId&&!removeId)?0:1};
    else if(slotType==='kitchen') newShortage[d]={...newShortage[d],kitchen:(newId&&!removeId)?0:1};
    else if(slotType==='prep') newShortage[d]={...newShortage[d],prep:(dayShift.prep.length>0)?0:1};
    else if(slotType==='morning') newShortage[d]={...newShortage[d],morning:Math.max(0,(prev.shortage[d]?.morning||0)+(removeId?1:0)-(newId&&!removeId?1:0))};
    const totalW=staff.reduce((a,s)=>a+wd[s.id].size,0);
    const totalC=staff.reduce((a,s)=>a+(prev.candW[s.id]||0),0);
    const newAvgRate=totalC>0?Math.round(totalW/totalC*100):0;
    pushUndo(slotType==='morning'?'朝の変更':slotType==='prep'?'朝仕込の変更':slotType==='aisani'?'アイサニの変更':slotType==='kitchen'?'キッチンの変更':'夜の変更');
    const next={...prev,shifts:newShifts,worked:newWorked,workedDays:wd,shortage:newShortage,avgRate:newAvgRate,savedAt:Date.now()};
    setResult(next);
    saveResultLS(next,ymRef.current);
    debounceSave(`resultBackup_${ymRef.current}`,serializeResult(next));
  },[staff]);

  const removeCustomNightSlot=useCallback((d,t)=>{
    const prev=resultRef.current;if(!prev)return;
    const newShifts={...prev.shifts,[d]:{...prev.shifts[d],night:{...(prev.shifts[d]?.night||{})},nightMeta:{...(prev.shifts[d]?.nightMeta||{})}}};
    delete newShifts[d].night[t];
    delete newShifts[d].nightMeta[t];
    const wd={};staff.forEach(s=>{wd[s.id]=new Set();});
    Object.entries(newShifts).forEach(([ds,sh])=>{const dd=Number(ds);[...(sh.morning||[]),...(sh.prep||[])].forEach(id=>{if(wd[id])wd[id].add(dd);});Object.values(sh.night||{}).filter(Boolean).forEach(id=>{if(wd[id])wd[id].add(dd);});if(sh.aisani&&wd[sh.aisani])wd[sh.aisani].add(dd);if(sh.kitchen&&wd[sh.kitchen])wd[sh.kitchen].add(dd);});
    const newWorked={};staff.forEach(s=>{newWorked[s.id]=wd[s.id].size;});
    const newShortage={...prev.shortage,[d]:{...prev.shortage[d],night:{...(prev.shortage[d]?.night||{})}}};
    delete newShortage[d].night[t];
    const totalW=staff.reduce((a,s)=>a+wd[s.id].size,0);const totalC=staff.reduce((a,s)=>a+(prev.candW[s.id]||0),0);
    pushUndo('追加枠の削除');
    const next={...prev,shifts:newShifts,worked:newWorked,workedDays:wd,shortage:newShortage,avgRate:totalC>0?Math.round(totalW/totalC*100):0,savedAt:Date.now()};
    setResult(next);saveResultLS(next,ymRef.current);debounceSave(`resultBackup_${ymRef.current}`,serializeResult(next));
  },[staff]);

  const handleGenerate=()=>{
    const genYm=`${year}_${month}`;
    const prevResult=resultRef.current;
    pushUndo('再生成');
    setGenerating(true);
    setTimeout(()=>{
      const r={...generateShifts(staff,year,month,avail,nightSlotConfig,aisaniConfig,kitchenConfig,dayTypeConfig),year,month,savedAt:Date.now()};
      // 再生成は自動割当のみを対象とするため、手動追加した「追加枠」（nightSlotConfig外のスロット）とその名称・終了時間は引き継ぐ
      if(prevResult&&prevResult.year===year&&prevResult.month===month){
        Object.entries(prevResult.shifts||{}).forEach(([dStr,prevDay])=>{
          if(!prevDay) return;
          const d=parseInt(dStr);
          const configuredSlots=nightSlotConfig[d]||[];
          const extraEntries=Object.entries(prevDay.night||{}).filter(([t])=>!configuredSlots.includes(t));
          if(extraEntries.length===0) return;
          const day=r.shifts[d]||{morning:[],prep:[],night:{},nightMeta:{},aisani:null,kitchen:null};
          const night={...day.night};
          const nightMeta={...day.nightMeta};
          const shortage={...(r.shortage[d]||{}),night:{...(r.shortage[d]?.night||{})}};
          extraEntries.forEach(([t,id])=>{
            night[t]=id;
            if(prevDay.nightMeta&&Object.prototype.hasOwnProperty.call(prevDay.nightMeta,t)) nightMeta[t]=prevDay.nightMeta[t];
            shortage.night[t]=id?0:(prevResult.shortage?.[d]?.night?.[t]??1);
          });
          r.shifts[d]={...day,night,nightMeta};
          r.shortage[d]=shortage;
        });
      }
      setResult(r);saveResultLS(r,genYm);setView("result");setGenerating(false);
      const rbKey=`resultBackup_${genYm}`;
      pendingKeys.current.add(rbKey);
      saveKey(rbKey,serializeResult(r)).catch(()=>{}).finally(()=>{pendingKeys.current.delete(rbKey);});
    },500);
  };

  // ── 公開中のシフトを作業中のシフト表へ書き戻す
  // 再生成や手動編集で作業中の内容が崩れたときの復旧用。公開済みデータ(confirmedShift)は
  // 公開/公開取り消し以外では書き換わらないため、直前に公開していれば必ずここに残っている
  const restoreFromConfirmed=()=>{
    const cs=confirmedShift;
    if(!cs||!cs.shifts){alert("公開中のシフトがないため復元できません");return;}
    if(cs.year!==year||cs.month!==month){alert(`公開中のシフトは${cs.year}年${cs.month+1}月のものです。復元したい月に切り替えてから実行してください`);return;}
    if(!window.confirm(`いま画面に出ているシフト表を破棄して、公開中の${year}年${month+1}月のシフトに戻します。よろしいですか？`)) return;
    const prev=resultRef.current;
    const shifts={},shortage={};
    for(let d=1;d<=days;d++){
      const day=cs.shifts[d]||cs.shifts[String(d)];
      const morning=[...(day?.morning||[])],prep=[...(day?.prep||[])];
      const night={...(day?.night||{})},nightMeta={...(day?.nightMeta||{})};
      const aisani=day?.aisani??null,kitchen=day?.kitchen??null;
      shifts[d]={morning,prep,night,nightMeta,aisani,kitchen};
      // 不足数は保存されていないので、枠の設定と照らして数え直す
      const closed=isClosed(year,month,d)||dayTypeConfig[d]==="closed";
      const morningClosed=dayTypeConfig[d]==="morning_closed";
      const ns={};
      (nightSlotConfig[d]||[]).forEach(t=>{ns[t]=night[t]?0:1;});
      Object.entries(night).forEach(([t,id])=>{if(!(t in ns)) ns[t]=id?0:1;});
      shortage[d]=closed?{morning:0,prep:0,night:{},aisani:0,kitchen:0}:{
        morning:morningClosed?0:Math.max(0,2-morning.length),
        prep:Math.max(0,1-prep.length),
        night:ns,
        aisani:(aisaniConfig[d]?.enabled&&!aisani)?1:0,
        kitchen:(kitchenConfig[d]?.enabled&&!kitchen)?1:0,
      };
    }
    pushUndo('公開中のシフトへ復元');
    const next={...(prev||{worked:{},candW:{},avgRate:0}),shifts,shortage,warnings:{},workedDays:{},year,month,savedAt:Date.now()};
    setResult(next);
    saveResultLS(next,ymRef.current);
    const rbKey=`resultBackup_${ymRef.current}`;
    pendingKeys.current.add(rbKey);
    saveKey(rbKey,serializeResult(next)).catch(()=>{}).finally(()=>{pendingKeys.current.delete(rbKey);});
    alert("公開中のシフトに戻しました");
  };

  // ── 生成済みのシフトを、そのまま貼れる文章に起こす
  const buildShiftText=()=>{
    const r=resultRef.current;
    if(!r||!r.shifts) return "";
    const nm=id=>{const s=staffMap[id]||staffMap[Number(id)];return s?s.name:null;};
    const lines=[`旬菜いまり ${year}年${month+1}月 シフト表`,""];
    for(let d=1;d<=days;d++){
      const day=r.shifts[d];
      const dow=DOW_JP[getDow(year,month,d)];
      const hol=isHol(year,month,d)?"🎌":"";
      const head=`${month+1}/${d}（${dow}）${hol}`;
      const manualClosed=dayTypeConfig[d]==="closed";
      const morningClosed=dayTypeConfig[d]==="morning_closed";
      if(isClosed(year,month,d)||manualClosed){lines.push(`${head} ${manualClosed?"休業日":"定休日"}`,"");continue;}
      if(!day){lines.push(head,"（未設定）","");continue;}
      const kd=isKimonoDay(year,month,d);
      const km=id=>(kd&&(kimonoOverrides[d]||{})[id])?"👘":"";
      const clover=id=>{const s=staffMap[id]||staffMap[Number(id)];return (s&&s.grade==="J"&&s.showClover!==false)?"🍀":"";};
      // 🌟は画面と同じ基準（朝=最高等級1人 / 夜=J以外の最上位、手動指定が優先）
      const mp=(day.morning||[]).map(id=>staffMap[id]).filter(Boolean);
      const mAuto=mp.length?mp.reduce((b,s)=>GRADE_SORT[s.grade]<GRADE_SORT[b.grade]?s:b):null;
      const mOv=(starOverrides[d]||{}).morning;
      const mStar=mOv==="none"?null:mOv??mAuto?.id??null;
      const nc=Object.entries(day.night||{}).filter(([t,id])=>id&&extraSlotCategory(t)==='night').map(([,id])=>staffMap[id]).filter(s=>s&&s.grade!=='J');
      nc.sort((a,b)=>(GRADE_SORT[a.grade]??5)-(GRADE_SORT[b.grade]??5));
      const nOv=(starOverrides[d]||{}).night;
      const nStar=nOv==="none"?null:nOv??nc[0]?.id??null;
      const label=(id,starId)=>`${(id===starId||Number(id)===starId)?"🌟":""}${km(id)}${clover(id)}${nm(id)}`;
      const body=[];
      if(morningClosed) body.push("※ 朝の営業はお休み");
      if(!morningClosed){
        const ms=(day.morning||[]).filter(id=>nm(id)).map(id=>label(id,mStar));
        body.push(`朝 7:00〜11:00：${ms.join("、")||"（未定）"}`);
      }
      const ps=(day.prep||[]).filter(id=>nm(id)).map(id=>label(id,null));
      body.push(`${morningClosed?"仕込み":"朝仕込"} 8:30〜16:00：${ps.join("、")||"（未定）"}`);
      // 夜と追加枠（追加枠は時間帯で朝/仕込み/夜に振り分けて表示される）
      const slots=nightSlotConfig[d]||[];
      const entries=Object.entries(day.night||{});
      const extras=entries.filter(([t])=>!slots.includes(t));
      extras.filter(([t])=>extraSlotCategory(t)!=='night').sort(([a],[b])=>byTimeStr(a,b)).forEach(([t,id])=>{
        const meta=(day.nightMeta||{})[t];
        body.push(`追加 ${slotTimeRange(t,meta)}${slotNameTag(meta)}：${id&&nm(id)?label(id,null):"（未定）"}`);
      });
      [...slots].sort(byTimeStr).forEach(t=>{
        const id=(day.night||{})[t];
        body.push(`夜 ${t}〜：${id&&nm(id)?label(id,nStar):"（未定）"}`);
      });
      extras.filter(([t])=>extraSlotCategory(t)==='night').sort(([a],[b])=>byTimeStr(a,b)).forEach(([t,id])=>{
        const meta=(day.nightMeta||{})[t];
        body.push(`夜 ${slotTimeRange(t,meta)}${slotNameTag(meta)}：${id&&nm(id)?label(id,nStar):"（未定）"}`);
      });
      if(aisaniConfig[d]?.enabled) body.push(`アイサニ：${day.aisani&&nm(day.aisani)?label(day.aisani,null):"（未定）"}`);
      if(kitchenConfig[d]?.enabled) body.push(`キッチン：${day.kitchen&&nm(day.kitchen)?label(day.kitchen,null):"（未定）"}`);
      const note=(dayComments||{})[d];
      if(note&&String(note).trim()) body.push(`📝 ${String(note).trim()}`);
      lines.push(head,...body,"");
    }
    return lines.join("\n").replace(/\n+$/,"\n");
  };

  const [copyFallback,setCopyFallback]=useState(null); // コピーできなかったときに本文を出す
  const handleCopyText=async()=>{
    const text=buildShiftText();
    if(!text){alert("シフトがまだありません");return;}
    try{
      await navigator.clipboard.writeText(text);
      alert("シフトを文字でコピーしました。LINEなどに貼り付けてください");
    }catch(_){
      // 権限や対応状況でコピーできない端末向けに、選択できる形で出す
      setCopyFallback(text);
    }
  };

  const addStaff=()=>{
    if(!newStaff.name.trim())return;
    updateStaff([...staff,{...newStaff,id:Date.now()}]);
    setNewStaff({name:"",grade:"L",aisaniOK:false});
  };

  // スタッフモード: 自分の名前でログイン
  const staffModeStaff=staff;
  const resetStaffShiftView=()=>{setStaffShiftViewY(year);setStaffShiftViewM(month);};
  const handleStaffSelect=(s)=>{
    resetStaffShiftView();
    if(s.password){setStaffPwModal(s);setStaffPwInput("");setStaffPwError(false);}
    else setLoginStaff(s);
  };
  const handleStaffPwLogin=()=>{
    if(staffPwInput===staffPwModal.password){setLoginStaff(staffPwModal);setStaffPwModal(null);setStaffPwInput("");setStaffPwError(false);}
    else{setStaffPwError(true);setStaffPwInput("");}
  };

  // GMパスワード
  const GM_PASSWORD="137913";
  const SHIFT_PREVIEW_PASSWORD="0125";
  const [pwModal,setPwModal]=useState(false);
  const [pwInput,setPwInput]=useState("");
  const [pwError,setPwError]=useState(false);
  const [loading,setLoading]=useState(true);
  const [loadingFading,setLoadingFading]=useState(false);
  const initialLoadDone=useRef(false);
  const startLoadingFadeOut=useCallback(()=>{
    if(initialLoadDone.current) return;
    initialLoadDone.current=true;
    setLoadingFading(true);
    setTimeout(()=>{setLoading(false);setLoadingFading(false);},650);
  },[]);
  const [syncing,setSyncing]=useState(false);
  const saveTimers=useRef({});
  const pendingKeys=useRef(new Set());
  const availStartupTsRef=useRef(0);
  const startupAvailPending=useRef(false); // 起動時のavail比較が完了したかどうか
  const ymRef=useRef(`${year}_${month}`);
  ymRef.current=`${year}_${month}`;
  // pendingYmRef: updateYearMonth呼び出し時に即座に更新（レンダー前でも正しい月を反映）
  const pendingYmRef=useRef(`${year}_${month}`);
  pendingYmRef.current=`${year}_${month}`;
  // localMonthSet: ユーザーが手動で月を変えたか。trueの後はFirebaseのyearMonthでローカル月を上書きしない
  const localMonthSet=useRef(false);
  // gmMonthRef: GMが最後にいた月（スタッフモードから戻ったとき復元するため）
  const gmMonthRef=useRef({y:year,m:month});
  // gmModeRef: Firebase購読コールバック内でgmModeを参照するため（クロージャの古い値問題を回避）
  const gmModeRef=useRef(false);
  gmModeRef.current=gmMode;
  // allDataRef: Firebaseの最新スナップショット全体を保持（スタッフの過去シフト参照用）
  const allDataRef=useRef({});

  // ── Firebase 起動時クリーンアップ + リアルタイム購読
  useEffect(()=>{
    cleanupStaleKeys();
    const unsub=subscribeAll((data)=>{
      allDataRef.current=data;
      if(data.staff&&Array.isArray(data.staff)&&!pendingKeys.current.has('staff')) setStaff(sortByGrade(data.staff));
      // yearMonth: GMとスタッフの月は独立管理のためFirebase同期しない
      // fbYmは常にローカルのpendingYmRef（現在表示中の月）を使う
      const fbYm=pendingYmRef.current;
      const avKey=`avail_${fbYm}`;
      const aiKey=`aisaniConfig_${fbYm}`;
      const kitKey=`kitchenConfig_${fbYm}`;
      const nsKey=`nightSlotConfig_${fbYm}`;
      const dcKey=`dayComments_${fbYm}`;
      const soKey=`starOverrides_${fbYm}`;
      const koKey=`kimonoOverrides_${fbYm}`;
      const dtKey=`dayTypeConfig_${fbYm}`;
      const csKey=`confirmedShift_${fbYm}`;
      // 初回ロード中かどうか（初回はモードに関わらず全データをFirebaseから復元する）
      const isFirst=!initialLoadDone.current;
      // availはデータがある場合のみ更新（空データで上書きしない）
      // Firebaseから受け取ったデータはlocalStorageにも同時保存し、次回起動で即座に表示できるようにする
      if(pendingKeys.current.has(avKey)&&startupAvailPending.current){
        // 起動時のみ: タイムスタンプを比較してローカルとFirebaseのどちらが新しいか判定
        startupAvailPending.current=false;
        const {_ts:fbTs,...fbData}=data[avKey]||{};
        const localTs=availStartupTsRef.current;
        if(data[avKey]&&localTs<=(fbTs||0)){
          // Firebaseが新しい（GMの編集を反映）→ Firebaseを使用
          setAvail(fbData);saveCfgLS(avKey,data[avKey]);pendingKeys.current.delete(avKey);
        } else {
          // ローカルが新しい（未送信の編集あり）→ スタッフごとのサブパスでFirebaseに書き込む
          const localRaw=loadCfgLS(avKey);
          if(localRaw){
            const {_ts:lts,...staffEntries}=localRaw;
            const ups={[`${avKey}/_ts`]:lts||0};
            Object.entries(staffEntries).forEach(([sid,d])=>{ups[`${avKey}/${sid}`]=d||null;});
            updateKeys(ups).catch(()=>{}).finally(()=>pendingKeys.current.delete(avKey));
          } else pendingKeys.current.delete(avKey);
        }
      } else if(!pendingKeys.current.has(avKey)&&data[avKey]){
        const {_ts:fbTs,...clean}=data[avKey];
        const localTs=(loadCfgLS(avKey)||{})._ts||0;
        // Firebaseが厳密に新しい場合のみ反映（GMの月変更だけでは上書きしない）
        if((fbTs||0)>localTs){setAvail(clean);saveCfgLS(avKey,data[avKey]);}
      }
      // GM専用ステート: 初回ロード時 or GMモード時のみFirebaseから更新
      // スタッフが月切替しても、GMの設定が消えないようにする
      const loadGm=isFirst||gmModeRef.current;
      if(loadGm){
        if(!pendingKeys.current.has(aiKey)&&data[aiKey]){setAisaniConfig(data[aiKey]);saveCfgLS(aiKey,data[aiKey]);}
        if(!pendingKeys.current.has(kitKey)&&data[kitKey]){setKitchenConfig(data[kitKey]);saveCfgLS(kitKey,data[kitKey]);}
        if(!pendingKeys.current.has(nsKey)&&data[nsKey]){setNightSlotConfig(data[nsKey]);saveCfgLS(nsKey,data[nsKey]);}
        if(!pendingKeys.current.has(dtKey)&&data[dtKey]){setDayTypeConfig(data[dtKey]);saveCfgLS(dtKey,data[dtKey]);}
      }
      if(!pendingKeys.current.has(dcKey)&&data[dcKey]){setDayComments(data[dcKey]);saveCfgLS(dcKey,data[dcKey]);}
      if(!pendingKeys.current.has(soKey)&&data[soKey]){setStarOverrides(data[soKey]);saveCfgLS(soKey,data[soKey]);}
      if(!pendingKeys.current.has(koKey)&&data[koKey]){setKimonoOverrides(data[koKey]);saveCfgLS(koKey,data[koKey]);}
      if(!pendingKeys.current.has(csKey)){
        const cs=deserializeConfirmedShift(data[csKey]);
        if(cs){setConfirmedShift(cs);saveCfgLS(csKey,data[csKey]);}
      }
      if(loadGm){
        const rbKey=`resultBackup_${fbYm}`;
        if(!pendingKeys.current.has(rbKey)&&data[rbKey]){
          const restored=deserializeResult(data[rbKey]);
          // ローカル未取得またはFirebaseが新しい場合のみ上書き
          if(restored&&(!resultRef.current||(restored.savedAt||0)>(resultRef.current?.savedAt||0))){
            setResult(restored);saveResultLS(restored,fbYm);
          }
        }
      }
      setTimeout(()=>startLoadingFadeOut(),500);
    });
    const t=setTimeout(()=>startLoadingFadeOut(),5000);
    return()=>{unsub();clearTimeout(t);};
  },[startLoadingFadeOut]);

  // ── スタッフモード専用: 開いたまま25日を迎えたら自動で翌月に切替（1分ごとにチェック）
  useEffect(()=>{
    if(gmModeRef.current) return;
    const id=setInterval(()=>{
      if(gmModeRef.current) return;
      const {y,m}=getAutoMonth();
      setYear(v=>v!==y?y:v);
      setMonth(v=>{
        if(v!==m){pendingYmRef.current=`${y}_${m}`;return m;}
        return v;
      });
    },60000);
    return()=>clearInterval(id);
  },[gmMode]);

  // ── localStorage から result / avail を起動時に復元（Firebase到達前に即表示）
  const prevAvailRef=useRef({});
  useEffect(()=>{
    const r=loadResultLS(ymRef.current);
    if(r) setResult(r);
    loadUndo(ymRef.current);
    const avKey=`avail_${ymRef.current}`;
    const savedRaw=loadCfgLS(avKey);
    if(savedRaw){
      const {_ts:localTs,...savedAvail}=savedRaw;
      setAvail(savedAvail);
      availStartupTsRef.current=localTs||0;
      startupAvailPending.current=true;
      pendingKeys.current.add(avKey);
    }
    // 枠設定もキャッシュから復元しておく。Firebase到達前は夜枠が未設定扱いになり、
    // 候補日入力の夜の列がすべて「―」（枠なし）に見えてしまうため
    const ns=loadCfgLS(`nightSlotConfig_${ymRef.current}`); if(ns) setNightSlotConfig(ns);
    const ai=loadCfgLS(`aisaniConfig_${ymRef.current}`);    if(ai) setAisaniConfig(ai);
    const kt=loadCfgLS(`kitchenConfig_${ymRef.current}`);   if(kt) setKitchenConfig(kt);
    const dt=loadCfgLS(`dayTypeConfig_${ymRef.current}`);   if(dt) setDayTypeConfig(dt);
  },[]);

  // ── avail変更時にシフト結果を同期（候補消去→除去、候補追加→不足補充）
  // 補充は「新たに追加された候補」のみ対象（クリア時の連鎖バグ防止）
  useEffect(()=>{
    // prevAvailRefは常に更新（early returnより前に）
    const prevAvail=prevAvailRef.current;
    prevAvailRef.current=avail;

    if(!initialLoadDone.current) return;
    // スタッフモードではresult同期を行わない（GMのシフト結果をスタッフ側から上書きしない）
    if(!gmModeRef.current) return;

    // 初回ロード（prevAvailが空）はスキップ：结果とavailは保存時点で整合済み
    if(Object.keys(prevAvail).length===0) return;

    // availの中身が実質変化していなければスキップ（Firebase再送などの誤発火防止）
    const allSids=new Set([...Object.keys(prevAvail),...Object.keys(avail)]);
    let reallyChanged=false;
    outer: for(const sid of allSids){
      const pA=prevAvail[sid]||{};const nA=avail[sid]||{};
      const allKeys=new Set([...Object.keys(pA),...Object.keys(nA)]);
      for(const k of allKeys){if(!!pA[k]!==!!nA[k]){reallyChanged=true;break outer;}}
    }
    if(!reallyChanged) return;

    const prev=resultRef.current;
    if(!prev) return;
    // resultが現在月のものでなければスキップ（月切替直後の誤発火防止）
    if(prev.year!==undefined&&`${prev.year}_${prev.month}`!==pendingYmRef.current) return;

    // 新たにONになったavailキーを記録
    const newlyAdded=(sid,key)=>!!avail[sid]?.[key]&&!prevAvail[sid]?.[key];

    let anyChanged=false;
    const newShifts={...prev.shifts};
    const newShortage={...prev.shortage};

    Object.entries(prev.shifts||{}).forEach(([dStr,day])=>{
      const d=parseInt(dStr);
      if(!day) return;
      const dayShortage={...(prev.shortage[d]||{morning:0,prep:0,night:{},aisani:0,kitchen:0})};
      dayShortage.night={...(dayShortage.night||{})};
      let dayChanged=false;
      let newDay={...day,night:{...(day.night||{})},nightMeta:{...(day.nightMeta||{})}};

      // 朝: availがなくなった人を除去
      const validMorning=(day.morning||[]).filter(id=>!!avail[id]?.[`${d}_morning`]);
      const removedM=(day.morning||[]).length-validMorning.length;
      if(removedM>0){dayShortage.morning=(dayShortage.morning||0)+removedM;newDay.morning=validMorning;dayChanged=true;}

      // 朝仕込み: availがなくなった人を除去
      const validPrep=(day.prep||[]).filter(id=>!!avail[id]?.[`${d}_prep`]||!!avail[id]?.[`${d}_shimikomi`]);
      const removedP=(day.prep||[]).length-validPrep.length;
      if(removedP>0){dayShortage.prep=(dayShortage.prep||0)+removedP;newDay.prep=validPrep;dayChanged=true;}

      // 夜: availがなくなった人を除去（nightCompatで割り当てられた可能性があるため互換性チェック）
      // 追加枠（nightSlotConfig外）は候補選出時の区分（朝/仕込み/夜）に応じたavailで判定し、
      // 枠自体は残して未割当に戻す（枠ごと消さない）
      Object.entries(day.night||{}).forEach(([t,id])=>{
        if(id){
          const isConfigured=(nightSlotConfig[d]||[]).includes(t);
          const cat=isConfigured?'night':extraSlotCategory(t);
          let hasAvail;
          if(cat==='morning') hasAvail=!!avail[id]?.[`${d}_morning`];
          else if(cat==='prep') hasAvail=!!avail[id]?.[`${d}_prep`]||!!avail[id]?.[`${d}_shimikomi`];
          else hasAvail=NIGHT_TIMES.some(nt=>!!avail[id]?.[`${d}_night_${nt}`]&&nightCompat(nt,t));
          if(!hasAvail){
            if(isConfigured) delete newDay.night[t];
            else newDay.night[t]=null;
            dayShortage.night[t]=(dayShortage.night[t]||0)+1;
            dayChanged=true;
          }
        }
      });

      // アイサニ: availがなくなった人を除去
      if(day.aisani&&!avail[day.aisani]?.[`${d}_aisani`]&&!NIGHT_TIMES.some(t=>!!avail[day.aisani]?.[`${d}_night_${t}`])){
        newDay.aisani=null;dayShortage.aisani=(dayShortage.aisani||0)+1;dayChanged=true;
      }

      // キッチン: availがなくなった人を除去
      if(day.kitchen&&!avail[day.kitchen]?.[`${d}_kitchen`]){
        newDay.kitchen=null;dayShortage.kitchen=(dayShortage.kitchen||0)+1;dayChanged=true;
      }

      // 不足補充: 朝（朝が2人未満なら新規追加候補で補充）
      const morningNeed=Math.max(0,2-newDay.morning.length);
      if(morningNeed>0){
        const alreadyDay=new Set([...newDay.morning,...newDay.prep,...Object.values(newDay.night).filter(Boolean)]);
        const cands=staff.filter(s=>newlyAdded(s.id,`${d}_morning`)&&!alreadyDay.has(s.id));
        const fill=cands.slice(0,morningNeed);
        if(fill.length>0){newDay.morning=[...newDay.morning,...fill.map(s=>s.id)];dayShortage.morning=Math.max(0,(dayShortage.morning||0)-fill.length);dayChanged=true;}
      }

      // 不足補充: 朝仕込み（prepが0人なら新規追加候補で補充）
      if(newDay.prep.length===0){
        const alreadyDay=new Set([...newDay.morning,...Object.values(newDay.night).filter(Boolean)]);
        const cands=staff.filter(s=>(newlyAdded(s.id,`${d}_prep`)||newlyAdded(s.id,`${d}_shimikomi`))&&!alreadyDay.has(s.id));
        if(cands.length>0){newDay.prep=[cands[0].id];dayShortage.prep=0;dayChanged=true;}
      }

      // 不足補充: 夜（設定された時間帯が空なら新規追加候補で補充）
      (nightSlotConfig[d]||[]).forEach(t=>{
        if(!newDay.night[t]){
          const alreadyDay=new Set([...newDay.morning,...newDay.prep,...Object.values(newDay.night).filter(Boolean)]);
          const cands=staff.filter(s=>!alreadyDay.has(s.id)&&NIGHT_TIMES.some(nt=>newlyAdded(s.id,`${d}_night_${nt}`)&&nightCompat(nt,t)));
          if(cands.length>0){newDay.night[t]=cands[0].id;if(dayShortage.night[t]!==undefined)dayShortage.night[t]=0;dayChanged=true;}
        }
      });

      // 不足補充: アイサニ（設定あり・未割当なら補充）
      if(!newDay.aisani&&aisaniConfig[d]?.enabled){
        const alreadyDay=new Set([...newDay.morning,...newDay.prep,...Object.values(newDay.night).filter(Boolean)]);
        const cands=staff.filter(s=>s.aisaniOK&&newlyAdded(s.id,`${d}_aisani`)&&!alreadyDay.has(s.id));
        if(cands.length>0){newDay.aisani=cands[0].id;dayShortage.aisani=0;dayChanged=true;}
      }

      // 不足補充: キッチン（設定あり・未割当なら補充）
      if(!newDay.kitchen&&kitchenConfig[d]?.enabled){
        const alreadyDay=new Set([...newDay.morning,...newDay.prep,...Object.values(newDay.night).filter(Boolean)]);
        if(newDay.aisani) alreadyDay.add(newDay.aisani);
        const cands=staff.filter(s=>s.kitchenOK&&newlyAdded(s.id,`${d}_kitchen`)&&!alreadyDay.has(s.id));
        if(cands.length>0){newDay.kitchen=cands[0].id;dayShortage.kitchen=0;dayChanged=true;}
      }

      if(dayChanged){anyChanged=true;newShifts[d]=newDay;newShortage[d]=dayShortage;}
    });

    if(!anyChanged) return;
    pushUndo('候補日の変更を反映');
    const next={...prev,shifts:newShifts,shortage:newShortage,savedAt:Date.now()};
    setResult(next);
    saveResultLS(next,ymRef.current);
    debounceSave(`resultBackup_${ymRef.current}`,serializeResult(next));
  },[avail]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── デバウンス付き保存
  const debounceSave=useCallback((key,val)=>{
    clearTimeout(saveTimers.current[key]);
    setSyncing(true);
    pendingKeys.current.add(key);
    saveTimers.current[key]=setTimeout(async()=>{
      try{await saveKey(key,val);}catch(e){console.warn('save error',e);}
      pendingKeys.current.delete(key);
      setSyncing(pendingKeys.current.size>0);
    },600);
  },[]);

  // ── 状態変更 → localStorage即時保存 + Firebase保存（debounce）
  const updateStaff=val=>{const s=sortByGrade(val);setStaff(s);debounceSave('staff',s);};
  const updateAvail=(val,changedSid)=>{
    const ts=Date.now();
    setAvail(val);
    const avKey=`avail_${ymRef.current}`;
    // allDataRefの最新Firebaseスナップショットとマージしてローカルストレージに保存
    // avail状態が空のうちに保存しても他スタッフのデータが消えない
    const fbSnap=allDataRef.current[avKey];
    const fbOthers=(fbSnap&&typeof fbSnap==='object')
      ?Object.fromEntries(Object.entries(fbSnap).filter(([k])=>k!=='_ts'))
      :{};
    const toSave={...fbOthers,...val,_ts:ts};
    saveCfgLS(avKey,toSave);
    if(changedSid){
      // Firebase updateKeys でスタッフIDサブパスと_tsをアトミックに書き込む
      // Promise.allの非アトミックな2回書き込みと違い、onValueは1回のスナップショットで両方の変更を受け取る
      clearTimeout(saveTimers.current[avKey]);
      setSyncing(true);
      pendingKeys.current.add(avKey);
      saveTimers.current[avKey]=setTimeout(async()=>{
        try{
          await updateKeys({
            [`${avKey}/${changedSid}`]:val[changedSid]||null,
            [`${avKey}/_ts`]:ts,
          });
        }catch(e){console.warn('save error',e);}
        pendingKeys.current.delete(avKey);
        setSyncing(pendingKeys.current.size>0);
      },600);
    } else {
      debounceSave(avKey,toSave);
    }
  };
  const updateNightSlot=val=>{
    setNightSlotConfig(val);
    saveCfgLS(`nightSlotConfig_${ymRef.current}`,val);
    debounceSave(`nightSlotConfig_${ymRef.current}`,val);
  };
  const updateAisaniCfg=val=>{setAisaniConfig(val);saveCfgLS(`aisaniConfig_${ymRef.current}`,val);debounceSave(`aisaniConfig_${ymRef.current}`,val);};
  const updateKitchenCfg=val=>{setKitchenConfig(val);saveCfgLS(`kitchenConfig_${ymRef.current}`,val);debounceSave(`kitchenConfig_${ymRef.current}`,val);};
  const updateDayTypeCfg=val=>{setDayTypeConfig(val);saveCfgLS(`dayTypeConfig_${ymRef.current}`,val);debounceSave(`dayTypeConfig_${ymRef.current}`,val);};
  const updateYearMonth=(y,m)=>{
    // pendingYmRefを即座に新しい月に更新（レンダー前にFirebase購読が発火しても正しい月を参照できる）
    pendingYmRef.current=`${y}_${m}`;
    // 手動で月を変えた印をつける（以後FirebaseのyearMonth変更でローカル月を上書きしない）
    localMonthSet.current=true;
    // 月切替前に現在月のresultをFirebaseへ即時フラッシュ（600msデバウンスをキャンセルして即保存）
    const curYm=ymRef.current;
    const rbKey=`resultBackup_${curYm}`;
    clearTimeout(saveTimers.current[rbKey]);
    delete saveTimers.current[rbKey];
    pendingKeys.current.delete(rbKey);
    if(resultRef.current){
      const r=resultRef.current;
      // resultが現在月のものであることを確認（月切替前の誤フラッシュ防止）
      if(r.year===undefined||`${r.year}_${r.month}`===curYm){
        saveKey(rbKey,serializeResult(r)).catch(e=>console.warn('flush save error',e));
      }
    }
    gmMonthRef.current={y,m};
    saveGMMonth(y,m);
    setYear(y);setMonth(m);
    // yearMonthをFirebaseへ即時書き込み（debounceSaveでなくsaveKey直呼び）
    // これにより購読コールバックが即座に再発火し、新しい月のデータがFirebaseから読み込まれる
    // 600msのデバウンス待ちをなくすことでページ再読み込み直後でも即時反映される
    saveKey('yearMonth',{y,m}).catch(e=>console.warn('yearMonth save error',e));
    // 新しい月のデータをlocalStorageから即座にロード（Firebaseのネットワーク待ちなしで表示）
    const newYm=`${y}_${m}`;
    setNightSlotConfig(loadCfgLS(`nightSlotConfig_${newYm}`)||{});
    setAisaniConfig(loadCfgLS(`aisaniConfig_${newYm}`)||{});
    setKitchenConfig(loadCfgLS(`kitchenConfig_${newYm}`)||{});
    setDayComments(loadCfgLS(`dayComments_${newYm}`)||{});
    setDayTypeConfig(loadCfgLS(`dayTypeConfig_${newYm}`)||{});
    setStarOverrides(loadCfgLS(`starOverrides_${newYm}`)||{});
    setKimonoOverrides(loadCfgLS(`kimonoOverrides_${newYm}`)||{});
    const {_ts:__ts,...rawAvail}=loadCfgLS(`avail_${newYm}`)||{};setAvail(rawAvail);
    const rawCS=loadCfgLS(`confirmedShift_${newYm}`);
    setConfirmedShift(rawCS?deserializeConfirmedShift(rawCS):null);
    prevAvailRef.current={};
    setResult(loadResultLS(newYm)||null);
    loadUndo(newYm);   // 履歴は月ごとに持つ
  };
  const updateDayComments=val=>{
    setDayComments(val);
    saveCfgLS(`dayComments_${ymRef.current}`,val);
    debounceSave(`dayComments_${ymRef.current}`,val);
  };
  const updateStarOverrides=val=>{
    setStarOverrides(val);
    saveCfgLS(`starOverrides_${ymRef.current}`,val);
    debounceSave(`starOverrides_${ymRef.current}`,val);
  };
  const toggleStar=(d,type,sid)=>{
    const cur=(starOverrides[d]||{})[type];
    const next=cur===sid?"none":sid;
    updateStarOverrides({...starOverrides,[d]:{...(starOverrides[d]||{}),[type]:next}});
  };
  const updateKimonoOverrides=val=>{
    setKimonoOverrides(val);
    saveCfgLS(`kimonoOverrides_${ymRef.current}`,val);
    debounceSave(`kimonoOverrides_${ymRef.current}`,val);
  };
  const toggleKimono=(d,sid)=>{
    const cur={...(kimonoOverrides[d]||{})};
    if(cur[sid]) delete cur[sid]; else cur[sid]=true;
    updateKimonoOverrides({...kimonoOverrides,[d]:cur});
  };
  const dismissShortage=useCallback((d,slotType,slotTime=null)=>{
    const prev=resultRef.current;
    if(!prev) return;
    const newShortage={...prev.shortage,[d]:{...(prev.shortage[d]||{})}};
    if(slotType==='night') newShortage[d]={...newShortage[d],night:{...(newShortage[d]?.night||{}),[slotTime]:0}};
    else newShortage[d]={...newShortage[d],[slotType]:0};
    pushUndo('不足表示の消し込み');
    const next={...prev,shortage:newShortage,savedAt:Date.now()};
    setResult(next);
    saveResultLS(next,ymRef.current);
    debounceSave(`resultBackup_${ymRef.current}`,serializeResult(next));
  },[]);
  const handleGmLogin=()=>{
    if(pwInput===GM_PASSWORD){
      setGmMode(true);setView("slots");
      setPwModal(false);setPwInput("");setPwError(false);
      const saved=loadGMMonth()||getJSTCalendarMonth();
      updateYearMonth(saved.y,saved.m);
    } else {
      setPwError(true);setPwInput("");
    }
  };

  // ── スタイル（和風テーマ・シャープ）
  const C={
    bg:"#f7efe4",text:"#1a0a00",muted:"#8c7b6b",accent:"#8b1a1a",
    navy:"#1b2a5e",gold:"#b8860b",red:"#8b1a1a",cream:"#fdf6ec",
    ink:"#2b1014",headMuted:"#7a6555",
  };
  // 和柄背景に重ねるクリーム膜の不透明度（1に近いほど柄が薄くなる / 0で画像そのままの発色）
  const BG_VEIL=0.72;
  // ヘッダーの柄の濃さ。本文と同値にすると画面全体で柄が完全に連続する。
  // ヘッダーの小さな文字が読みにくい場合はここだけ上げて明るくできる
  const BG_HEAD_VEIL=0.72;
  // 和柄タイル1枚の表示幅(px)。タイルは元絵2枚分なので、実際の丸紋はこの約1/5.4の大きさになる
  const BG_TILE=1500;
  // タイルの中央と端は鏡像の対称軸になるため、軸が画面中央に来ないよう1/4だけずらす
  const BG_POS="25% 25%";
  const btn=(on,c=C.accent)=>({
    padding:"8px 16px",borderRadius:4,border:on?"1px solid transparent":`1px solid ${C.accent}45`,
    cursor:"pointer",fontFamily:"inherit",fontSize:12,fontWeight:700,letterSpacing:.5,transition:"all .25s ease",
    background:on?c:"transparent",color:on?"#fff":C.accent,
  });
  // ── ヘッダー配色（コーラルピンク案・デモ用に切替）
  const HEADER_VARIANT="C";
  const HD={
    // A: 明るいコーラルを全面に敷く。文字は白でくっきり
    A:{bgImage:"linear-gradient(135deg,#f7a49c,#ed8177)",bgSize:"auto",bgPos:"center",bgRepeat:"no-repeat",
       hairline:"rgba(255,255,255,0.55)",brand:"#fff1e4",title:"#fff",muted:"rgba(255,255,255,0.85)",
       btnText:"#fff",btnBorder:"rgba(255,255,255,0.62)",groupBorder:"rgba(255,255,255,0.45)",
       onBg:"rgba(255,255,255,0.96)",onText:"#c8564b",onUnderline:"#fff5e8",
       logo:"linear-gradient(135deg,#c8564b,#a63e37)"},
    // B: 和柄にコーラルの薄膜をかけ、柄を残したままピンクに寄せる
    B:{bgImage:"linear-gradient(rgba(240,146,136,0.5),rgba(240,146,136,0.5)),url(/wagara-bg.jpg)",
       bgSize:`auto,${1500}px auto`,bgPos:"center,25% 25%",bgRepeat:"no-repeat,repeat",
       hairline:"rgba(255,255,255,0.6)",brand:"#8a2f28",title:"#6d211b",muted:"#8a4a43",
       btnText:"#8a2f28",btnBorder:"rgba(138,47,40,0.42)",groupBorder:"rgba(138,47,40,0.25)",
       onBg:"linear-gradient(135deg,#c8564b,#a63e37)",onText:"#fff",onUnderline:"#ffe3d5",
       logo:"linear-gradient(135deg,#c8564b,#a63e37)"},
    // C: 深めのコーラル〜サーモン。従来の濃色ヘッダーに近い重み
    C:{bgImage:"linear-gradient(135deg,#e8776b,#cf5a52)",bgSize:"auto",bgPos:"center",bgRepeat:"no-repeat",
       hairline:"rgba(255,224,200,0.6)",brand:"#ffe0cc",title:"#fff",muted:"rgba(255,255,255,0.8)",
       btnText:"#fff",btnBorder:"rgba(255,255,255,0.55)",groupBorder:"rgba(255,255,255,0.38)",
       onBg:"rgba(255,255,255,0.95)",onText:"#b04539",onUnderline:"#ffe0cc",
       logo:"linear-gradient(135deg,#8f2f27,#6f1f1a)"},
  }[HEADER_VARIANT];
  // ヘッダー用ボタン。未選択時は塗りを持たず、枠線と文字色だけで示す
  const hbtn=(on)=>({
    ...btn(on),
    ...(on?{background:HD.onBg,color:HD.onText,border:"1px solid transparent",fontWeight:800}
         :{background:"transparent",color:HD.btnText,border:`1px solid ${HD.btnBorder}`}),
  });
  // カード面の不透明度。下げるほど下の和柄が透ける（文字色は変えないので可読性は保たれる）
  const CARD_ALPHA=0.42;
  const surfaceBg=`rgba(255,255,255,${CARD_ALPHA})`;
  const surfaceBg2=`rgba(253,250,246,${CARD_ALPHA})`;
  // 横スクロールで固定される表のヘッダー・日/曜列は透かせない（下の行が透けてしまう）ため、
  // 白をCARD_ALPHAで背景色に重ねた結果と同じ不透明色を使い、透過カードと地続きに見せる
  const mixOnBg=(w,b)=>Math.round(w*CARD_ALPHA+b*(1-CARD_ALPHA));
  const solidBg=`rgb(${mixOnBg(255,247)},${mixOnBg(255,239)},${mixOnBg(255,228)})`;
  const card={background:surfaceBg,borderRadius:6,border:"1px solid rgba(139,26,26,0.13)",borderTop:`2px solid ${C.gold}77`,padding:20};

  const [selectedStaffTab,setSelectedStaffTab]=useState(null);
  const availViewStaff=gmMode
    ?(selectedStaffTab?staff.find(s=>s.id===selectedStaffTab):staff[0])
    :loginStaff;

  // スタッフのシフト閲覧専用: allDataRefから対象月のconfirmedShiftを取得
  // Firebase未到達時（通信が不安定・起動直後）はlocalStorageのキャッシュにフォールバックし、
  // 公開済みのシフトが「公開されていません」と表示されないようにする（下のコメントと同じ方針）
  const staffShiftViewYm=`${staffShiftViewY}_${staffShiftViewM}`;
  const staffViewCS=deserializeConfirmedShift(allDataRef.current[`confirmedShift_${staffShiftViewYm}`]||loadCfgLS(`confirmedShift_${staffShiftViewYm}`))||null;
  // コメントも表示月に合わせてallDataRef経由で取得（GMが別月に切り替えても消えないように）
  const staffViewDayComments=allDataRef.current[`dayComments_${staffShiftViewYm}`]||loadCfgLS(`dayComments_${staffShiftViewYm}`)||{};
  const staffShiftViewPrev=()=>{const [y,m]=staffShiftViewM===0?[staffShiftViewY-1,11]:[staffShiftViewY,staffShiftViewM-1];setStaffShiftViewY(y);setStaffShiftViewM(m);};
  const staffShiftViewNext=()=>{const [y,m]=staffShiftViewM===11?[staffShiftViewY+1,0]:[staffShiftViewY,staffShiftViewM+1];setStaffShiftViewY(y);setStaffShiftViewM(m);};
  // JSTカレンダー月が変わった瞬間にシフト表示も切り替え（候補日入力の20日ルールとは独立）
  const staffShiftAutoRef=useRef(getJSTCalendarMonth());
  useEffect(()=>{
    const id=setInterval(()=>{
      const cur=getJSTCalendarMonth();
      const prev=staffShiftAutoRef.current;
      if(cur.y!==prev.y||cur.m!==prev.m){
        staffShiftAutoRef.current=cur;
        setStaffShiftViewY(cur.y);
        setStaffShiftViewM(cur.m);
      }
    },60000);
    return()=>clearInterval(id);
  },[]);


  return(
    <div style={{fontFamily:"'Zen Kaku Gothic New',sans-serif",minHeight:"100vh",background:"transparent",color:C.text,display:"flex",flexDirection:"column"}}>
      {/* ── 和柄背景（アプリ全体・スクロールに追従しない固定レイヤー）
          画像は元絵を2x2で鏡像配置したシームレスタイルなので、端末幅によらず柄の大きさを一定に保てる */}
      <div aria-hidden="true" style={{position:"fixed",inset:0,zIndex:-1,pointerEvents:"none",
        backgroundColor:C.bg,
        backgroundImage:`linear-gradient(rgba(247,239,228,${BG_VEIL}),rgba(247,239,228,${BG_VEIL})),url(/wagara-bg.jpg)`,
        backgroundSize:`auto,${BG_TILE}px auto`,backgroundPosition:`center,${BG_POS}`,backgroundRepeat:"no-repeat,repeat"}}/>
      <link href="https://fonts.googleapis.com/css2?family=Zen+Kaku+Gothic+New:wght@400;700;900&family=Shippori+Mincho:wght@600;800&display=swap" rel="stylesheet"/>
      <style>{`
        *{box-sizing:border-box}
        body{background:#f7efe4;-webkit-font-smoothing:antialiased;letter-spacing:.01em}
        button{transition:all .25s ease;font-family:inherit}
        button:active{transform:scale(.97)!important}
        button:hover{filter:brightness(0.96)}
        .fi{animation:fi .45s cubic-bezier(.22,1,.36,1)}
        @keyframes fi{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
        @keyframes spin{to{transform:rotate(360deg)}}
        @keyframes loadIn{from{opacity:0;transform:scale(1.04)}to{opacity:1;transform:none}}
        @keyframes loadOut{from{opacity:1;transform:none}to{opacity:0;transform:scale(1.06)}}
        .main-content{animation:mainIn .7s cubic-bezier(.22,1,.36,1)}
        @keyframes mainIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
        .sth{position:sticky;top:0;background:rgba(253,250,246,0.97);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);z-index:5}
        /* 起動画面。縦画面は全面に敷き、横画面は「旬菜いまり」が切れないよう全体を収める */
        .splash{background-image:url(/imari-splash.jpg);background-repeat:no-repeat;background-position:center top;background-size:cover}
        @media (orientation:landscape){.splash{background-size:contain;background-position:center}}
        .avail-row:hover td{background:rgba(139,26,26,0.03)!important}
        .inp{outline:none;transition:border-color .2s,box-shadow .2s}
        .inp:focus{border-color:#8b1a1a!important;box-shadow:0 0 0 3px rgba(139,26,26,0.12)!important}
        ::-webkit-scrollbar{width:4px;height:4px}
        ::-webkit-scrollbar-track{background:transparent}
        ::-webkit-scrollbar-thumb{background:rgba(139,26,26,0.2);border-radius:4px}
      `}</style>

      {/* ── ローディングオーバーレイ */}
      {(loading||loadingFading)&&(
        <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",
          animation:loadingFading?"loadOut .65s cubic-bezier(.4,0,1,1) forwards":"none",
          pointerEvents:loadingFading?"none":"auto"}}>
          {/* 元絵が明るい和柄なので、白い膜は重ねずそのまま見せる */}
          <div className="splash" style={{position:"absolute",inset:0,backgroundColor:C.bg}}/>
          <div style={{position:"absolute",bottom:"10vh",left:0,right:0,zIndex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:8}}>
            <div style={{background:"rgba(253,250,246,0.72)",borderRadius:6,padding:"9px 32px",backdropFilter:"blur(6px)",WebkitBackdropFilter:"blur(6px)",border:`1px solid ${C.gold}55`}}>
              <div style={{fontSize:12,letterSpacing:6,color:C.accent,fontWeight:700,fontFamily:serif,textAlign:"center"}}>読み込み中...</div>
            </div>
            <div style={{fontSize:10,letterSpacing:4,color:"rgba(139,26,26,0.45)",fontWeight:600}}>Loading...</div>
          </div>
        </div>
      )}

      {/* GMパスワードモーダル */}
      {/* コピーが端末側で許可されなかったとき用。選択してコピーできるように本文を出す */}
      {copyFallback!==null&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",backdropFilter:"blur(6px)",WebkitBackdropFilter:"blur(6px)",zIndex:100,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}
          onClick={e=>{if(e.target===e.currentTarget) setCopyFallback(null);}}>
          <div style={{...card,width:"100%",maxWidth:560,maxHeight:"84vh",display:"flex",flexDirection:"column",gap:10}}>
            <div style={{fontSize:14,fontWeight:800,fontFamily:serif,color:C.accent}}>シフト表（文字）</div>
            <div style={{fontSize:11,color:C.muted,lineHeight:1.6}}>
              自動コピーがこの端末では使えませんでした。下の枠を長押しして「すべて選択」→「コピー」してください。
            </div>
            <textarea readOnly value={copyFallback}
              onFocus={e=>e.target.select()}
              style={{width:"100%",flex:1,minHeight:240,padding:"10px 12px",borderRadius:6,border:"1px solid rgba(139,26,26,0.2)",background:"#fff",color:C.text,fontSize:12,lineHeight:1.7,fontFamily:"inherit",resize:"vertical"}}/>
            <button onClick={()=>setCopyFallback(null)}
              style={{...btn(true),width:"100%",padding:"12px",borderRadius:7,fontSize:13}}>閉じる</button>
          </div>
        </div>
      )}

      {pwModal&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",backdropFilter:"blur(6px)",WebkitBackdropFilter:"blur(6px)",zIndex:100,display:"flex",alignItems:"center",justifyContent:"center"}}
          onClick={e=>{if(e.target===e.currentTarget){setPwModal(false);setPwInput("");setPwError(false);}}}>
          <div className="fi" style={{...card,padding:"32px 28px",width:320,boxShadow:"0 24px 64px rgba(0,0,0,0.18)"}}>
            <div style={{textAlign:"center",marginBottom:22}}>
              <div style={{width:52,height:52,borderRadius:9,background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",display:"inline-flex",alignItems:"center",justifyContent:"center",fontSize:22,marginBottom:12,boxShadow:"0 0 20px rgba(139,26,26,0.3)"}}>🔐</div>
              <div style={{fontSize:16,fontWeight:800,fontFamily:serif,color:C.accent}}>GMモード</div>
              <div style={{fontSize:11,color:C.muted,marginTop:4}}>パスワードを入力してください</div>
            </div>
            <input className="inp" type="password" value={pwInput}
              onChange={e=>{setPwInput(e.target.value);setPwError(false);}}
              onKeyDown={e=>e.key==="Enter"&&handleGmLogin()}
              placeholder="パスワード" autoFocus
              style={{width:"100%",padding:"12px 16px",borderRadius:7,border:`1.5px solid ${pwError?"#ef4444":"rgba(139,26,26,0.15)"}`,
                background:"#fdfaf6",color:C.text,fontSize:14,marginBottom:8}}/>
            {pwError&&<div style={{fontSize:11,color:"#ef4444",marginBottom:10,textAlign:"center"}}>パスワードが違います</div>}
            <div style={{display:"flex",gap:8,marginTop:8}}>
              <button onClick={()=>{setPwModal(false);setPwInput("");setPwError(false);}}
                style={{...btn(false),flex:1,padding:"11px",borderRadius:7,fontSize:13}}>キャンセル</button>
              <button onClick={handleGmLogin}
                style={{flex:1,padding:"11px",borderRadius:7,border:"none",background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",color:"#fff",cursor:"pointer",fontSize:13,fontWeight:800,boxShadow:"0 4px 16px rgba(139,26,26,0.3)"}}>
                ログイン
              </button>
            </div>
          </div>
        </div>
      )}

      {/* スタッフPINモーダル */}
      {staffPwModal&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",backdropFilter:"blur(6px)",WebkitBackdropFilter:"blur(6px)",zIndex:100,display:"flex",alignItems:"center",justifyContent:"center"}}
          onClick={e=>{if(e.target===e.currentTarget){setStaffPwModal(null);setStaffPwInput("");setStaffPwError(false);}}}>
          <div className="fi" style={{...card,padding:"32px 28px",width:300,boxShadow:"0 24px 64px rgba(0,0,0,0.18)"}}>
            <div style={{textAlign:"center",marginBottom:20}}>
              <div style={{width:52,height:52,borderRadius:9,background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",display:"inline-flex",alignItems:"center",justifyContent:"center",fontSize:22,marginBottom:12,boxShadow:"0 0 20px rgba(139,26,26,0.25)"}}>🔑</div>
              <div style={{fontSize:15,fontWeight:800,fontFamily:serif,color:C.text}}>{staffPwModal.name}</div>
              <div style={{fontSize:11,color:C.muted,marginTop:4}}>4桁のパスワードを入力</div>
            </div>
            <input className="inp" type="password" inputMode="numeric" maxLength={4} value={staffPwInput}
              onChange={e=>{setStaffPwInput(e.target.value.replace(/\D/g,"").slice(0,4));setStaffPwError(false);}}
              onKeyDown={e=>e.key==="Enter"&&handleStaffPwLogin()}
              placeholder="••••" autoFocus
              style={{width:"100%",padding:"14px 16px",borderRadius:7,border:`1.5px solid ${staffPwError?"#ef4444":"rgba(139,26,26,0.15)"}`,
                background:"#fdfaf6",color:C.text,fontSize:22,textAlign:"center",letterSpacing:8,marginBottom:8}}/>
            {staffPwError&&<div style={{fontSize:11,color:"#ef4444",marginBottom:10,textAlign:"center"}}>パスワードが違います</div>}
            <div style={{display:"flex",gap:8,marginTop:8}}>
              <button onClick={()=>{setStaffPwModal(null);setStaffPwInput("");setStaffPwError(false);}}
                style={{...btn(false),flex:1,padding:"11px",borderRadius:7,fontSize:13}}>戻る</button>
              <button onClick={handleStaffPwLogin}
                style={{flex:1,padding:"11px",borderRadius:7,border:"none",background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",color:"#fff",cursor:"pointer",fontSize:13,fontWeight:800,boxShadow:"0 4px 16px rgba(139,26,26,0.3)"}}>
                確認
              </button>
            </div>
          </div>
        </div>
      )}

      {/* シフトプレビューパスワードモーダル */}
      {shiftPreviewModal&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",backdropFilter:"blur(6px)",WebkitBackdropFilter:"blur(6px)",zIndex:100,display:"flex",alignItems:"center",justifyContent:"center"}}
          onClick={e=>{if(e.target===e.currentTarget){setShiftPreviewModal(false);setShiftPreviewPwInput("");setShiftPreviewPwError(false);}}}>
          <div className="fi" style={{...card,padding:"32px 28px",width:300,boxShadow:"0 24px 64px rgba(0,0,0,0.18)"}}>
            <div style={{textAlign:"center",marginBottom:20}}>
              <div style={{width:52,height:52,borderRadius:9,background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",display:"inline-flex",alignItems:"center",justifyContent:"center",fontSize:22,marginBottom:12,boxShadow:"0 0 20px rgba(139,26,26,0.25)"}}>📆</div>
              <div style={{fontSize:15,fontWeight:800,fontFamily:serif,color:C.text}}>全体シフト確認</div>
              <div style={{fontSize:11,color:C.muted,marginTop:4}}>パスワードを入力してください</div>
            </div>
            <input className="inp" type="password" inputMode="numeric" maxLength={4} value={shiftPreviewPwInput}
              onChange={e=>{setShiftPreviewPwInput(e.target.value.replace(/\D/g,"").slice(0,4));setShiftPreviewPwError(false);}}
              onKeyDown={e=>{if(e.key==="Enter"){if(shiftPreviewPwInput===SHIFT_PREVIEW_PASSWORD){setShiftPreviewOpen(true);setShiftPreviewModal(false);setShiftPreviewPwInput("");}else{setShiftPreviewPwError(true);setShiftPreviewPwInput("");}}}}
              placeholder="••••" autoFocus
              style={{width:"100%",padding:"14px 16px",borderRadius:7,border:`1.5px solid ${shiftPreviewPwError?"#ef4444":"rgba(139,26,26,0.15)"}`,
                background:"#fdfaf6",color:C.text,fontSize:22,textAlign:"center",letterSpacing:8,marginBottom:8}}/>
            {shiftPreviewPwError&&<div style={{fontSize:11,color:"#ef4444",marginBottom:10,textAlign:"center"}}>パスワードが違います</div>}
            <div style={{display:"flex",gap:8,marginTop:8}}>
              <button onClick={()=>{setShiftPreviewModal(false);setShiftPreviewPwInput("");setShiftPreviewPwError(false);}}
                style={{...btn(false),flex:1,padding:"11px",borderRadius:7,fontSize:13}}>戻る</button>
              <button onClick={()=>{if(shiftPreviewPwInput===SHIFT_PREVIEW_PASSWORD){setShiftPreviewOpen(true);setShiftPreviewModal(false);setShiftPreviewPwInput("");}else{setShiftPreviewPwError(true);setShiftPreviewPwInput("");}}}
                style={{flex:1,padding:"11px",borderRadius:7,border:"none",background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",color:"#fff",cursor:"pointer",fontSize:13,fontWeight:800,boxShadow:"0 4px 16px rgba(139,26,26,0.3)"}}>
                確認
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── ヘッダー */}
      <div className="main-content" style={{background:"transparent",borderBottom:`1px solid ${HD.hairline}`,padding:"14px 16px",position:"sticky",top:0,zIndex:30,overflow:"hidden"}}>
        {/* ヘッダー自身の和柄。sticky top:0 なので上端は常に画面上端＝背景レイヤーと同じ基準になり、
            高さ100vh・同一のsize/positionで敷くと背面の柄とピクセル単位で連続する。
            不透明に敷くことで、スクロールした本文がヘッダーに透けるのを防いでいる。 */}
        <div aria-hidden="true" style={{position:"absolute",top:0,left:0,right:0,height:"100vh",pointerEvents:"none",
          backgroundColor:C.bg,
          backgroundImage:HD.bgImage,backgroundSize:HD.bgSize,backgroundPosition:HD.bgPos,backgroundRepeat:HD.bgRepeat}}/>
        <div style={{maxWidth:900,margin:"0 auto",position:"relative"}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:(gmMode||(!gmMode&&loginStaff)||(!gmMode&&!loginStaff))?10:0}}>
            <div style={{display:"flex",alignItems:"center",gap:10}}>
              <div style={{width:38,height:38,borderRadius:7,background:HD.logo,display:"flex",alignItems:"center",justifyContent:"center",fontSize:19,boxShadow:"0 2px 12px rgba(139,26,26,0.25)",flexShrink:0}}>🍶</div>
              <div>
                <div style={{fontSize:8,letterSpacing:5,fontWeight:800,textTransform:"uppercase",color:HD.brand}}>旬菜 いまり</div>
                <div style={{fontSize:18,fontWeight:800,lineHeight:1.15,color:HD.title,fontFamily:serif,letterSpacing:1.5}}>{year}年{month+1}月</div>
              </div>
              {gmMode&&<div style={{display:"flex",gap:3,marginLeft:2}}>
                <button onClick={prevMonth} style={{...hbtn(false),padding:"5px 12px",fontSize:16,borderRadius:6}}>‹</button>
                <button onClick={nextMonth} style={{...hbtn(false),padding:"5px 12px",fontSize:16,borderRadius:6}}>›</button>
              </div>}
            </div>
            <div style={{display:"flex",gap:6,alignItems:"center"}}>
              <div style={{display:"flex",background:"transparent",borderRadius:6,padding:3,gap:2,border:`1px solid ${HD.groupBorder}`}}>
                <button onClick={()=>{if(gmMode)return;setPwModal(true);}} style={{...hbtn(gmMode,"linear-gradient(135deg,#5c0f0f,#8b1a1a)"),fontSize:11,padding:"5px 14px",borderRadius:6}}>管理者</button>
                <button onClick={()=>{gmMonthRef.current={y:year,m:month};saveGMMonth(year,month);setGmMode(false);setView("avail");setLoginStaff(null);const a=getAutoMonth();setYear(a.y);setMonth(a.m);pendingYmRef.current=`${a.y}_${a.m}`;const sYm=`${a.y}_${a.m}`;setNightSlotConfig(loadCfgLS(`nightSlotConfig_${sYm}`)||{});setAisaniConfig(loadCfgLS(`aisaniConfig_${sYm}`)||{});setKitchenConfig(loadCfgLS(`kitchenConfig_${sYm}`)||{});setDayTypeConfig(loadCfgLS(`dayTypeConfig_${sYm}`)||{});prevAvailRef.current={};const{_ts:_,...staffAvail}=loadCfgLS(`avail_${sYm}`)||{};setAvail(staffAvail);}} style={{...hbtn(!gmMode,"linear-gradient(135deg,#14204a,#1b2a5e)"),fontSize:11,padding:"5px 14px",borderRadius:6}}>スタッフ</button>
              </div>
              {gmMode&&<button onClick={()=>setStaffPanelOpen(v=>!v)} style={{...hbtn(staffPanelOpen,"linear-gradient(135deg,#5c0f0f,#8b1a1a)"),fontSize:11,padding:"7px 14px"}}>👥 スタッフ</button>}
            </div>
          </div>

          {!gmMode&&!loginStaff&&(
            <div style={{paddingBottom:6}}>
              {shiftPreviewOpen?(
                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between"}}>
                  <div style={{fontSize:11,color:HD.muted,fontWeight:700}}>📆 全体シフト確認中</div>
                  <button onClick={()=>setShiftPreviewOpen(false)}
                    style={{...hbtn(false),fontSize:10,padding:"4px 12px",borderRadius:6}}>
                    ✕ 閉じる
                  </button>
                </div>
              ):(
                // 名前の一覧はヘッダーではなく画面中央に置く（下の名前選択ブロック）
                <div style={{display:"flex",alignItems:"center",justifyContent:"flex-end"}}>
                  <button onClick={()=>{setShiftPreviewModal(true);setShiftPreviewPwInput("");setShiftPreviewPwError(false);}}
                    style={{...hbtn(false),fontSize:10,padding:"4px 12px",borderRadius:6}}>
                    📆 シフト確認
                  </button>
                </div>
              )}
            </div>
          )}
          {!gmMode&&loginStaff&&(
            <div>
              <div style={{display:"flex",alignItems:"center",gap:8,paddingBottom:8}}>
                <div style={{width:7,height:7,borderRadius:4,background:HD.brand,boxShadow:`0 0 6px ${HD.brand}`}}/>
                <span style={{fontSize:11,color:HD.muted}}>ログイン中：</span>
                <span style={{fontWeight:800,fontSize:13,color:HD.title}}>{loginStaff.name}</span>
                <button onClick={()=>setLoginStaff(null)} style={{...hbtn(false),fontSize:10,padding:"3px 10px"}}>変更</button>
              </div>
              <div style={{display:"flex",gap:3,background:"transparent",borderRadius:8,padding:3,border:`1px solid ${HD.groupBorder}`}}>
                {[["avail","📅 候補日入力"],["shift","📋 自分のシフト"],["full","📆 全体シフト"]].map(([v,l])=>(
                  <button key={v} onClick={()=>setStaffTab(v)}
                    style={{flex:1,padding:"9px 4px",borderRadius:7,border:"none",cursor:"pointer",fontSize:12,fontWeight:700,transition:"all .12s",
                      background:staffTab===v?HD.onBg:"transparent",
                      color:staffTab===v?HD.onText:HD.muted,
                      boxShadow:staffTab===v?`inset 0 -2px 0 ${HD.onUnderline}`:"none"}}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
          )}

          {gmMode&&(
            <div style={{display:"flex",gap:3,marginTop:8,background:"transparent",borderRadius:8,padding:3,border:`1px solid ${HD.groupBorder}`}}>
              {[["slots","① 夜枠設定"],["avail","② 候補日入力"],["result","③ シフト表"]].map(([v,l])=>(
                <button key={v} onClick={()=>setView(v)}
                  style={{flex:1,padding:"9px 4px",borderRadius:7,border:"none",cursor:"pointer",fontSize:11,fontWeight:700,transition:"all .12s",
                    background:view===v?HD.onBg:"transparent",
                    color:view===v?HD.onText:HD.muted,
                    boxShadow:view===v?`inset 0 -2px 0 ${HD.onUnderline}`:"none"}}>
                  {l}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div style={{maxWidth:900,width:"100%",margin:"0 auto",padding:"16px 12px",flex:1,display:"flex",flexDirection:"column"}}>

        {/* ── スタッフ管理パネル */}
        {gmMode&&staffPanelOpen&&(
          <div className="fi" style={{...card,marginBottom:16}}>
            <div style={{fontSize:14,fontWeight:800,fontFamily:serif,color:C.accent,letterSpacing:2,marginBottom:14}}>スタッフ管理</div>
            <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:12,padding:14,background:"rgba(99,102,241,0.04)",borderRadius:7,border:"1px solid rgba(99,102,241,0.1)"}}>
              <input className="inp" placeholder="名前" value={newStaff.name} onChange={e=>setNewStaff(p=>({...p,name:e.target.value}))}
                style={{flex:"1 1 130px",padding:"10px 14px",borderRadius:6,border:"1.5px solid rgba(139,26,26,0.15)",background:"#fdfaf6",color:C.text,fontSize:13}}/>
              <select value={newStaff.grade} onChange={e=>setNewStaff(p=>({...p,grade:e.target.value}))}
                style={{padding:"10px 12px",borderRadius:6,border:"1.5px solid rgba(139,26,26,0.15)",background:"#fff",color:C.text,fontSize:13}}>
                {GRADES.map(g=><option key={g} value={g}>{g}</option>)}
              </select>
              <label style={{display:"flex",alignItems:"center",gap:6,fontSize:12,color:C.muted,cursor:"pointer"}}>
                <input type="checkbox" checked={newStaff.aisaniOK} onChange={e=>setNewStaff(p=>({...p,aisaniOK:e.target.checked}))}/>アイサニOK
              </label>
              <label style={{display:"flex",alignItems:"center",gap:6,fontSize:12,color:C.muted,cursor:"pointer"}}>
                <input type="checkbox" checked={newStaff.kitchenOK} onChange={e=>setNewStaff(p=>({...p,kitchenOK:e.target.checked}))}/>キッチンOK
              </label>
              <input className="inp" placeholder="PW(4桁)" maxLength={4} value={newStaff.password||""}
                onChange={e=>setNewStaff(p=>({...p,password:e.target.value.replace(/\D/g,"").slice(0,4)}))}
                style={{width:80,padding:"10px 10px",borderRadius:6,border:"1.5px solid rgba(139,26,26,0.15)",background:"#fdfaf6",color:C.text,fontSize:13,textAlign:"center",letterSpacing:4}}/>
              <button onClick={addStaff} style={{padding:"10px 20px",borderRadius:6,border:"none",background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",color:"#fff",cursor:"pointer",fontSize:13,fontWeight:800,boxShadow:"0 4px 14px rgba(139,26,26,0.3)"}}>追加</button>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:6}}>
              {staff.map(s=>(
                <div key={s.id} style={{display:"flex",alignItems:"center",gap:8,padding:"10px 14px",background:"#fdfaf6",borderRadius:7,border:"1px solid rgba(139,26,26,0.08)",flexWrap:"wrap"}}>
                  <span style={{flex:1,fontWeight:700,fontSize:13,minWidth:80}}>{s.name}</span>
                  <span style={{fontSize:10,padding:"3px 10px",borderRadius:6,fontWeight:700,background:GRADE_COLOR[s.grade]+"22",color:GRADE_COLOR[s.grade],border:`1px solid ${GRADE_COLOR[s.grade]}40`}}>{s.grade}</span>
                  <div style={{display:"flex",gap:3}}>
                    {GRADES.map(g=>(
                      <button key={g} onClick={()=>updateStaff(staff.map(x=>x.id===s.id?{...x,grade:g}:x))}
                        style={{...btn(s.grade===g,GRADE_COLOR[g]),fontSize:10,padding:"3px 8px",borderRadius:6}}>{g}</button>
                    ))}
                  </div>
                  <label style={{display:"flex",alignItems:"center",gap:4,fontSize:11,color:s.aisaniOK?C.accent:C.muted,cursor:"pointer"}}>
                    <input type="checkbox" checked={!!s.aisaniOK} onChange={e=>updateStaff(staff.map(x=>x.id===s.id?{...x,aisaniOK:e.target.checked}:x))}/>アイサニ
                  </label>
                  <label style={{display:"flex",alignItems:"center",gap:4,fontSize:11,color:s.kitchenOK?"#276749":C.muted,cursor:"pointer"}}>
                    <input type="checkbox" checked={!!s.kitchenOK} onChange={e=>updateStaff(staff.map(x=>x.id===s.id?{...x,kitchenOK:e.target.checked}:x))}/>キッチン
                  </label>
                  {s.grade==='J'&&(
                    <label style={{display:"flex",alignItems:"center",gap:4,fontSize:11,color:s.showClover!==false?"#22c55e":C.muted,cursor:"pointer"}}>
                      <input type="checkbox" checked={s.showClover!==false} onChange={e=>updateStaff(staff.map(x=>x.id===s.id?{...x,showClover:e.target.checked}:x))}/>🍀表示
                    </label>
                  )}
                  <div style={{display:"flex",alignItems:"center",gap:4}}>
                    <span style={{fontSize:11,color:(s.lateAbsentCount||0)>0?"#ef4444":C.muted}}>大幅遅刻・当日欠勤</span>
                    <select value={s.lateAbsentCount||0}
                      onChange={e=>updateStaff(staff.map(x=>x.id===s.id?{...x,lateAbsentCount:Number(e.target.value)}:x))}
                      style={{padding:"3px 6px",borderRadius:5,border:"1.5px solid rgba(139,26,26,0.15)",background:(s.lateAbsentCount||0)>0?"#fff1f1":"#fff",color:C.text,fontSize:12,fontWeight:700}}>
                      {Array.from({length:11},(_,i)=>i).map(n=><option key={n} value={n}>{n}</option>)}
                    </select>
                  </div>
                  <div style={{display:"flex",alignItems:"center",gap:4}}>
                    <span style={{fontSize:10,color:C.muted}}>🔒</span>
                    <input className="inp" type="text" inputMode="numeric" maxLength={4} value={s.password||""}
                      onChange={e=>updateStaff(staff.map(x=>x.id===s.id?{...x,password:e.target.value.replace(/\D/g,"").slice(0,4)}:x))}
                      placeholder="PW" title="4桁パスワード（空欄=なし）"
                      style={{width:56,padding:"4px 6px",borderRadius:5,border:"1.5px solid rgba(139,26,26,0.15)",background:"#fff",color:C.text,fontSize:13,textAlign:"center",letterSpacing:3}}/>
                  </div>
                  <button onClick={()=>updateStaff(staff.filter(x=>x.id!==s.id))}
                    style={{padding:"4px 10px",borderRadius:6,border:"1px solid rgba(239,68,68,0.3)",background:"rgba(239,68,68,0.05)",color:"#ef4444",cursor:"pointer",fontSize:11,fontWeight:700}}>削除</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── ① 夜枠設定 */}
        {gmMode&&view==="slots"&&(
          <div className="fi">
            <div style={{...card,marginBottom:14}}>
              <div style={{fontSize:14,fontWeight:800,fontFamily:serif,color:C.accent,marginBottom:4}}>日ごとの夜・アイサニ枠を設定</div>
              <div style={{fontSize:11,color:C.muted,marginBottom:12}}>夜枠（複数可）とアイサニ（ヘルプ）を日ごとに設定</div>
              <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                {NIGHT_TIMES.map(t=>(
                  <span key={t} style={{fontSize:10,display:"flex",alignItems:"center",gap:5,padding:"3px 10px",borderRadius:6,background:NIGHT_TC[t]+"14",border:`1px solid ${NIGHT_TC[t]}30`}}>
                    <span style={{width:6,height:6,borderRadius:3,background:NIGHT_TC[t],display:"inline-block"}}/>
                    <span style={{color:NIGHT_TC[t],fontWeight:700}}>{t}</span>
                  </span>
                ))}
                <span style={{fontSize:10,display:"flex",alignItems:"center",gap:5,padding:"3px 10px",borderRadius:6,background:"rgba(139,26,26,0.08)",border:"1px solid rgba(139,26,26,0.2)"}}>
                  <span style={{width:6,height:6,borderRadius:3,background:C.accent,display:"inline-block"}}/>
                  <span style={{color:C.accent,fontWeight:700}}>アイサニ</span>
                </span>
              </div>
            </div>

            <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:3,marginBottom:12}}>
              {DOW_JP.map((d,i)=>(
                <div key={i} style={{textAlign:"center",fontSize:10,padding:"6px 0",fontWeight:800,color:i===0?"#c0392b":i===6?"#1b2a5e":C.muted}}>{d}</div>
              ))}
              {Array(firstDow).fill(null).map((_,i)=><div key={`e${i}`}/>)}
              {Array(days).fill(null).map((_,i)=>{
                const d=i+1,dow=getDow(year,month,d),hol=isHol(year,month,d);
                const closed=isClosed(year,month,d);
                const manualClosed=dayTypeConfig[d]==="closed";
                const morningClosed=dayTypeConfig[d]==="morning_closed";
                const slots=nightSlotConfig[d]||[];
                const aiOn=aisaniConfig[d]?.enabled;
                const kitOn=kitchenConfig[d]?.enabled;
                const allClosed=closed||manualClosed;
                const active=slots.length>0||aiOn||kitOn||morningClosed;
                return(
                  <div key={d} style={{borderRadius:7,padding:"5px 3px",transition:"all .2s",
                    background:allClosed?(aiOn?"rgba(139,26,26,0.05)":"rgba(245,240,235,0.5)"):morningClosed?"rgba(251,146,60,0.06)":active?"rgba(139,26,26,0.05)":surfaceBg,
                    border:`1px solid ${allClosed?(aiOn?"rgba(139,26,26,0.25)":"rgba(139,26,26,0.06)"):morningClosed?"rgba(251,146,60,0.4)":active?"rgba(139,26,26,0.25)":hol?"rgba(184,134,11,0.2)":dow===0?"rgba(192,57,43,0.18)":dow===6?"rgba(27,42,94,0.15)":"rgba(139,26,26,0.08)"}`,
                    minHeight:80,opacity:allClosed&&!aiOn?0.35:1,
                    boxShadow:active||aiOn?"0 2px 10px rgba(139,26,26,0.1)":"0 1px 4px rgba(0,0,0,0.04)"}}>
                    <div style={{textAlign:"center",fontSize:11,fontWeight:800,marginBottom:3,
                      color:allClosed?"#b0a090":morningClosed?"#ea580c":hol?"#b8860b":dow===0?"#c0392b":dow===6?"#1b2a5e":C.text}}>
                      {d}{hol?"🎌":""}{allClosed?"🔒":""}
                    </div>
                    {!allClosed&&morningClosed&&(
                      <div style={{textAlign:"center",fontSize:7,fontWeight:800,color:"#ea580c",marginBottom:3,padding:"1px 4px",background:"rgba(251,146,60,0.12)",borderRadius:4}}>朝営業休み</div>
                    )}
                    {!allClosed&&!morningClosed&&(
                      <div style={{display:"flex",flexWrap:"wrap",gap:2,justifyContent:"center",marginBottom:3}}>
                        {NIGHT_TIMES.map(t=>{
                          const on=slots.includes(t);
                          return(
                            <button key={t} onClick={()=>toggleNightSlot(d,t)}
                              style={{padding:"2px 3px",borderRadius:5,border:"none",cursor:"pointer",fontSize:7,fontWeight:800,
                                background:on?NIGHT_TC[t]:"rgba(139,26,26,0.07)",color:on?"#fff":"#8c7b6b",
                                transition:"all .15s"}}>
                              {t}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {!allClosed&&morningClosed&&(
                      <div style={{display:"flex",flexWrap:"wrap",gap:2,justifyContent:"center",marginBottom:3}}>
                        {NIGHT_TIMES.map(t=>{
                          const on=slots.includes(t);
                          return(
                            <button key={t} onClick={()=>toggleNightSlot(d,t)}
                              style={{padding:"2px 3px",borderRadius:5,border:"none",cursor:"pointer",fontSize:7,fontWeight:800,
                                background:on?NIGHT_TC[t]:"rgba(139,26,26,0.07)",color:on?"#fff":"#8c7b6b",
                                transition:"all .15s"}}>
                              {t}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div style={{display:"flex",gap:2,justifyContent:"center",marginBottom:2}}>
                      <button onClick={()=>toggleAisani(d)}
                        style={{padding:"2px 5px",borderRadius:5,border:"none",cursor:"pointer",fontSize:7,fontWeight:800,
                          background:aiOn?"#8b1a1a":"rgba(139,26,26,0.07)",color:aiOn?"#fff":"#8c7b6b",
                          transition:"all .15s"}}>
                        アイサニ
                      </button>
                      {!allClosed&&(
                        <button onClick={()=>toggleKitchen(d)}
                          style={{padding:"2px 5px",borderRadius:5,border:"none",cursor:"pointer",fontSize:7,fontWeight:800,
                            background:kitOn?"#276749":"rgba(39,103,73,0.08)",color:kitOn?"#fff":"#8c7b6b",
                            transition:"all .15s"}}>
                          キッチン
                        </button>
                      )}
                    </div>
                    {!closed&&(
                      <div style={{display:"flex",gap:2,justifyContent:"center"}}>
                        <button onClick={()=>toggleDayType(d,"morning_closed")}
                          style={{padding:"2px 4px",borderRadius:5,border:"none",cursor:"pointer",fontSize:7,fontWeight:800,
                            background:morningClosed?"#ea580c":"rgba(234,88,12,0.08)",color:morningClosed?"#fff":"#ea580c",
                            transition:"all .15s"}}>
                          朝休
                        </button>
                        <button onClick={()=>toggleDayType(d,"closed")}
                          style={{padding:"2px 4px",borderRadius:5,border:"none",cursor:"pointer",fontSize:7,fontWeight:800,
                            background:manualClosed?"#64748b":"rgba(100,116,139,0.1)",color:manualClosed?"#fff":"#64748b",
                            transition:"all .15s"}}>
                          休業
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div style={{...card,marginBottom:14}}>
              <div style={{fontSize:11,color:C.muted,marginBottom:8,fontWeight:600}}>一括設定</div>
              <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                {NIGHT_TIMES.map(t=>(
                  <button key={t} onClick={()=>{
                    const next={...nightSlotConfig};
                    for(let d=1;d<=days;d++){
                      if(isClosed(year,month,d))continue;
                      const cur=next[d]||[];
                      next[d]=cur.includes(t)?cur.filter(x=>x!==t):[...cur,t].sort();
                    }
                    updateNightSlot(next);
                  }} style={{fontSize:10,padding:"6px 12px",borderRadius:6,border:`1px solid ${NIGHT_TC[t]}40`,background:NIGHT_TC[t]+"12",color:NIGHT_TC[t],cursor:"pointer",fontWeight:700}}>
                    {t} 全日切替
                  </button>
                ))}
                <button onClick={()=>updateNightSlot({})} style={{...btn(false),fontSize:10,padding:"6px 14px"}}>全クリア</button>
              </div>
            </div>

            <button onClick={()=>setView("avail")} style={{width:"100%",padding:"15px",borderRadius:8,border:"none",cursor:"pointer",fontSize:14,fontWeight:800,fontFamily:serif,background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",color:"#fff",boxShadow:"0 6px 22px rgba(139,26,26,0.3)"}}>
              次へ：候補日入力 →
            </button>
          </div>
        )}

        {/* ── ② 候補日入力 */}
        {(gmMode?view==="avail":(!gmMode&&loginStaff&&staffTab==="avail"))&&(
          <div className="fi">
            {gmMode&&(
              <div style={{display:"flex",gap:5,flexWrap:"wrap",marginBottom:14}}>
                {staff.map(s=>{
                  const isSelected=(selectedStaffTab===s.id)||(selectedStaffTab===null&&s.id===staff[0]?.id);
                  const hasAvail=Object.values(avail[s.id]||{}).some(Boolean);
                  return(
                    <button key={s.id} onClick={()=>setSelectedStaffTab(s.id)}
                      style={{...btn(isSelected,GRADE_COLOR[s.grade]),fontSize:12,padding:"7px 16px",borderRadius:6,
                        color:isSelected?"#fff":hasAvail?C.muted:"#ef4444",
                        border:isSelected?"none":hasAvail?`1px solid ${GRADE_COLOR[s.grade]}30`:"1px solid #ef444440",
                      }}>
                      {s.name}
                    </button>
                  );
                })}
              </div>
            )}

            {availViewStaff&&(()=>{
              const sid=availViewStaff.id;
              const a=avail[sid]||{};
              const isJ=isJunior(availViewStaff.grade);
              return(
                <div>
                  <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12,flexWrap:"wrap"}}>
                    <span style={{fontWeight:800,fontFamily:serif,fontSize:16}}>{availViewStaff.name}</span>
                    {gmMode&&<span style={{fontSize:10,padding:"3px 10px",borderRadius:6,fontWeight:700,background:GRADE_COLOR[availViewStaff.grade]+"20",color:GRADE_COLOR[availViewStaff.grade],border:`1px solid ${GRADE_COLOR[availViewStaff.grade]}40`}}>{availViewStaff.grade}</span>}
                    {isJ&&<span style={{fontSize:10,color:"#f87171",background:"rgba(248,113,113,0.08)",borderRadius:6,padding:"3px 10px",border:"1px solid rgba(248,113,113,0.2)"}}>金土日祝の夜は原則NG</span>}
                  </div>
                  <div style={{overflowX:"auto",overflowY:"auto",maxHeight:"58vh",borderRadius:8,border:"1px solid rgba(139,26,26,0.1)"}}>
                    <table style={{borderCollapse:"collapse",width:"100%",minWidth:540,background:"transparent"}}>
                      <thead>
                        <tr>
                          <th className="sth" style={{fontSize:10,color:C.muted,fontWeight:600,padding:"9px 4px",textAlign:"center",width:30,background:solidBg,position:"sticky",left:0,zIndex:6}}>日</th>
                          <th className="sth" style={{fontSize:10,color:C.muted,fontWeight:600,width:22,textAlign:"center",background:solidBg,position:"sticky",left:30,zIndex:6}}>曜</th>
                          <th className="sth" style={{fontSize:10,color:"#b07d12",fontWeight:700,padding:"9px 8px",textAlign:"center",background:solidBg}}>朝<br/><span style={{fontSize:8,opacity:.6}}>7:00〜</span></th>
                          <th className="sth" style={{fontSize:10,color:"#276749",fontWeight:700,padding:"9px 8px",textAlign:"center",background:solidBg}}>朝仕込<br/><span style={{fontSize:8,opacity:.6}}>8:30〜</span></th>
                          <th className="sth" style={{fontSize:10,color:"#5b7fa6",fontWeight:700,padding:"9px 4px",textAlign:"center",background:solidBg}}>仕込み</th>
                          {NIGHT_TIMES.map(t=>(
                            <th key={t} className="sth" style={{fontSize:10,color:NIGHT_TC[t],fontWeight:700,padding:"9px 4px",textAlign:"center",background:solidBg}}>
                              {t}〜<br/><span style={{fontSize:8,opacity:.6}}>夜</span>
                            </th>
                          ))}
                          {availViewStaff.aisaniOK&&(
                            <th className="sth" style={{fontSize:10,color:C.accent,fontWeight:700,padding:"9px 4px",textAlign:"center",background:solidBg}}>
                              アイサニ<br/><span style={{fontSize:8,opacity:.6}}>ヘルプ</span>
                            </th>
                          )}
                          {availViewStaff.kitchenOK&&(
                            <th className="sth" style={{fontSize:10,color:"#276749",fontWeight:700,padding:"9px 4px",textAlign:"center",background:solidBg}}>
                              キッチン
                            </th>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {Array.from({length:days},(_,i)=>i+1).map(d=>{
                          const dow=getDow(year,month,d),hol=isHol(year,month,d);
                          const closed=isClosed(year,month,d);
                          const manualClosed=dayTypeConfig[d]==="closed";
                          const morningClosed=dayTypeConfig[d]==="morning_closed";
                          const allClosed=closed||manualClosed;
                          const slots=nightSlotConfig[d]||[];
                          // 通常セルは和柄が透けるよう色を敷かない。曜日等の色味は半透明のまま重ねる
                          const rowBg=allClosed?"rgba(245,240,235,0.55)":morningClosed?"rgba(251,146,60,0.04)":hol?"rgba(184,134,11,0.04)":dow===0?"rgba(192,57,43,0.03)":dow===6?"rgba(27,42,94,0.03)":"transparent";
                          // 日/曜列は横スクロール時に固定されるため、同じ色味を不透明な下地の上に重ねる
                          const stickyBg=`linear-gradient(${rowBg},${rowBg}), ${solidBg}`;
                          return(
                            <tr key={d} className="avail-row" style={{borderBottom:"1px solid rgba(139,26,26,0.06)"}}>
                              <td style={{background:stickyBg,textAlign:"center",fontSize:12,fontWeight:800,padding:"5px 2px",opacity:allClosed?0.4:1,position:"sticky",left:0,zIndex:2,
                                color:allClosed?"#b0a090":morningClosed?"#ea580c":hol?"#b8860b":dow===0?"#c0392b":dow===6?"#1b2a5e":C.text}}>
                                {d}{hol?"🎌":""}{allClosed?"🔒":morningClosed?"☀":""}
                              </td>
                              <td style={{background:stickyBg,textAlign:"center",fontSize:10,opacity:allClosed?0.4:1,color:allClosed?"#b0a090":C.muted,position:"sticky",left:30,zIndex:2}}>{DOW_JP[dow]}</td>
                              {allClosed?(
                                <>
                                  <td colSpan={3+NIGHT_TIMES.length} style={{background:rowBg,textAlign:"center",fontSize:10,color:"#b0a090",padding:"6px",opacity:0.4}}>{manualClosed?"休業日":"定休日"}</td>
                                  {availViewStaff.aisaniOK&&(
                                    <td style={{background:rowBg,textAlign:"center",padding:"3px 3px"}}>
                                      {aisaniConfig[d]?.enabled?(
                                        <button onClick={()=>toggleAvail(sid,`${d}_aisani`)}
                                          style={{width:34,height:28,borderRadius:5,border:!!a[`${d}_aisani`]?"none":`1px solid ${C.accent}90`,cursor:"pointer",fontSize:13,fontWeight:800,transition:"all .15s",
                                            background:!!a[`${d}_aisani`]?C.accent:"rgba(139,26,26,0.03)",
                                            color:!!a[`${d}_aisani`]?"#fff":C.accent+"99",
                                            boxShadow:!!a[`${d}_aisani`]?`0 2px 8px ${C.accent}44`:"none"}}>
                                          {!!a[`${d}_aisani`]?"✓":""}
                                        </button>
                                      ):(
                                        <div style={{width:34,height:28,borderRadius:5,background:"rgba(139,26,26,0.02)",margin:"0 auto",display:"flex",alignItems:"center",justifyContent:"center"}}>
                                          <span style={{fontSize:9,color:"rgba(139,26,26,0.15)"}}>—</span>
                                        </div>
                                      )}
                                    </td>
                                  )}
                                  {availViewStaff.kitchenOK&&(
                                    <td style={{background:rowBg,textAlign:"center",padding:"3px 3px"}}>
                                      <div style={{width:34,height:28,borderRadius:5,background:"rgba(139,26,26,0.02)",margin:"0 auto",display:"flex",alignItems:"center",justifyContent:"center"}}>
                                        <span style={{fontSize:9,color:"rgba(139,26,26,0.15)"}}>—</span>
                                      </div>
                                    </td>
                                  )}
                                </>
                              ):(
                                <>
                                  {(()=>{
                                    const prepOn=!!a[`${d}_prep`];
                                    const morningOn=!!a[`${d}_morning`];
                                    const shimikomiOn=!!a[`${d}_shimikomi`];
                                    return MORNING_TYPES.map(type=>{
                                      const on=!!a[`${d}_${type}`];
                                      const mcLocked=morningClosed&&(type==="morning"||type==="prep");
                                      const locked=mcLocked||(type==="prep"?(morningOn||shimikomiOn)&&!on:prepOn&&!on);
                                      const col=type==="morning"?"#b07d12":type==="prep"?"#276749":"#5b7fa6";
                                      return(
                                        <td key={type} style={{background:rowBg,textAlign:"center",padding:"3px 5px"}}>
                                          <button onClick={()=>!locked&&toggleMorningTypeAvail(sid,d,type)}
                                            style={{width:34,height:28,borderRadius:5,
                                              border:on?"none":`1px solid ${col}90`,
                                              cursor:locked?"not-allowed":"pointer",fontSize:13,fontWeight:800,
                                              background:on?col:"rgba(139,26,26,0.03)",
                                              color:on?"#fff":col+"99",
                                              boxShadow:on?`0 2px 8px ${col}44`:"none",
                                              transition:"all .15s",opacity:locked?0.22:1}}>
                                            {on?"✓":""}
                                          </button>
                                        </td>
                                      );
                                    });
                                  })()}
                                  {NIGHT_TIMES.map(t=>{
                                    const key=`${d}_night_${t}`;
                                    const slotExists=slots.includes(t);
                                    const on=!!a[key]&&slotExists;
                                    const otherOn=slots.some(ot=>ot!==t&&!!a[`${d}_night_${ot}`]);
                                    const dis=!on&&otherOn;
                                    return(
                                      <td key={t} style={{background:rowBg,textAlign:"center",padding:"3px 3px"}}>
                                        {slotExists?(
                                          <button onClick={()=>!dis&&toggleNightAvail(sid,d,t)}
                                            style={{width:34,height:28,borderRadius:5,border:on?"none":`1px solid ${NIGHT_TC[t]}90`,cursor:dis?"not-allowed":"pointer",
                                              fontSize:13,fontWeight:800,transition:"all .15s",
                                              background:on?NIGHT_TC[t]:dis?"rgba(139,26,26,0.02)":"rgba(139,26,26,0.03)",
                                              color:on?"#fff":dis?"rgba(0,0,0,0.1)":NIGHT_TC[t]+"99",
                                              boxShadow:on?`0 2px 8px ${NIGHT_TC[t]}55`:"none",opacity:dis?0.3:1}}>
                                            {on?"✓":""}
                                          </button>
                                        ):(
                                          <div style={{width:34,height:28,borderRadius:5,background:"rgba(139,26,26,0.02)",margin:"0 auto",display:"flex",alignItems:"center",justifyContent:"center"}}>
                                            <span style={{fontSize:9,color:"rgba(139,26,26,0.15)"}}>—</span>
                                          </div>
                                        )}
                                      </td>
                                    );
                                  })}
                                  {availViewStaff.aisaniOK&&(
                                    <td style={{background:rowBg,textAlign:"center",padding:"3px 3px"}}>
                                      {aisaniConfig[d]?.enabled?(
                                        <button onClick={()=>toggleAvail(sid,`${d}_aisani`)}
                                          style={{width:34,height:28,borderRadius:5,border:!!a[`${d}_aisani`]?"none":`1px solid ${C.accent}90`,cursor:"pointer",fontSize:13,fontWeight:800,transition:"all .15s",
                                            background:!!a[`${d}_aisani`]?C.accent:"rgba(139,26,26,0.03)",
                                            color:!!a[`${d}_aisani`]?"#fff":C.accent+"99",
                                            boxShadow:!!a[`${d}_aisani`]?`0 2px 8px ${C.accent}44`:"none"}}>
                                          {!!a[`${d}_aisani`]?"✓":""}
                                        </button>
                                      ):(
                                        <div style={{width:34,height:28,borderRadius:5,background:"rgba(139,26,26,0.02)",margin:"0 auto",display:"flex",alignItems:"center",justifyContent:"center"}}>
                                          <span style={{fontSize:9,color:"rgba(139,26,26,0.15)"}}>—</span>
                                        </div>
                                      )}
                                    </td>
                                  )}
                                  {availViewStaff.kitchenOK&&(
                                    <td style={{background:rowBg,textAlign:"center",padding:"3px 3px"}}>
                                      {kitchenConfig[d]?.enabled?(
                                        <button onClick={()=>toggleAvail(sid,`${d}_kitchen`)}
                                          style={{width:34,height:28,borderRadius:5,border:!!a[`${d}_kitchen`]?"none":"1px solid #27674990",cursor:"pointer",fontSize:13,fontWeight:800,transition:"all .15s",
                                            background:!!a[`${d}_kitchen`]?"#276749":"rgba(39,103,73,0.04)",
                                            color:!!a[`${d}_kitchen`]?"#fff":"#27674999",
                                            boxShadow:!!a[`${d}_kitchen`]?"0 2px 8px #27674944":"none"}}>
                                          {!!a[`${d}_kitchen`]?"✓":""}
                                        </button>
                                      ):(
                                        <div style={{width:34,height:28,borderRadius:5,background:"rgba(39,103,73,0.02)",margin:"0 auto",display:"flex",alignItems:"center",justifyContent:"center"}}>
                                          <span style={{fontSize:9,color:"rgba(39,103,73,0.15)"}}>—</span>
                                        </div>
                                      )}
                                    </td>
                                  )}
                                </>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div style={{marginTop:8,fontSize:10,color:C.muted,opacity:.5}}>— は枠未設定 ／ 夜は1日1枠のみ選択可</div>
                </div>
              );
            })()}

            {gmMode&&(
              <button onClick={handleGenerate} disabled={generating}
                style={{width:"100%",marginTop:20,padding:"16px",borderRadius:8,border:"none",cursor:generating?"not-allowed":"pointer",
                  fontSize:15,fontWeight:800,fontFamily:serif,transition:"all .3s",
                  background:generating?"#f5f0eb":"linear-gradient(135deg,#5c0f0f,#8b1a1a)",
                  color:generating?"#b0a090":"#fff",boxShadow:generating?"none":"0 6px 22px rgba(139,26,26,0.3)"}}>
                {generating?"⏳ 生成中...":"✨ シフトを自動生成する"}
              </button>
            )}
            {!gmMode&&loginStaff&&(
              <div style={{marginTop:14,padding:"13px 16px",borderRadius:7,background:"rgba(139,26,26,0.04)",border:"1px solid rgba(139,26,26,0.15)",fontSize:12,color:C.accent,textAlign:"center",display:"flex",alignItems:"center",justifyContent:"center",gap:8}}>
                <div style={{width:7,height:7,borderRadius:4,background:C.accent}}/>
                入力内容は自動で保存されます
              </div>
            )}
          </div>
        )}

        {/* ── スタッフ 自分のシフト表示 */}
        {!gmMode&&loginStaff&&staffTab==="shift"&&(()=>{
          const shiftNavHeader=(
            <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:10,marginTop:16,marginBottom:4}}>
              <button onClick={staffShiftViewPrev} style={{...btn(false),padding:"4px 14px",fontSize:16,borderRadius:6}}>‹</button>
              <span style={{fontWeight:800,fontFamily:serif,fontSize:16}}>{staffShiftViewY}年{staffShiftViewM+1}月</span>
              <button onClick={staffShiftViewNext} style={{...btn(false),padding:"4px 14px",fontSize:16,borderRadius:6}}>›</button>
            </div>
          );
          if(!staffViewCS) return(
            <>{shiftNavHeader}
            <div style={{...card,marginTop:8,textAlign:"center",padding:"48px 20px"}}>
              <div style={{fontSize:36,marginBottom:14}}>📋</div>
              <div style={{fontSize:14,color:C.muted}}>シフトが公開されていません</div>
              <div style={{fontSize:11,color:C.muted,marginTop:6,opacity:.7}}>管理者がシフトを公開すると表示されます</div>
            </div></>
          );
          const sid=loginStaff.id;
          const csYear=staffViewCS.year;
          const csMonth=staffViewCS.month;
          const myDays=[];
          const csdays=daysIn(csYear,csMonth);
          for(let d=1;d<=csdays;d++){
            const day=staffViewCS.shifts[d];
            if(!day) continue;
            const nightEntries=Object.entries(day.night||{});
            const extraMorningEntries=nightEntries.filter(([t])=>!NIGHT_ORDER.includes(t)&&extraSlotCategory(t)==='morning');
            const extraPrepEntries=nightEntries.filter(([t])=>!NIGHT_ORDER.includes(t)&&extraSlotCategory(t)==='prep');
            const extraNightEntries=nightEntries.filter(([t])=>!NIGHT_ORDER.includes(t)&&extraSlotCategory(t)==='night');
            const inMorning=day.morning?.includes(sid)||day.morning?.includes(Number(sid))||extraMorningEntries.some(([,id])=>id===sid||Number(id)===sid);
            const inPrep=day.prep?.includes(sid)||day.prep?.includes(Number(sid))||extraPrepEntries.some(([,id])=>id===sid||Number(id)===sid);
            const inNight=NIGHT_ORDER.some(t=>day.night?.[t]===sid||Number(day.night?.[t])===sid)||extraNightEntries.some(([,id])=>id===sid||Number(id)===sid);
            const inAisani=day.aisani===sid||Number(day.aisani)===sid;
            const inKitchen=day.kitchen===sid||Number(day.kitchen)===sid;
            if(!inMorning&&!inPrep&&!inNight&&!inAisani&&!inKitchen) continue;
            // 🌟計算
            const myMP=(day.morning||[]).map(id=>staffMap[id]||staffMap[Number(id)]).filter(Boolean);
            const myMAT=myMP.length?myMP.reduce((b,s)=>GRADE_SORT[s.grade]<GRADE_SORT[b.grade]?s:b):null;
            const myMOv=(starOverrides[d]||{}).morning;
            const myMStar=myMOv==="none"?null:(myMOv??myMAT?.id??null);
            let myNStar=null;
            for(const nt of NIGHT_ORDER){const pid=day.night?.[nt];if(!pid)continue;const ps=staffMap[pid]||staffMap[Number(pid)];if(ps?.grade!=='J'){myNStar=pid;break;}}
            const myNOv=(starOverrides[d]||{}).night;
            if(myNOv==="none")myNStar=null;else if(myNOv)myNStar=myNOv;
            const kimonoDay=isKimonoDay(csYear,csMonth,d);
            const myKimono=kimonoOverrides[d]||{};
            const isKimonoId=id=>kimonoDay&&!!(myKimono[id]||myKimono[Number(id)]);
            const groups=[];
            const byTimeEntry=(a,b)=>byTimeStr(a[0],b[0]);
            if(inMorning||inPrep){
              const morningMembers=[];
              (day.morning||[]).forEach(id=>{const s=staffMap[id]||staffMap[Number(id)];if(s) morningMembers.push({person:s,time:"朝（7:00〜11:00）",isStar:(id===myMStar||Number(id)===myMStar),isJ:s.grade==='J'&&s.showClover!==false,isKimono:isKimonoId(id)});});
              [...extraMorningEntries].sort(byTimeEntry).forEach(([t,id])=>{const s=staffMap[id]||staffMap[Number(id)];const meta=(day.nightMeta||{})[t];if(s) morningMembers.push({person:s,time:`追加 ${slotTimeRange(t,meta)}${slotNameTag(meta)}`,isStar:false,isJ:s.grade==='J'&&s.showClover!==false,isKimono:isKimonoId(id)});});
              (day.prep||[]).forEach(id=>{const s=staffMap[id]||staffMap[Number(id)];if(s) morningMembers.push({person:s,time:"朝仕込み（8:30〜16:00）",isStar:false,isJ:s.grade==='J'&&s.showClover!==false,isKimono:isKimonoId(id)});});
              [...extraPrepEntries].sort(byTimeEntry).forEach(([t,id])=>{const s=staffMap[id]||staffMap[Number(id)];const meta=(day.nightMeta||{})[t];if(s) morningMembers.push({person:s,time:`追加 ${slotTimeRange(t,meta)}${slotNameTag(meta)}`,isStar:false,isJ:s.grade==='J'&&s.showClover!==false,isKimono:isKimonoId(id)});});
              groups.push({label:"朝・朝仕込み",color:"#f97316",night:true,members:morningMembers});
            }
            if(inNight){
              const nightMembers=[];
              NIGHT_ORDER.forEach(t=>{const id=day.night[t];if(id!=null){const s=staffMap[id]||staffMap[Number(id)];if(s) nightMembers.push({person:s,time:t,isStar:(id===myNStar||Number(id)===myNStar),isJ:s.grade==='J'&&s.showClover!==false,isKimono:isKimonoId(id)});}});
              // カスタム夜枠（17時以降）も含める
              [...extraNightEntries].sort(byTimeEntry).forEach(([t,id])=>{const s=staffMap[id]||staffMap[Number(id)];const meta=(day.nightMeta||{})[t];if(s) nightMembers.push({person:s,time:`${slotDisplayTime(t)}${meta?.end?`〜${meta.end}`:''}${slotNameTag(meta)}`,isStar:false,isJ:s.grade==='J'&&s.showClover!==false,isKimono:isKimonoId(id)});});
              groups.push({label:"夜",color:"#3b82f6",night:true,members:nightMembers});
            }
            if(inAisani){const s=staffMap[day.aisani]||staffMap[Number(day.aisani)];groups.push({label:"アイサニ",color:"#10b981",members:s?[s]:[]});}
            if(inKitchen){const s=staffMap[day.kitchen]||staffMap[Number(day.kitchen)];groups.push({label:"キッチン",color:"#276749",members:s?[s]:[]});}
            myDays.push({d,dow:getDow(csYear,csMonth,d),groups});
          }
          return(
            <>{shiftNavHeader}
            <div style={{...card,marginTop:8}}>
              <div style={{fontWeight:800,fontFamily:serif,fontSize:14,color:"#276749",marginBottom:12}}>
                📋 {csYear}年{csMonth+1}月 自分のシフト
              </div>
              {myDays.length===0?(
                <div style={{textAlign:"center",color:C.muted,fontSize:13,padding:"20px 0"}}>シフトが割り当てられていません</div>
              ):(
                <div style={{display:"flex",flexDirection:"column",gap:10}}>
                  {myDays.map(({d,dow,groups})=>(
                    <div key={d} style={{borderRadius:7,background:surfaceBg2,border:"1px solid rgba(39,103,73,0.12)",overflow:"hidden"}}>
                      <div style={{padding:"8px 14px",background:"rgba(39,103,73,0.06)",borderBottom:"1px solid rgba(39,103,73,0.1)",fontWeight:800,fontFamily:serif,fontSize:14,color:dow===0?"#c0392b":dow===6?"#1b2a5e":C.text}}>
                        {d}日<span style={{fontSize:11,marginLeft:4,fontWeight:600,color:C.muted}}>({DOW_JP[dow]})</span>
                      </div>
                      <div style={{padding:"10px 14px",display:"flex",flexDirection:"column",gap:10}}>
                        {groups.map((g,gi)=>(
                          <div key={gi}>
                            <div style={{fontSize:10,fontWeight:700,color:g.color,marginBottom:5,letterSpacing:.5}}>{g.label}</div>
                            <div style={{display:"flex",flexWrap:"wrap",gap:5}}>
                              {g.night
                                ? g.members.map(({person,time,isStar,isJ,isKimono},i)=>(
                                    <span key={i} style={{fontSize:12,fontWeight:700,padding:"4px 11px",borderRadius:6,
                                      background:(person.id===sid||Number(person.id)===sid)?g.color:"rgba(59,130,246,0.08)",
                                      color:(person.id===sid||Number(person.id)===sid)?"#fff":C.text,
                                      border:`1px solid ${g.color}${(person.id===sid||Number(person.id)===sid)?"":"30"}`}}>
                                      {time} {isStar?'🌟':''}{isKimono?'👘':''}{isJ?'🍀':''}{person.name}
                                    </span>
                                  ))
                                : g.members.map((person,i)=>(
                                    <span key={i} style={{fontSize:12,fontWeight:700,padding:"4px 11px",borderRadius:6,
                                      background:(person.id===sid||Number(person.id)===sid)?g.color:"rgba(0,0,0,0.04)",
                                      color:(person.id===sid||Number(person.id)===sid)?"#fff":C.text,
                                      border:`1px solid ${g.color}${(person.id===sid||Number(person.id)===sid)?"":"20"}`}}>
                                      {person.grade==='J'&&person.showClover!==false?'🍀':''}{person.name}
                                    </span>
                                  ))
                              }
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            </>
          );
        })()}

        {/* ── スタッフ 全体シフト表示 */}
        {!gmMode&&loginStaff&&staffTab==="full"&&(()=>{
          const shiftNavHeader=(
            <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:10,marginTop:16,marginBottom:4}}>
              <button onClick={staffShiftViewPrev} style={{...btn(false),padding:"4px 14px",fontSize:16,borderRadius:6}}>‹</button>
              <span style={{fontWeight:800,fontFamily:serif,fontSize:16}}>{staffShiftViewY}年{staffShiftViewM+1}月</span>
              <button onClick={staffShiftViewNext} style={{...btn(false),padding:"4px 14px",fontSize:16,borderRadius:6}}>›</button>
            </div>
          );
          if(!staffViewCS) return(
            <>{shiftNavHeader}
            <div style={{...card,marginTop:8,textAlign:"center",padding:"48px 20px"}}>
              <div style={{fontSize:36,marginBottom:14}}>📆</div>
              <div style={{fontSize:14,color:C.muted}}>シフトが公開されていません</div>
              <div style={{fontSize:11,color:C.muted,marginTop:6,opacity:.7}}>管理者がシフトを公開すると表示されます</div>
            </div></>
          );
          const csYear=staffViewCS.year;
          const csMonth=staffViewCS.month;
          const csdays=daysIn(csYear,csMonth);
          const sid=loginStaff.id;
          return(
            <>{shiftNavHeader}
            <div style={{marginTop:8}}>
              <div style={{textAlign:"center",marginBottom:14}}>
                <div style={{fontSize:10,letterSpacing:6,fontWeight:700,color:C.gold,marginBottom:4}}>🍶 旬菜いまり</div>
                <div style={{fontSize:20,fontWeight:800,color:C.text,fontFamily:serif,letterSpacing:2}}>{csYear}年{csMonth+1}月 シフト表</div>
              </div>
              {Array.from({length:csdays},(_,i)=>i+1).map(d=>{
                const dow=getDow(csYear,csMonth,d),hol=isHol(csYear,csMonth,d);
                const closed=isClosed(csYear,csMonth,d);
                const day=staffViewCS.shifts[d];
                if(!day&&closed) return null;
                const allNightEntries=day?Object.entries(day.night||{}).filter(([,id])=>id!=null):[];
                const extraMorningEntries=allNightEntries.filter(([t])=>!NIGHT_ORDER.includes(t)&&extraSlotCategory(t)==='morning').sort(([a],[b])=>byTimeStr(a,b));
                const extraPrepEntries=allNightEntries.filter(([t])=>!NIGHT_ORDER.includes(t)&&extraSlotCategory(t)==='prep').sort(([a],[b])=>byTimeStr(a,b));
                const nightEntries=allNightEntries.filter(([t])=>NIGHT_ORDER.includes(t)||extraSlotCategory(t)==='night').sort(([a],[b])=>{const da=slotDisplayTime(a),db=slotDisplayTime(b);const ai=NIGHT_ORDER.indexOf(da),bi=NIGHT_ORDER.indexOf(db);return(ai>=0&&bi>=0)?ai!==bi?ai-bi:a<b?-1:a>b?1:0:da<db?-1:da>db?1:a<b?-1:1;});
                const hasAisani=day&&day.aisani!=null;
                const hasKitchen=day&&day.kitchen!=null;
                if(!day&&!closed) return null;
                const myDay=day&&([...(day.morning||[]),...(day.prep||[])].some(id=>id===sid||Number(id)===sid)||
                  Object.values(day.night||{}).some(id=>id===sid||Number(id)===sid)||
                  day.aisani===sid||Number(day.aisani)===sid||day.kitchen===sid||Number(day.kitchen)===sid);
                const bc=myDay?"rgba(139,26,26,0.12)":hol?"rgba(184,134,11,0.08)":dow===0?"rgba(192,57,43,0.06)":dow===6?"rgba(27,42,94,0.06)":"rgba(139,26,26,0.04)";
                const borderCol=myDay?C.accent:hol?"#b8860b40":dow===0?"#c0392b30":dow===6?"#1b2a5e30":"rgba(139,26,26,0.1)";
                // 🌟計算（confirmedShift用）
                const csMP=(day?.morning||[]).map(id=>staffMap[id]||staffMap[Number(id)]).filter(Boolean);
                const csMAT=csMP.length?csMP.reduce((b,s)=>GRADE_SORT[s.grade]<GRADE_SORT[b.grade]?s:b):null;
                const csMOv=(starOverrides[d]||{}).morning;
                const csMStar=csMOv==="none"?null:(csMOv??csMAT?.id??null);
                let csNStar=null;
                {const nc=Object.entries(day?.night||{}).filter(([t,id])=>id&&extraSlotCategory(t)==='night').map(([,id])=>staffMap[id]||staffMap[Number(id)]).filter(s=>s&&s.grade!=='J');nc.sort((a,b)=>(GRADE_SORT[a.grade]??5)-(GRADE_SORT[b.grade]??5));csNStar=nc[0]?.id??null;}
                const csNOv=(starOverrides[d]||{}).night;
                if(csNOv==="none")csNStar=null;else if(csNOv)csNStar=csNOv;
                const kd=isKimonoDay(csYear,csMonth,d);
                const isKm=id=>kd&&!!(kimonoOverrides[d]||{})[id];
                return(
                  <div key={d} style={{background:surfaceBg,borderRadius:8,border:`1.5px solid ${borderCol}`,padding:"12px 14px",marginBottom:8,boxShadow:myDay?"0 2px 10px rgba(139,26,26,0.1)":"0 1px 4px rgba(0,0,0,0.03)"}}>
                    <div style={{marginBottom:(hasAisani||hasKitchen||!closed)?10:0}}>
                      <div style={{display:"flex",alignItems:"center",gap:7,flexWrap:"wrap"}}>
                        <span style={{fontWeight:800,fontFamily:serif,fontSize:15,color:hol?"#b8860b":dow===0?"#c0392b":dow===6?"#1b2a5e":C.text}}>
                          {csMonth+1}/{d}（{DOW_JP[dow]}）{hol?"🎌":""}
                        </span>
                        {closed&&<span style={{fontSize:9,padding:"3px 8px",borderRadius:6,background:"rgba(139,26,26,0.06)",color:C.muted,fontWeight:700,border:"1px solid rgba(139,26,26,0.12)"}}>定休日</span>}
                        {myDay&&<span style={{fontSize:9,padding:"3px 8px",borderRadius:6,background:"rgba(139,26,26,0.08)",color:C.accent,fontWeight:700,border:`1px solid ${C.accent}30`}}>出勤</span>}
                      </div>
                      {staffViewDayComments[d]&&<div style={{marginTop:5,fontSize:13,color:"#7a5c00",background:"rgba(184,134,11,0.07)",border:"1px solid rgba(184,134,11,0.18)",borderRadius:5,padding:"5px 10px",fontWeight:600,lineHeight:1.5}}>{staffViewDayComments[d]}</div>}
                    </div>
                    {day&&(
                      <div style={{display:"flex",flexDirection:"column",gap:5}}>
                        {!closed&&(day.morning||[]).length>0&&(
                          <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#b07d12",background:"#b07d1218",borderRadius:6,padding:"3px 10px",border:"1px solid #b07d1230",minWidth:60,textAlign:"center",flexShrink:0}}>朝</span>
                            <span style={{fontSize:9,color:C.muted,flexShrink:0}}>7:00〜11:00</span>
                            <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                              {(day.morning||[]).map(id=>{const s=staffMap[id]||staffMap[Number(id)];return s?(
                                <span key={id} style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,
                                  background:(id===sid||Number(id)===sid)?C.accent:"rgba(176,125,18,0.08)",
                                  color:(id===sid||Number(id)===sid)?"#fff":"#b07d12",
                                  border:`1px solid ${(id===sid||Number(id)===sid)?C.accent:"#b07d1230"}`}}>{(id===csMStar||Number(id)===csMStar)?'🌟':''}{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                              ):null;})}
                            </div>
                          </div>
                        )}
                        {!closed&&extraMorningEntries.map(([t,id])=>{const s=staffMap[id]||staffMap[Number(id)];const meta=(day.nightMeta||{})[t];return s?(
                          <div key={t} style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#b07d12",background:"#b07d1218",borderRadius:6,padding:"3px 10px",border:"1px solid #b07d1230",minWidth:60,textAlign:"center",flexShrink:0}}>追加 {slotTimeRange(t,meta)}{slotNameTag(meta)}</span>
                            <span style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,
                              background:(id===sid||Number(id)===sid)?C.accent:"rgba(176,125,18,0.08)",
                              color:(id===sid||Number(id)===sid)?"#fff":"#b07d12",
                              border:`1px solid ${(id===sid||Number(id)===sid)?C.accent:"#b07d1230"}`}}>{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})}
                        {!closed&&(day.prep||[]).length>0&&(
                          <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#276749",background:"#27674918",borderRadius:6,padding:"3px 10px",border:"1px solid #27674930",minWidth:60,textAlign:"center",flexShrink:0}}>朝仕込み</span>
                            <span style={{fontSize:9,color:C.muted,flexShrink:0}}>8:30〜16:00</span>
                            <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                              {(day.prep||[]).map(id=>{const s=staffMap[id]||staffMap[Number(id)];return s?(
                                <span key={id} style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,
                                  background:(id===sid||Number(id)===sid)?C.accent:"rgba(39,103,73,0.08)",
                                  color:(id===sid||Number(id)===sid)?"#fff":"#276749",
                                  border:`1px solid ${(id===sid||Number(id)===sid)?C.accent:"#27674930"}`}}>{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                              ):null;})}
                            </div>
                          </div>
                        )}
                        {!closed&&extraPrepEntries.map(([t,id])=>{const s=staffMap[id]||staffMap[Number(id)];const meta=(day.nightMeta||{})[t];return s?(
                          <div key={t} style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#276749",background:"#27674918",borderRadius:6,padding:"3px 10px",border:"1px solid #27674930",minWidth:60,textAlign:"center",flexShrink:0}}>追加 {slotTimeRange(t,meta)}{slotNameTag(meta)}</span>
                            <span style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,
                              background:(id===sid||Number(id)===sid)?C.accent:"rgba(39,103,73,0.08)",
                              color:(id===sid||Number(id)===sid)?"#fff":"#276749",
                              border:`1px solid ${(id===sid||Number(id)===sid)?C.accent:"#27674930"}`}}>{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})}
                        {hasKitchen&&(()=>{const s=staffMap[day.kitchen]||staffMap[Number(day.kitchen)];return s?(
                          <div style={{display:"flex",alignItems:"center",gap:6}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#276749",background:"#27674918",borderRadius:6,padding:"3px 10px",border:"1px solid #27674930",minWidth:60,textAlign:"center",flexShrink:0}}>キッチン</span>
                            <span style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,
                              background:(day.kitchen===sid||Number(day.kitchen)===sid)?"#276749":"rgba(39,103,73,0.06)",
                              color:(day.kitchen===sid||Number(day.kitchen)===sid)?"#fff":C.text,
                              border:`1px solid ${(day.kitchen===sid||Number(day.kitchen)===sid)?"#276749":"#27674930"}`}}>{isKm(day.kitchen)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})()}
                        {!closed&&nightEntries.map(([t,id])=>{const s=staffMap[id]||staffMap[Number(id)];const dt=slotDisplayTime(t);const nc=NIGHT_TC[dt]||"#64748b";const meta=(day.nightMeta||{})[t];const dtLabel=meta?`${slotTimeRange(t,meta)}${slotNameTag(meta)}`:dt;return s?(
                          <div key={t} style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:nc,background:nc+"18",borderRadius:6,padding:"3px 10px",border:`1px solid ${nc}30`,minWidth:60,textAlign:"center",flexShrink:0}}>夜 {dtLabel}</span>
                            <span key={id} style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,
                              background:(id===sid||Number(id)===sid)?nc:"rgba(0,0,0,0.04)",
                              color:(id===sid||Number(id)===sid)?"#fff":C.text,
                              border:`1px solid ${(id===sid||Number(id)===sid)?nc:"rgba(0,0,0,0.1)"}`}}>{(id===csNStar||Number(id)===csNStar)?'🌟':''}{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})}
                        {hasAisani&&(()=>{const s=staffMap[day.aisani]||staffMap[Number(day.aisani)];return s?(
                          <div style={{display:"flex",alignItems:"center",gap:6}}>
                            <span style={{fontSize:10,fontWeight:700,color:C.accent,background:C.accent+"18",borderRadius:6,padding:"3px 10px",border:`1px solid ${C.accent}30`,minWidth:60,textAlign:"center",flexShrink:0}}>アイサニ</span>
                            <span style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,
                              background:(day.aisani===sid||Number(day.aisani)===sid)?C.accent:"rgba(139,26,26,0.06)",
                              color:(day.aisani===sid||Number(day.aisani)===sid)?"#fff":C.text,
                              border:`1px solid ${(day.aisani===sid||Number(day.aisani)===sid)?C.accent:"rgba(139,26,26,0.15)"}`}}>{isKm(day.aisani)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})()}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            </>
          );
        })()}

        {/* ── 名前選択前シフトプレビュー */}
        {!gmMode&&!loginStaff&&shiftPreviewOpen&&(()=>{
          const shiftNavHeader=(
            <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:10,marginTop:16,marginBottom:4}}>
              <button onClick={staffShiftViewPrev} style={{...btn(false),padding:"4px 14px",fontSize:16,borderRadius:6}}>‹</button>
              <span style={{fontWeight:800,fontFamily:serif,fontSize:16}}>{staffShiftViewY}年{staffShiftViewM+1}月</span>
              <button onClick={staffShiftViewNext} style={{...btn(false),padding:"4px 14px",fontSize:16,borderRadius:6}}>›</button>
            </div>
          );
          if(!staffViewCS) return(
            <>{shiftNavHeader}
            <div style={{...card,marginTop:8,textAlign:"center",padding:"48px 20px"}}>
              <div style={{fontSize:36,marginBottom:14}}>📆</div>
              <div style={{fontSize:14,color:C.muted}}>シフトが公開されていません</div>
              <div style={{fontSize:11,color:C.muted,marginTop:6,opacity:.7}}>管理者がシフトを公開すると表示されます</div>
            </div></>
          );
          const csYear=staffViewCS.year;
          const csMonth=staffViewCS.month;
          const csdays=daysIn(csYear,csMonth);
          return(
            <>{shiftNavHeader}
            <div style={{marginTop:8}}>
              <div style={{textAlign:"center",marginBottom:14}}>
                <div style={{fontSize:10,letterSpacing:6,fontWeight:700,color:C.gold,marginBottom:4}}>🍶 旬菜いまり</div>
                <div style={{fontSize:20,fontWeight:800,color:C.text,fontFamily:serif,letterSpacing:2}}>{csYear}年{csMonth+1}月 シフト表</div>
              </div>
              {Array.from({length:csdays},(_,i)=>i+1).map(d=>{
                const dow=getDow(csYear,csMonth,d),hol=isHol(csYear,csMonth,d);
                const closed=isClosed(csYear,csMonth,d);
                const day=staffViewCS.shifts[d];
                if(!day&&closed) return null;
                const allNightEntries=day?Object.entries(day.night||{}).filter(([,id])=>id!=null):[];
                const extraMorningEntries=allNightEntries.filter(([t])=>!NIGHT_ORDER.includes(t)&&extraSlotCategory(t)==='morning').sort(([a],[b])=>byTimeStr(a,b));
                const extraPrepEntries=allNightEntries.filter(([t])=>!NIGHT_ORDER.includes(t)&&extraSlotCategory(t)==='prep').sort(([a],[b])=>byTimeStr(a,b));
                const nightEntries=allNightEntries.filter(([t])=>NIGHT_ORDER.includes(t)||extraSlotCategory(t)==='night').sort(([a],[b])=>{const da=slotDisplayTime(a),db=slotDisplayTime(b);const ai=NIGHT_ORDER.indexOf(da),bi=NIGHT_ORDER.indexOf(db);return(ai>=0&&bi>=0)?ai!==bi?ai-bi:a<b?-1:a>b?1:0:da<db?-1:da>db?1:a<b?-1:1;});
                const hasAisani=day&&day.aisani!=null;
                const hasKitchen=day&&day.kitchen!=null;
                if(!day&&!closed) return null;
                const bc=hol?"rgba(184,134,11,0.08)":dow===0?"rgba(192,57,43,0.06)":dow===6?"rgba(27,42,94,0.06)":"rgba(139,26,26,0.04)";
                const borderCol=hol?"#b8860b40":dow===0?"#c0392b30":dow===6?"#1b2a5e30":"rgba(139,26,26,0.1)";
                const csMP=(day?.morning||[]).map(id=>staffMap[id]||staffMap[Number(id)]).filter(Boolean);
                const csMAT=csMP.length?csMP.reduce((b,s)=>GRADE_SORT[s.grade]<GRADE_SORT[b.grade]?s:b):null;
                const csMOv=(starOverrides[d]||{}).morning;
                const csMStar=csMOv==="none"?null:(csMOv??csMAT?.id??null);
                let csNStar=null;
                {const nc=Object.entries(day?.night||{}).filter(([t,id])=>id&&extraSlotCategory(t)==='night').map(([,id])=>staffMap[id]||staffMap[Number(id)]).filter(s=>s&&s.grade!=='J');nc.sort((a,b)=>(GRADE_SORT[a.grade]??5)-(GRADE_SORT[b.grade]??5));csNStar=nc[0]?.id??null;}
                const csNOv=(starOverrides[d]||{}).night;
                if(csNOv==="none")csNStar=null;else if(csNOv)csNStar=csNOv;
                const kd=isKimonoDay(csYear,csMonth,d);
                const isKm=id=>kd&&!!(kimonoOverrides[d]||{})[id];
                return(
                  <div key={d} style={{background:surfaceBg,borderRadius:8,border:`1.5px solid ${borderCol}`,padding:"12px 14px",marginBottom:8,boxShadow:"0 1px 4px rgba(0,0,0,0.03)"}}>
                    <div style={{marginBottom:(hasAisani||hasKitchen||!closed)?10:0}}>
                      <div style={{display:"flex",alignItems:"center",gap:7,flexWrap:"wrap"}}>
                        <span style={{fontWeight:800,fontFamily:serif,fontSize:15,color:hol?"#b8860b":dow===0?"#c0392b":dow===6?"#1b2a5e":C.text}}>
                          {csMonth+1}/{d}（{DOW_JP[dow]}）{hol?"🎌":""}
                        </span>
                        {closed&&<span style={{fontSize:9,padding:"3px 8px",borderRadius:6,background:"rgba(139,26,26,0.06)",color:C.muted,fontWeight:700,border:"1px solid rgba(139,26,26,0.12)"}}>定休日</span>}
                      </div>
                      {staffViewDayComments[d]&&<div style={{marginTop:5,fontSize:13,color:"#7a5c00",background:"rgba(184,134,11,0.07)",border:"1px solid rgba(184,134,11,0.18)",borderRadius:5,padding:"5px 10px",fontWeight:600,lineHeight:1.5}}>{staffViewDayComments[d]}</div>}
                    </div>
                    {day&&(
                      <div style={{display:"flex",flexDirection:"column",gap:5}}>
                        {!closed&&(day.morning||[]).length>0&&(
                          <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#b07d12",background:"#b07d1218",borderRadius:6,padding:"3px 10px",border:"1px solid #b07d1230",minWidth:60,textAlign:"center",flexShrink:0}}>朝</span>
                            <span style={{fontSize:9,color:C.muted,flexShrink:0}}>7:00〜11:00</span>
                            <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                              {(day.morning||[]).map(id=>{const s=staffMap[id]||staffMap[Number(id)];return s?(
                                <span key={id} style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,background:"rgba(176,125,18,0.08)",color:"#b07d12",border:"1px solid #b07d1230"}}>{(id===csMStar||Number(id)===csMStar)?'🌟':''}{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                              ):null;})}
                            </div>
                          </div>
                        )}
                        {!closed&&(day.prep||[]).length>0&&(
                          <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#276749",background:"#27674918",borderRadius:6,padding:"3px 10px",border:"1px solid #27674930",minWidth:60,textAlign:"center",flexShrink:0}}>朝仕込み</span>
                            <span style={{fontSize:9,color:C.muted,flexShrink:0}}>8:30〜16:00</span>
                            <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                              {(day.prep||[]).map(id=>{const s=staffMap[id]||staffMap[Number(id)];return s?(
                                <span key={id} style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,background:"rgba(39,103,73,0.08)",color:"#276749",border:"1px solid #27674930"}}>{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                              ):null;})}
                            </div>
                          </div>
                        )}
                        {!closed&&extraPrepEntries.map(([t,id])=>{const s=staffMap[id]||staffMap[Number(id)];const meta=(day.nightMeta||{})[t];return s?(
                          <div key={t} style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#276749",background:"#27674918",borderRadius:6,padding:"3px 10px",border:"1px solid #27674930",minWidth:60,textAlign:"center",flexShrink:0}}>追加 {slotTimeRange(t,meta)}{slotNameTag(meta)}</span>
                            <span style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,
                              background:"rgba(39,103,73,0.08)",
                              color:"#276749",
                              border:"1px solid #27674930"}}>{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})}
                        {hasKitchen&&(()=>{const s=staffMap[day.kitchen]||staffMap[Number(day.kitchen)];return s?(
                          <div style={{display:"flex",alignItems:"center",gap:6}}>
                            <span style={{fontSize:10,fontWeight:700,color:"#276749",background:"#27674918",borderRadius:6,padding:"3px 10px",border:"1px solid #27674930",minWidth:60,textAlign:"center",flexShrink:0}}>キッチン</span>
                            <span style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,background:"rgba(39,103,73,0.06)",color:C.text,border:"1px solid #27674930"}}>{isKm(day.kitchen)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})()}
                        {!closed&&nightEntries.map(([t,id])=>{const s=staffMap[id]||staffMap[Number(id)];const dt=slotDisplayTime(t);const nc=NIGHT_TC[dt]||"#64748b";const meta=(day.nightMeta||{})[t];const dtLabel=meta?`${slotTimeRange(t,meta)}${slotNameTag(meta)}`:dt;return s?(
                          <div key={t} style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                            <span style={{fontSize:10,fontWeight:700,color:nc,background:nc+"18",borderRadius:6,padding:"3px 10px",border:`1px solid ${nc}30`,minWidth:60,textAlign:"center",flexShrink:0}}>夜 {dtLabel}</span>
                            <span key={id} style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,background:"rgba(0,0,0,0.04)",color:C.text,border:"1px solid rgba(0,0,0,0.1)"}}>{(id===csNStar||Number(id)===csNStar)?'🌟':''}{isKm(id)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})}
                        {hasAisani&&(()=>{const s=staffMap[day.aisani]||staffMap[Number(day.aisani)];return s?(
                          <div style={{display:"flex",alignItems:"center",gap:6}}>
                            <span style={{fontSize:10,fontWeight:700,color:C.accent,background:C.accent+"18",borderRadius:6,padding:"3px 10px",border:`1px solid ${C.accent}30`,minWidth:60,textAlign:"center",flexShrink:0}}>アイサニ</span>
                            <span style={{fontSize:12,fontWeight:700,padding:"3px 10px",borderRadius:6,background:"rgba(139,26,26,0.06)",color:C.text,border:"1px solid rgba(139,26,26,0.15)"}}>{isKm(day.aisani)?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}</span>
                          </div>
                        ):null;})()}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            </>
          );
        })()}

        {/* 名前選択: ヘッダーに寄せず、残りの画面高いっぱいを使って上下中央に置く */}
        {!gmMode&&!loginStaff&&!shiftPreviewOpen&&(
          <div style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:18,paddingBottom:24}}>
            {/* ここはヘッダーではなく本文（和柄のクリーム地）なので本文側の配色を使う */}
            <div style={{fontSize:12,color:C.muted,letterSpacing:2}}>名前を選んでください</div>
            <div style={{display:"flex",gap:8,flexWrap:"wrap",justifyContent:"center"}}>
              {staffModeStaff.map(s=>(
                <button key={s.id} onClick={()=>handleStaffSelect(s)} style={{...btn(false),fontSize:13,padding:"10px 22px",borderRadius:6}}>
                  {s.name}{s.password?<span style={{fontSize:9,marginLeft:4,opacity:.5}}>🔒</span>:""}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── ③ シフト表 */}
        {gmMode&&view==="result"&&(
          <div className="fi">
            {!result?(
              <div style={{textAlign:"center",padding:"80px 20px",color:C.muted}}>
                <div style={{width:80,height:80,borderRadius:12,background:"rgba(139,26,26,0.05)",display:"inline-flex",alignItems:"center",justifyContent:"center",fontSize:34,marginBottom:18,border:"1px solid rgba(139,26,26,0.1)"}}>📋</div>
                <div style={{marginBottom:20,fontSize:14}}>シフトがまだ生成されていません</div>
                <button onClick={()=>setView("slots")} style={{padding:"11px 28px",borderRadius:6,border:"none",background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",color:"#fff",cursor:"pointer",fontSize:13,fontWeight:800,boxShadow:"0 4px 14px rgba(139,26,26,0.3)"}}>夜枠を設定する</button>
              </div>
            ):(
              <div>
                {undoInfo&&(
                  <div style={{marginBottom:12}}>
                    <button onClick={undoLast}
                      style={{width:"100%",padding:"12px",borderRadius:7,border:`1px solid ${C.navy}45`,cursor:"pointer",fontSize:13,fontWeight:800,background:"rgba(27,42,94,0.06)",color:C.navy}}>
                      ↩ 元に戻す（{undoInfo.label}）
                    </button>
                    <div style={{fontSize:10,color:C.muted,marginTop:5,textAlign:"center",opacity:.8}}>
                      あと{undoInfo.n}回まで、1つずつさかのぼれます
                    </div>
                  </div>
                )}
                <div style={{display:"flex",gap:8,marginBottom:16}}>
                  <button onClick={handleCopyText}
                    style={{flex:1,padding:"12px",borderRadius:7,border:"none",cursor:"pointer",fontSize:13,fontWeight:700,
                      background:"linear-gradient(135deg,#1b2a5e,#8b1a1a)",color:"#fff",boxShadow:"0 4px 14px rgba(27,42,94,0.3)"}}>
                    📋 文字でコピー
                  </button>
                </div>
                <div style={{display:"flex",gap:8,marginBottom:16}}>
                  <button onClick={()=>{
                    const cs=serializeConfirmedShift(result,year,month,aisaniConfig,kitchenConfig,nightSlotConfig,dayTypeConfig);
                    if(cs){const csKey=`confirmedShift_${ymRef.current}`;saveKey(csKey,cs);saveCfgLS(csKey,cs);setConfirmedShift(deserializeConfirmedShift(cs));alert(`${year}年${month+1}月のシフトを公開しました`);}
                  }} style={{flex:1,padding:"13px",borderRadius:7,border:"none",cursor:"pointer",fontSize:13,fontWeight:800,fontFamily:serif,background:"linear-gradient(135deg,#276749,#1a4731)",color:"#fff",boxShadow:"0 4px 14px rgba(39,103,73,0.3)"}}>
                    ✅ シフトを公開
                  </button>
                  {confirmedShift&&(
                    <button onClick={()=>{
                      if(window.confirm("公開中のシフトを取り消しますか？スタッフ側から非表示になります。")){
                        const csKey=`confirmedShift_${ymRef.current}`;saveKey(csKey,null);saveCfgLS(csKey,null);setConfirmedShift(null);
                      }
                    }} style={{flex:1,padding:"13px",borderRadius:7,border:"1px solid rgba(192,57,43,0.3)",cursor:"pointer",fontSize:13,fontWeight:800,fontFamily:serif,background:"rgba(192,57,43,0.06)",color:"#c0392b"}}>
                      ✕ 公開を取り消す
                    </button>
                  )}
                </div>
                {confirmedShift&&confirmedShift.year===year&&confirmedShift.month===month&&(
                  <div style={{marginBottom:16}}>
                    <button onClick={restoreFromConfirmed}
                      style={{width:"100%",padding:"11px",borderRadius:7,border:`1px solid ${C.navy}40`,cursor:"pointer",fontSize:12,fontWeight:700,background:"rgba(27,42,94,0.05)",color:C.navy}}>
                      ⏮ 公開中のシフトに戻す
                    </button>
                    <div style={{fontSize:10,color:C.muted,marginTop:5,textAlign:"center",opacity:.8}}>
                      再生成や編集で崩れたときに、いま公開中の内容へ戻せます
                    </div>
                  </div>
                )}

                <div ref={shiftRef} style={{background:C.bg,padding:16,borderRadius:10}}>
                  <div style={{textAlign:"center",marginBottom:18}}>
                    <div style={{fontSize:10,letterSpacing:6,fontWeight:700,color:C.gold,marginBottom:4}}>🍶 旬菜いまり</div>
                    <div style={{fontSize:22,fontWeight:800,color:C.text,fontFamily:serif,letterSpacing:2}}>{year}年{month+1}月 シフト表</div>
                  </div>

                  <div style={{...card,marginBottom:16}}>
                    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12,flexWrap:"wrap",gap:6}}>
                      <div style={{fontSize:11,fontWeight:700,color:C.accent}}>勤務実績 / 候補数（達成率）</div>
                      {resultStaffFilter&&<button onClick={()=>setResultStaffFilter(null)} style={{...btn(false),fontSize:10,padding:"4px 12px"}}>全員表示</button>}
                    </div>
                    <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
                      {(()=>{
                        const totalW=staff.reduce((a,s)=>a+calcWorkedCount(s.id,result.shifts,avail),0);
                        const totalC=staff.reduce((a,s)=>a+calcCandCount(s,avail,year,month),0);
                        const dynAvgRate=totalC>0?Math.round(totalW/totalC*100):0;
                        return staff.map(s=>{
                        const w=calcWorkedCount(s.id,result.shifts,avail);
                        const c=calcCandCount(s,avail,year,month);
                        const pct=c>0?Math.round(w/c*100):0;
                        const target=Math.round((TARGET_RATE[s.grade]??0.6)*100);
                        const dc=pct>=target+10?"#1a6bbf":pct>=target?"#276749":pct>=target-20?"#b07d12":"#c0392b";
                        const sel=resultStaffFilter===s.id;
                        return(
                          <div key={s.id} onClick={()=>setResultStaffFilter(sel?null:s.id)}
                            style={{background:sel?"rgba(139,26,26,0.08)":"#fdfaf6",borderRadius:7,padding:"10px 14px",textAlign:"center",
                              border:`1.5px solid ${sel?C.accent:GRADE_COLOR[s.grade]+"22"}`,minWidth:84,cursor:"pointer",transition:"all .15s",
                              boxShadow:sel?"0 2px 12px rgba(139,26,26,0.18)":"none"}}>
                            <div style={{fontSize:10,fontWeight:700,color:GRADE_COLOR[s.grade]}}>{s.name}</div>
                            <div style={{fontSize:19,fontWeight:800,fontFamily:serif,marginTop:4,color:C.text}}>{fmtCount(w)}<span style={{fontSize:10,color:C.muted,fontWeight:400}}>/{fmtCount(c)}</span></div>
                            <div style={{fontSize:12,fontWeight:800,color:dc}}>{pct}%</div>
                            <div style={{fontSize:8,color:C.muted,opacity:.6,marginTop:2}}>実績/候補数</div>
                          </div>
                        );
                      });
                      })()}
                    </div>
                    <div style={{fontSize:10,color:C.muted,marginTop:10,opacity:.6}}>
                      {(()=>{const totalW2=staff.reduce((a,s)=>a+calcWorkedCount(s.id,result.shifts,avail),0);const totalC2=staff.reduce((a,s)=>a+calcCandCount(s,avail,year,month),0);const r=totalC2>0?Math.round(totalW2/totalC2*100):0;return `平均達成率：${r}%`;})()}　{resultStaffFilter?"（名前タップで全員表示）":"（名前タップで個別確認）"}
                    </div>
                  </div>

                  {resultStaffFilter&&(
                    <div style={{marginBottom:10,padding:"8px 14px",borderRadius:6,background:"rgba(139,26,26,0.05)",border:"1px solid rgba(139,26,26,0.15)",fontSize:11,color:C.accent,fontWeight:700}}>
                      {staff.find(s=>s.id===resultStaffFilter)?.name} のシフト・候補一覧
                    </div>
                  )}
                  {Array.from({length:days},(_,i)=>i+1).map(d=>{
                    const dow=getDow(year,month,d),hol=isHol(year,month,d);
                    const closed=isClosed(year,month,d);
                    const manualClosed=dayTypeConfig[d]==="closed";
                    const morningClosed=dayTypeConfig[d]==="morning_closed";
                    const allClosed=closed||manualClosed;
                    const aiOn=aisaniConfig[d]?.enabled;
                    if(allClosed&&!aiOn){
                      if(resultStaffFilter) return null;
                      const bc2=dow===0?"rgba(192,57,43,0.06)":dow===6?"rgba(27,42,94,0.06)":"rgba(139,26,26,0.04)";
                      return(
                        <div key={d} style={{background:surfaceBg2,borderRadius:8,border:`1px solid ${bc2}`,padding:"10px 14px",marginBottom:8}}>
                          <div style={{display:"flex",alignItems:"center",gap:7,marginBottom:8,opacity:0.55}}>
                            <span style={{fontWeight:800,fontFamily:serif,fontSize:15,color:hol?"#b8860b":dow===0?"#c0392b":dow===6?"#1b2a5e":C.text}}>
                              {month+1}/{d}（{DOW_JP[dow]}）{hol?"🎌":""}
                            </span>
                            <span style={{fontSize:9,padding:"3px 8px",borderRadius:6,background:"rgba(139,26,26,0.06)",color:"#8c7b6b",fontWeight:700,border:"1px solid rgba(139,26,26,0.12)"}}>{manualClosed?"休業日":"定休日"}</span>
                          </div>
                          <input type="text" placeholder="📝 この日のコメントを追加（任意）"
                            value={dayComments[d]||""}
                            onChange={e=>updateDayComments({...dayComments,[d]:e.target.value})}
                            style={{width:"100%",boxSizing:"border-box",padding:"7px 12px",borderRadius:5,border:"1px solid rgba(139,26,26,0.15)",background:"rgba(139,26,26,0.02)",fontSize:11,color:"#1a0a00",outline:"none",fontFamily:"inherit"}}
                          />
                        </div>
                      );
                    }
                    const day=result.shifts[d];
                    if(!day) return null;
                    // 朝: day.morningのみ最高等級者1人に🌟（朝仕込みは除外）、手動override対応
                    const mPeople=(day.morning||[]).map(id=>staffMap[id]).filter(Boolean);
                    const mAutoTop=mPeople.length?mPeople.reduce((b,s)=>GRADE_SORT[s.grade]<GRADE_SORT[b.grade]?s:b):null;
                    const mOverride=(starOverrides[d]||{}).morning;
                    const mStarId=mOverride==="none"?null:mOverride??mAutoTop?.id??null;
                    const mTopIds=mStarId?new Set([mStarId]):null;
                    // 夜: GM→SM優先でJ以外の最上位グレード者に🌟（手動override対応）
                    let nAutoTopId=null;
                    {const nc=Object.entries(day.night||{}).filter(([t,id])=>id&&extraSlotCategory(t)==='night').map(([,id])=>staffMap[id]).filter(s=>s&&s.grade!=='J');nc.sort((a,b)=>(GRADE_SORT[a.grade]??5)-(GRADE_SORT[b.grade]??5));nAutoTopId=nc[0]?.id??null;}
                    const nOverride=(starOverrides[d]||{}).night;
                    const nStarId=nOverride==="none"?null:nOverride??nAutoTopId;
                    const nTopIds=nStarId?new Set([nStarId]):null;
                    // 2026/7/16のみ👘マークを選択可能
                    const kimonoDay=isKimonoDay(year,month,d);
                    const kimonoIds=kimonoDay?new Set(Object.keys(kimonoOverrides[d]||{}).map(Number)):null;
                    const onKimonoToggle=kimonoDay?sid=>toggleKimono(d,sid):null;
                    // 個別フィルター: 選択スタッフが入っている日 or 候補を出している日を表示
                    if(resultStaffFilter){
                      const sid=resultStaffFilter;
                      const inShift=day.morning.includes(sid)||day.prep.includes(sid)||
                        Object.values(day.night).includes(sid)||day.aisani===sid||day.kitchen===sid;
                      const a=avail[sid]||{};
                      const hasAvail=NIGHT_TIMES.some(t=>!!a[`${d}_night_${t}`])||!!a[`${d}_morning`]||!!a[`${d}_prep`]||!!a[`${d}_shimikomi`]||!!a[`${d}_aisani`]||!!a[`${d}_kitchen`];
                      if(!inShift&&!hasAvail) return null;
                    }
                    const slots=nightSlotConfig[d]||[];
                    const allExtraSlots=Object.keys(day.night||{}).filter(t=>!slots.includes(t));
                    const extraMorningSlots=allExtraSlots.filter(t=>extraSlotCategory(t)==='morning').sort(byTimeStr);
                    const extraPrepSlots=allExtraSlots.filter(t=>extraSlotCategory(t)==='prep').sort(byTimeStr);
                    const customNightSlots=allExtraSlots.filter(t=>extraSlotCategory(t)==='night').sort(byTimeStr);
                    const sh=(result.shortage&&result.shortage[d])||{};
                    const warns=computeDayWarnings(d,result.shifts,staff,nightSlotConfig,year,month);
                    const kitOn=kitchenConfig[d]?.enabled;
                    const totalS=(morningClosed?0:(sh.morning||0))+(sh.prep||0)+slots.reduce((s,t)=>s+(sh.night?.[t]||0),0)+allExtraSlots.reduce((s,t)=>s+(sh.night?.[t]||0),0)+(aiOn?sh.aisani||0:0)+(kitOn?sh.kitchen||0:0);
                    const bc=totalS>0?"rgba(192,57,43,0.2)":warns.length?"rgba(184,134,11,0.2)":hol?"rgba(184,134,11,0.12)":dow===0?"rgba(192,57,43,0.1)":dow===6?"rgba(27,42,94,0.1)":"rgba(139,26,26,0.06)";
                    return(
                      <div key={d} style={{background:surfaceBg,borderRadius:8,border:`1px solid ${bc}`,padding:14,marginBottom:8}}>
                        <div style={{display:"flex",alignItems:"center",gap:7,marginBottom:8,flexWrap:"wrap"}}>
                          <span style={{fontWeight:800,fontFamily:serif,fontSize:15,color:hol?"#b8860b":dow===0?"#c0392b":dow===6?"#1b2a5e":C.text}}>
                            {month+1}/{d}（{DOW_JP[dow]}）{hol?"🎌":""}
                          </span>
                          {allClosed&&<span style={{fontSize:9,padding:"3px 8px",borderRadius:6,background:"rgba(139,26,26,0.06)",color:"#8c7b6b",fontWeight:700,border:"1px solid rgba(139,26,26,0.12)"}}>{manualClosed?"休業日":"定休日"}</span>}
                          {morningClosed&&<span style={{fontSize:9,padding:"3px 8px",borderRadius:6,background:"rgba(234,88,12,0.08)",color:"#ea580c",fontWeight:700,border:"1px solid rgba(234,88,12,0.2)"}}>朝営業休み</span>}
                                                    {totalS>0&&<span style={{fontSize:9,padding:"3px 8px",borderRadius:6,background:"rgba(192,57,43,0.08)",color:"#c0392b",fontWeight:700,border:"1px solid rgba(192,57,43,0.2)"}}>⚠ 不足{totalS}名</span>}
                          {warns.length>0&&<span style={{fontSize:9,padding:"3px 8px",borderRadius:6,background:"rgba(184,134,11,0.06)",color:"#b8860b",fontWeight:700,border:"1px solid rgba(184,134,11,0.18)"}}>⚡ 例外あり</span>}
                        </div>
                        {warns.length>0&&(
                          <div style={{marginBottom:8,padding:"8px 12px",background:"rgba(184,134,11,0.04)",borderRadius:6,border:"1px solid rgba(184,134,11,0.12)"}}>
                            {warns.map((w,i)=><div key={i} style={{fontSize:10,color:"#b8860b"}}>⚡ {w}</div>)}
                          </div>
                        )}
                        <div style={{display:"flex",flexDirection:"column",gap:5}}>
                          {!allClosed&&!morningClosed&&<SRow label="朝" time="7:00〜11:00" color="#b07d12"
                            people={(day.morning||[]).map(id=>staffMap[id]).filter(Boolean)} shortage={sh.morning||0}
                            candidates={staff.filter(s=>avail[s.id]?.[`${d}_morning`]&&!(day.morning||[]).includes(s.id))}
                            onSwap={newId=>swapShiftAssignment(d,'morning',null,newId)}
                            onRemove={id=>swapShiftAssignment(d,'morning',null,null,id)}
                            onDismissShortage={(sh.morning||0)>0?()=>dismissShortage(d,'morning'):null}
                            topIds={mTopIds} onStarToggle={sid=>toggleStar(d,'morning',sid)}
                            kimonoIds={kimonoIds} onKimonoToggle={onKimonoToggle}/>}
                          {!allClosed&&extraMorningSlots.map(t=>{
                            const p=(day.night||{})[t];
                            const meta=(day.nightMeta||{})[t];
                            const cands=staff.filter(s=>s.id!==p&&avail[s.id]?.[`${d}_morning`]);
                            return <SRow key={`extra_${t}`} label={`追加 ${slotTimeRange(t,meta)}${slotNameTag(meta)}`} time="" color="#b07d12" people={p?[staffMap[p]].filter(Boolean):[]} shortage={sh.night?.[t]||0} candidates={cands}
                              onSwap={newId=>swapShiftAssignment(d,'night',t,newId)}
                              onRemove={p?()=>swapShiftAssignment(d,'night',t,null):null}
                              onDeleteSlot={()=>removeCustomNightSlot(d,t)}
                              kimonoIds={kimonoIds} onKimonoToggle={onKimonoToggle}
                              onDismissShortage={(sh.night?.[t]||0)>0?()=>dismissShortage(d,'night',t):null}/>;
                          })}
                          {!allClosed&&<SRow label={morningClosed?"仕込み":"朝仕込"} time={morningClosed?"":"8:30〜16:00"} color="#276749"
                            people={(day.prep||[]).map(id=>staffMap[id]).filter(Boolean)} shortage={sh.prep||0}
                            candidates={staff.filter(s=>(morningClosed?avail[s.id]?.[`${d}_shimikomi`]||avail[s.id]?.[`${d}_prep`]:avail[s.id]?.[`${d}_prep`]||(avail[s.id]?.[`${d}_morning`]&&avail[s.id]?.[`${d}_shimikomi`]))&&!(day.prep||[]).includes(s.id))}
                            onSwap={newId=>swapShiftAssignment(d,'prep',null,newId)}
                            onRemove={id=>swapShiftAssignment(d,'prep',null,null,id)}
                            onDismissShortage={(sh.prep||0)>0?()=>dismissShortage(d,'prep'):null}
                            kimonoIds={kimonoIds} onKimonoToggle={onKimonoToggle}/>}
                          {!allClosed&&extraPrepSlots.map(t=>{
                            const p=(day.night||{})[t];
                            const meta=(day.nightMeta||{})[t];
                            const cands=staff.filter(s=>s.id!==p&&(avail[s.id]?.[`${d}_prep`]||avail[s.id]?.[`${d}_shimikomi`]));
                            return <SRow key={`extra_${t}`} label={`追加 ${slotTimeRange(t,meta)}${slotNameTag(meta)}`} time="" color="#276749" people={p?[staffMap[p]].filter(Boolean):[]} shortage={sh.night?.[t]||0} candidates={cands}
                              onSwap={newId=>swapShiftAssignment(d,'night',t,newId)}
                              onRemove={p?()=>swapShiftAssignment(d,'night',t,null):null}
                              onDeleteSlot={()=>removeCustomNightSlot(d,t)}
                              kimonoIds={kimonoIds} onKimonoToggle={onKimonoToggle}
                              onDismissShortage={(sh.night?.[t]||0)>0?()=>dismissShortage(d,'night',t):null}/>;
                          })}
                          {!closed&&kitOn&&<SRow label="厨房" time="キッチン" color="#276749"
                            people={day.kitchen?[staffMap[day.kitchen]].filter(Boolean):[]} shortage={sh.kitchen||0}
                            candidates={staff.filter(s=>s.kitchenOK&&avail[s.id]?.[`${d}_kitchen`]&&s.id!==day.kitchen)}
                            onSwap={newId=>swapShiftAssignment(d,'kitchen',null,newId)}
                            onRemove={()=>swapShiftAssignment(d,'kitchen',null,null)}
                            onDismissShortage={(sh.kitchen||0)>0?()=>dismissShortage(d,'kitchen'):null}
                            kimonoIds={kimonoIds} onKimonoToggle={onKimonoToggle}/>}
                          {!allClosed&&slots.map(t=>{
                            const p=(day.night||{})[t];
                            const nightCands=staff.filter(s=>s.id!==p&&NIGHT_TIMES.some(nt=>avail[s.id]?.[`${d}_night_${nt}`]&&nightCompat(nt,t)));
                            return <SRow key={t} label={`夜 ${t}〜`} time="" color={NIGHT_TC[t]} people={p?[staffMap[p]].filter(Boolean):[]} shortage={sh.night?.[t]||0} candidates={nightCands}
                              topIds={nTopIds} onStarToggle={p?sid=>toggleStar(d,'night',sid):null}
                              onSwap={newId=>swapShiftAssignment(d,'night',t,newId)}
                              onRemove={p?()=>swapShiftAssignment(d,'night',t,null):null}
                              onDeleteSlot={()=>{const next=(nightSlotConfig[d]||[]).filter(nt=>nt!==t);updateNightSlot({...nightSlotConfig,[d]:next});removeCustomNightSlot(d,t);}}
                              kimonoIds={kimonoIds} onKimonoToggle={onKimonoToggle}
                              onDismissShortage={(sh.night?.[t]||0)>0?()=>dismissShortage(d,'night',t):null}/>;
                          })}
                          {!allClosed&&customNightSlots.map(t=>{
                            const p=(day.night||{})[t];
                            const meta=(day.nightMeta||{})[t];
                            const nightCands=staff.filter(s=>s.id!==p&&NIGHT_TIMES.some(nt=>avail[s.id]?.[`${d}_night_${nt}`]&&nightCompat(nt,t)));
                            return <SRow key={`custom_${t}`} label={`夜 ${slotTimeRange(t,meta)}${slotNameTag(meta)}`} time="追加" color="#64748b" people={p?[staffMap[p]].filter(Boolean):[]} shortage={sh.night?.[t]||0} candidates={nightCands}
                              onSwap={newId=>swapShiftAssignment(d,'night',t,newId)}
                              onRemove={p?()=>swapShiftAssignment(d,'night',t,null):null}
                              onDeleteSlot={()=>removeCustomNightSlot(d,t)}
                              kimonoIds={kimonoIds} onKimonoToggle={onKimonoToggle}
                              onDismissShortage={(sh.night?.[t]||0)>0?()=>dismissShortage(d,'night',t):null}/>;
                          })}
                          {!allClosed&&(addSlotState?.d===d?(
                            <div style={{display:"flex",flexDirection:"column",gap:4,padding:"4px 0"}}>
                              <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                                <input type="text" placeholder="名称（任意）" value={addSlotState.name}
                                  onChange={e=>setAddSlotState(s=>({...s,name:e.target.value}))}
                                  style={{padding:"5px 8px",borderRadius:5,border:"1px solid rgba(139,26,26,0.25)",fontSize:12,fontFamily:"inherit",outline:"none",color:C.text,width:100}}
                                />
                                <input type="time" value={addSlotState.time}
                                  onChange={e=>setAddSlotState(s=>({...s,time:e.target.value,error:null}))}
                                  style={{padding:"5px 8px",borderRadius:5,border:`1px solid ${addSlotState.error?"#c0392b":"rgba(139,26,26,0.25)"}`,fontSize:12,fontFamily:"inherit",outline:"none",color:C.text}}
                                />
                                <span style={{fontSize:11,color:C.muted}}>〜</span>
                                <input type="time" placeholder="終了（任意）" value={addSlotState.endTime}
                                  onChange={e=>setAddSlotState(s=>({...s,endTime:e.target.value}))}
                                  style={{padding:"5px 8px",borderRadius:5,border:"1px solid rgba(139,26,26,0.25)",fontSize:12,fontFamily:"inherit",outline:"none",color:C.text}}
                                />
                                <button onClick={()=>{
                                  const t=addSlotState.time;
                                  if(!t){setAddSlotState(s=>({...s,error:"時間を選択してください"}));return;}
                                  const existing=Object.keys(resultRef.current?.shifts?.[d]?.night||{});
                                  let key=t;if(existing.includes(key)){let i=2;while(existing.includes(`${t}_${i}`))i++;key=`${t}_${i}`;}
                                  const name=addSlotState.name.trim();
                                  const endTime=addSlotState.endTime;
                                  const meta=(name||endTime)?{name:name||null,end:endTime||null}:null;
                                  swapShiftAssignment(d,'night',key,null,null,true,meta);
                                  setAddSlotState(null);
                                }} style={{padding:"5px 14px",borderRadius:5,border:"none",background:"linear-gradient(135deg,#5c0f0f,#8b1a1a)",color:"#fff",fontSize:11,fontWeight:700,cursor:"pointer"}}>追加</button>
                                <button onClick={()=>setAddSlotState(null)} style={{padding:"5px 10px",borderRadius:5,border:"1px solid rgba(139,26,26,0.2)",background:"transparent",fontSize:11,cursor:"pointer",color:C.muted,fontWeight:600}}>キャンセル</button>
                              </div>
                              {addSlotState.error&&<div style={{fontSize:10,color:"#c0392b",paddingLeft:2}}>{addSlotState.error}</div>}
                            </div>
                          ):(
                            <button onClick={()=>setAddSlotState({d,time:"",endTime:"",name:"",error:null})} style={{padding:"4px 12px",borderRadius:5,border:"1px dashed rgba(100,116,139,0.4)",background:"rgba(100,116,139,0.04)",fontSize:11,cursor:"pointer",color:"#64748b",fontWeight:600}}>＋ 追加枠</button>
                          ))}
                          {aiOn&&<SRow label="アイサニ" time="ヘルプ" color={C.accent}
                            people={day.aisani?[staffMap[day.aisani]].filter(Boolean):[]} shortage={sh.aisani||0}
                            candidates={staff.filter(s=>s.aisaniOK&&s.id!==day.aisani&&(avail[s.id]?.[`${d}_aisani`]||NIGHT_TIMES.some(t=>avail[s.id]?.[`${d}_night_${t}`])))}
                            onSwap={newId=>swapShiftAssignment(d,'aisani',null,newId)}
                            onRemove={()=>swapShiftAssignment(d,'aisani',null,null)}
                            onDismissShortage={(sh.aisani||0)>0?()=>dismissShortage(d,'aisani'):null}
                            kimonoIds={kimonoIds} onKimonoToggle={onKimonoToggle}/>}
                        </div>
                        <input type="text" placeholder="📝 この日のコメントを追加（任意）"
                          value={dayComments[d]||""}
                          onChange={e=>updateDayComments({...dayComments,[d]:e.target.value})}
                          style={{marginTop:8,width:"100%",boxSizing:"border-box",padding:"7px 12px",borderRadius:5,border:"1px solid rgba(139,26,26,0.15)",background:"rgba(139,26,26,0.02)",fontSize:11,color:"#1a0a00",outline:"none",fontFamily:"inherit"}}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SRow({label,time,color,people,shortage=0,candidates=[],onSwap=null,onRemove=null,onDeleteSlot=null,onDismissShortage=null,topIds=null,onStarToggle=null,kimonoIds=null,onKimonoToggle=null}){
  return(
    <div style={{display:"flex",flexDirection:"column",gap:3}}>
      <div style={{display:"flex",alignItems:"center",gap:7,flexWrap:"wrap"}}>
        <div style={{minWidth:70,fontSize:10,fontWeight:700,color,background:color+"18",borderRadius:6,padding:"3px 10px",textAlign:"center",flexShrink:0,border:`1px solid ${color}30`}}>{label}</div>
        {onDeleteSlot&&<button onClick={onDeleteSlot} title="この枠を削除" style={{background:"none",border:"none",cursor:"pointer",color:"#94a3b8",fontWeight:800,fontFamily:serif,fontSize:13,padding:"0 2px",lineHeight:1}}>×</button>}
        {time&&<div style={{fontSize:9,color:"#8c7b6b",minWidth:76,flexShrink:0}}>{time}</div>}
        <div style={{display:"flex",gap:5,flexWrap:"wrap",alignItems:"center"}}>
          {people.map(s=>{
            const isTop=topIds?.has(s.id);
            const isKimono=kimonoIds?.has(s.id);
            const nameEl=onRemove
              ? <button key={s.id} onClick={()=>onRemove(s.id)} title="タップで削除" style={{fontSize:12,padding:"4px 12px",borderRadius:6,background:"rgba(139,26,26,0.05)",color:"#1a0a00",fontWeight:700,border:"1px solid rgba(139,26,26,0.12)",cursor:"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",gap:4}}>
                  {!onStarToggle&&isTop?'🌟':''}{!onKimonoToggle&&isKimono?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}<span style={{fontSize:9,color:"#c0392b",fontWeight:800,fontFamily:serif}}>×</span>
                </button>
              : <span key={s.id} style={{fontSize:12,padding:"4px 14px",borderRadius:6,background:"rgba(139,26,26,0.05)",color:"#1a0a00",fontWeight:700,border:"1px solid rgba(139,26,26,0.12)"}}>
                  {!onStarToggle&&isTop?'🌟':''}{!onKimonoToggle&&isKimono?'👘':''}{s.grade==='J'&&s.showClover!==false?'🍀':''}{s.name}
                </span>;
            return (onStarToggle||onKimonoToggle)?(
              <div key={s.id} style={{display:"flex",alignItems:"center",gap:2}}>
                {onStarToggle&&<button onClick={()=>onStarToggle(s.id)} title={isTop?"🌟を外す":"🌟をつける"} style={{background:"none",border:"none",cursor:"pointer",fontSize:14,padding:"0 1px",lineHeight:1,opacity:isTop?1:0.25,transition:"opacity .15s"}}>
                  🌟
                </button>}
                {onKimonoToggle&&<button onClick={()=>onKimonoToggle(s.id)} title={isKimono?"👘を外す":"👘をつける"} style={{background:"none",border:"none",cursor:"pointer",fontSize:14,padding:"0 1px",lineHeight:1,opacity:isKimono?1:0.25,transition:"opacity .15s"}}>
                  👘
                </button>}
                {nameEl}
              </div>
            ):nameEl;
          })}
          {shortage>0&&(
            <span style={{display:"flex",alignItems:"center",gap:4,fontSize:10,padding:"3px 10px",borderRadius:6,background:"rgba(192,57,43,0.08)",color:"#c0392b",fontWeight:700,border:"1px solid rgba(192,57,43,0.2)"}}>
              あと{shortage}名不足
              {onDismissShortage&&<button onClick={onDismissShortage} style={{background:"none",border:"none",cursor:"pointer",color:"#c0392b",fontWeight:800,fontSize:11,padding:"0 2px",lineHeight:1,fontFamily:"inherit"}}>×</button>}
            </span>
          )}
          {people.length===0&&shortage===0&&<span style={{fontSize:11,color:"rgba(139,26,26,0.15)"}}>—</span>}
        </div>
      </div>
      {candidates.length>0&&(
        <div style={{display:"flex",alignItems:"center",gap:5,paddingLeft:77,flexWrap:"wrap"}}>
          <span style={{fontSize:9,color:"#b0a090",flexShrink:0}}>候補：</span>
          {candidates.map(s=>(
            onSwap
              ? <button key={s.id} onClick={()=>onSwap(s.id)} style={{fontSize:10,padding:"2px 10px",borderRadius:6,background:"rgba(37,99,235,0.07)",color:"#1d4ed8",border:"1px dashed rgba(37,99,235,0.35)",cursor:"pointer",fontFamily:"inherit",fontWeight:600}}>
                  {s.name}
                </button>
              : <span key={s.id} style={{fontSize:10,padding:"2px 10px",borderRadius:6,background:"rgba(139,26,26,0.03)",color:"#8c7b6b",border:"1px dashed rgba(139,26,26,0.15)"}}>
                  {s.name}
                </span>
          ))}
        </div>
      )}
    </div>
  );
}
