/* Peak Tracker - local-only PWA
   Rules:
   - Complete: +25 XP, streak advances
   - Skip: 0 XP, streak pauses (doesn't advance, doesn't reset)
   - Missed (no action by midnight): streak resets
   - Overall streak requires all non-skipped completed
   - Daily Rank E-D-C-B-A-S; S is blocked if any skip exists (strict penalty chosen)
*/

const XP_PER_HABIT = 25;

const STATS = ["Strength","Discipline","Health","Grades","Money","Intelligence"];

const STORAGE_KEY = "peak_tracker_state_v1";

function todayKey(d = new Date()){
  // local date string yyyy-mm-dd
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth()+1).padStart(2,'0');
  const dd = String(d.getDate()).padStart(2,'0');
  return `${yyyy}-${mm}-${dd}`;
}

function clamp(n,min,max){ return Math.max(min, Math.min(max,n)); }

function loadState(){
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return defaultState();
  try{
    const s = JSON.parse(raw);
    return migrateState(s);
  }catch{
    return defaultState();
  }
}

function saveState(){
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function defaultState(){
  return {
    version: 1,
    habits: [],
    // logs[dayKey] = { habitId: {status: "complete"|"skip"|"miss", value?: number}, summary: {...} }
    logs: {},
    totals: {
      totalXP: 0,
      level: 1,
      bestOverallStreak: 0,
      overallStreak: 0,
      overallRank: "E",
      statXP: Object.fromEntries(STATS.map(s => [s,0]))
    },
    lastProcessedDay: null
  };
}

function migrateState(s){
  if (!s.totals?.statXP){
    s.totals = s.totals || {};
    s.totals.statXP = Object.fromEntries(STATS.map(x=>[x,0]));
  }
  if (!s.logs) s.logs = {};
  if (!s.habits) s.habits = [];
  if (!s.lastProcessedDay) s.lastProcessedDay = null;
  return s;
}

function levelFromXP(xp){
  // Slower curve: level n requires n^2 * 200 XP total (tunable)
  // level = floor(sqrt(xp/200)) + 1
  return Math.floor(Math.sqrt(xp / 200)) + 1;
}

function overallRankFromLevel(level){
  // Simple: E(1-2), D(3-4), C(5-7), B(8-11), A(12-16), S(17+)
  if (level >= 17) return "S";
  if (level >= 12) return "A";
  if (level >= 8) return "B";
  if (level >= 5) return "C";
  if (level >= 3) return "D";
  return "E";
}

function dailyRankFromPct(pct, hadSkip){
  // pct is 0..1 for non-skipped habits completion
  // Chosen strict rule: if hadSkip, cap at A (can't hit S)
  let r = "E";
  if (pct >= 0.95) r = "S";
  else if (pct >= 0.85) r = "A";
  else if (pct >= 0.70) r = "B";
  else if (pct >= 0.50) r = "C";
  else if (pct >= 0.25) r = "D";
  else r = "E";

  if (hadSkip && r === "S") r = "A";
  return r;
}

function uid(){
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function ensureTodayLog(){
  const k = todayKey();
  if (!state.logs[k]) state.logs[k] = { habits: {}, summary: null };
  return state.logs[k];
}

function getHabitById(id){
  return state.habits.find(h => h.id === id);
}

function habitDisplayMeta(h){
  if (h.type === "number"){
    return `${h.stat} • target ${h.target}`;
  }
  return `${h.stat} • checkbox`;
}

function computeTodaySummary(){
  const k = todayKey();
  const log = state.logs[k] || { habits: {} };
  const activeHabits = state.habits.filter(h => !h.archived);

  let nonSkipped = 0;
  let completedNonSkipped = 0;
  let xpToday = 0;
  let hadSkip = false;

  for (const h of activeHabits){
    const entry = log.habits?.[h.id];
    const status = entry?.status || "none";

    if (status === "skip"){
      hadSkip = true;
      continue;
    }

    nonSkipped++;
    if (status === "complete"){
      completedNonSkipped++;
      xpToday += XP_PER_HABIT;
    }
  }

  const pct = nonSkipped === 0 ? 1 : (completedNonSkipped / nonSkipped);
  const rank = dailyRankFromPct(pct, hadSkip);

  return { xpToday, pct, rank, hadSkip, nonSkipped, completedNonSkipped };
}

function finalizeDayIfNeeded(){
  // Process any unprocessed past day(s) between lastProcessedDay and yesterday.
  // For simplicity: process only yesterday if lastProcessedDay != yesterday and today progressed.
  const today = todayKey();
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = todayKey(yesterdayDate);

  if (state.lastProcessedDay === yesterday || state.lastProcessedDay === today) return;

  // If lastProcessedDay is null, we don't retro-process older history; we start now.
  // But we DO process yesterday if there is a log.
  if (state.logs[yesterday]){
    finalizeSpecificDay(yesterday);
  }

  state.lastProcessedDay = today;
  saveState();
}

function finalizeSpecificDay(dayK){
  const log = state.logs[dayK];
  if (!log) return;
  if (log.summary?.finalized) return;

  const activeHabitsThatDay = state.habits.filter(h => !h.archived);
  let nonSkipped = 0;
  let completedNonSkipped = 0;
  let hadSkip = false;
  let xpEarned = 0;

  for (const h of activeHabitsThatDay){
    const entry = log.habits?.[h.id];
    const status = entry?.status || "none";

    if (status === "skip"){
      hadSkip = true;
      continue;
    }

    nonSkipped++;

    // untouched becomes "miss" at finalize time
    if (status === "none"){
      log.habits[h.id] = { status: "miss" };
    }

    if (status === "complete"){
      completedNonSkipped++;
      xpEarned += XP_PER_HABIT;

      // add stat XP
      state.totals.statXP[h.stat] = (state.totals.statXP[h.stat] || 0) + XP_PER_HABIT;
    }

    if (status === "miss"){
      // streak reset handled below per-habit
    }
  }

  // per-habit streak update
  for (const h of activeHabitsThatDay){
    const entry = log.habits?.[h.id];
    const status = entry?.status || "none";
    if (status === "complete"){
      h.streak = (h.streak || 0) + 1;
      h.bestStreak = Math.max(h.bestStreak || 0, h.streak);
    } else if (status === "skip"){
      // pause: do nothing
    } else if (status === "miss"){
      h.streak = 0;
    }
  }

  // overall streak rule: must complete all non-skipped
  const daySucceeded = (nonSkipped === 0) ? true : (completedNonSkipped === nonSkipped);
  if (daySucceeded){
    state.totals.overallStreak = (state.totals.overallStreak || 0) + 1;
    state.totals.bestOverallStreak = Math.max(state.totals.bestOverallStreak || 0, state.totals.overallStreak);
  } else {
    state.totals.overallStreak = 0;
  }

  // XP totals
  state.totals.totalXP += xpEarned;
  state.totals.level = levelFromXP(state.totals.totalXP);
  state.totals.overallRank = overallRankFromLevel(state.totals.level);

  const pct = nonSkipped === 0 ? 1 : (completedNonSkipped / nonSkipped);
  const dailyRank = dailyRankFromPct(pct, hadSkip);

  log.summary = {
    finalized: true,
    xpEarned,
    daySucceeded,
    pct,
    dailyRank,
    hadSkip
  };
}

function setHabitStatus(habitId, status, value){
  const log = ensureTodayLog();
  log.habits = log.habits || {};
  log.habits[habitId] = { status, ...(value != null ? { value } : {}) };
  saveState();
  renderAll();
}

function getTodayHabitStatus(habitId){
  const log = ensureTodayLog();
  return log.habits?.[habitId] || { status: "none" };
}

function renderToday(){
  document.getElementById("todayDateText").textContent = new Date().toLocaleDateString(undefined, { weekday:'long', month:'short', day:'numeric' });

  const { xpToday, rank } = computeTodaySummary();
  document.getElementById("rankValue").textContent = rank;
  document.getElementById("xpTodayValue").textContent = String(xpToday);
  document.getElementById("overallStreakValue").textContent = String(state.totals.overallStreak || 0);

  const groups = ["morning","afternoon","night"];
  for (const g of groups){
    const el = document.getElementById(`list-${g}`);
    el.innerHTML = "";
    const habits = state.habits.filter(h => !h.archived && h.group === g);
    if (habits.length === 0){
      const empty = document.createElement("div");
      empty.className = "muted";
      empty.style.padding = "10px 6px";
      empty.textContent = "No habits yet. Add some in the Habits tab.";
      el.appendChild(empty);
      continue;
    }

    for (const h of habits){
      el.appendChild(renderHabitCard(h));
    }
  }
}

function renderHabitCard(h){
  const card = document.createElement("div");
  card.className = "habit";

  const left = document.createElement("div");
  left.className = "habit-left";

  const name = document.createElement("div");
  name.className = "habit-name";
  name.textContent = h.name;

  const meta = document.createElement("div");
  meta.className = "habit-meta";
  meta.textContent = habitDisplayMeta(h);

  left.appendChild(name);
  left.appendChild(meta);

  const right = document.createElement("div");

  const entry = getTodayHabitStatus(h.id);
  const badge = document.createElement("div");
  badge.className = "badge";

  if (entry.status === "complete"){
    badge.classList.add("good");
    badge.textContent = "Complete +25";
  } else if (entry.status === "skip"){
    badge.classList.add("skip");
    badge.textContent = "Skipped (pause)";
  } else if (entry.status === "miss"){
    badge.classList.add("bad");
    badge.textContent = "Missed";
  } else {
    badge.textContent = (h.type === "number") ? "Enter / Swipe" : "Swipe";
  }

  right.appendChild(badge);

  // Tap for numeric entry (or toggle complete for checkbox)
  card.addEventListener("click", () => {
    if (h.type === "number"){
      const current = getTodayHabitStatus(h.id);
      const prev = current.value ?? "";
      const v = prompt(`Enter value for "${h.name}" (target: ${h.target})`, prev);
      if (v === null) return;
      const num = Number(v);
      if (!Number.isFinite(num)) return alert("Please enter a number.");
      if (num >= h.target){
        setHabitStatus(h.id, "complete", num);
      } else {
        // not complete yet, keep as none but store value
        setHabitStatus(h.id, "none", num);
      }
    } else {
      // checkbox: tap toggles complete/none
      const s = getTodayHabitStatus(h.id).status;
      setHabitStatus(h.id, s === "complete" ? "none" : "complete");
    }
  });

  // Swipe handling
  attachSwipe(card, {
    onRight: () => {
      if (h.type === "number"){
        // if numeric, require value to complete
        const current = getTodayHabitStatus(h.id);
        const val = current.value;
        if (val == null){
          return alert(`Tap the habit first and enter a number (target ${h.target}).`);
        }
        if (Number(val) >= h.target){
          setHabitStatus(h.id, "complete", Number(val));
        } else {
          alert(`Value ${val} is below target ${h.target}.`);
        }
      } else {
        setHabitStatus(h.id, "complete");
      }
    },
    onLeft: () => setHabitStatus(h.id, "skip")
  });

  card.appendChild(left);
  card.appendChild(right);
  return card;
}

function attachSwipe(el, {onRight, onLeft}){
  let startX = 0;
  let startY = 0;
  let dragging = false;

  el.addEventListener("touchstart", (e) => {
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    dragging = true;
    el.classList.remove("swipe-good","swipe-skip");
  }, {passive:true});

  el.addEventListener("touchmove", (e) => {
    if (!dragging) return;
    const t = e.touches[0];
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;

    // if scrolling vertically, ignore
    if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 10) {
      el.classList.remove("swipe-good","swipe-skip");
      return;
    }

    if (dx > 25) el.classList.add("swipe-good"), el.classList.remove("swipe-skip");
    else if (dx < -25) el.classList.add("swipe-skip"), el.classList.remove("swipe-good");
    else el.classList.remove("swipe-good","swipe-skip");
  }, {passive:true});

  el.addEventListener("touchend", (e) => {
    if (!dragging) return;
    dragging = false;

    // we need end position - use changedTouches
    const t = e.changedTouches[0];
    const dx = t.clientX - startX;
    el.classList.remove("swipe-good","swipe-skip");

    if (dx > 60) onRight?.();
    else if (dx < -60) onLeft?.();
  }, {passive:true});
}

function renderHabitsManager(){
  const list = document.getElementById("habitManagerList");
  list.innerHTML = "";
  const habits = state.habits.slice().sort((a,b)=> (a.archived===b.archived?0:(a.archived?1:-1)));

  if (habits.length === 0){
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = "No habits yet. Add your first habit above.";
    list.appendChild(empty);
    return;
  }

  for (const h of habits){
    const row = document.createElement("div");
    row.className = "row";
    const left = document.createElement("div");
    left.style.minWidth = "0";

    const title = document.createElement("div");
    title.style.fontWeight = "900";
    title.textContent = `${h.name} ${h.archived ? "(archived)" : ""}`;

    const meta = document.createElement("div");
    meta.className = "muted";
    meta.textContent = `${h.group} • ${habitDisplayMeta(h)} • streak ${h.streak||0} (best ${h.bestStreak||0})`;

    left.appendChild(title);
    left.appendChild(meta);

    const right = document.createElement("div");
    right.style.display = "flex";
    right.style.gap = "8px";

    const btnArchive = document.createElement("button");
    btnArchive.className = "smallbtn";
    btnArchive.textContent = h.archived ? "Unarchive" : "Archive";
    btnArchive.onclick = () => {
      h.archived = !h.archived;
      saveState();
      renderAll();
    };

    const btnDelete = document.createElement("button");
    btnDelete.className = "smallbtn";
    btnDelete.textContent = "Delete";
    btnDelete.onclick = () => {
      if (!confirm(`Delete "${h.name}"? This won't erase old logs, but removes the habit.`)) return;
      state.habits = state.habits.filter(x => x.id !== h.id);
      saveState();
      renderAll();
    };

    right.appendChild(btnArchive);
    right.appendChild(btnDelete);

    row.appendChild(left);
    row.appendChild(right);
    list.appendChild(row);
  }
}

function renderStats(){
  document.getElementById("levelText").textContent = String(state.totals.level || 1);
  document.getElementById("xpTotalText").textContent = `Total XP: ${state.totals.totalXP || 0}`;
  document.getElementById("bestOverallStreak").textContent = String(state.totals.bestOverallStreak || 0);

  const streaks = document.getElementById("habitStreaks");
  streaks.innerHTML = "";
  const active = state.habits.filter(h => !h.archived);

  if (active.length === 0){
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.textContent = "Add habits to see streaks.";
    streaks.appendChild(empty);
  } else {
    for (const h of active){
      const row = document.createElement("div");
      row.className = "row";
      const left = document.createElement("div");
      left.innerHTML = `<div style="font-weight:900">${h.name}</div><div class="muted">${h.stat} • best ${h.bestStreak||0}</div>`;
      const right = document.createElement("div");
      right.style.fontWeight = "1000";
      right.textContent = String(h.streak || 0);
      row.appendChild(left);
      row.appendChild(right);
      streaks.appendChild(row);
    }
  }
}

function renderRPG(){
  document.getElementById("overallRank").textContent = state.totals.overallRank || "E";

  // Quests
  const active = state.habits.filter(h => !h.archived);
  const questText = document.getElementById("questText");
  if (active.length === 0){
    questText.textContent = "Add habits to generate quests.";
  } else {
    const req = active.length; // complete all non-skipped is your rule
    questText.innerHTML = `Daily Quest: Complete <b>all non-skipped</b> habits.<br/>Weekly Quest: Achieve daily success <b>5 days</b> this week.`;
  }

  // Stats grid
  const grid = document.getElementById("statsGrid");
  grid.innerHTML = "";
  for (const s of STATS){
    const xp = state.totals.statXP?.[s] || 0;
    const lvl = Math.floor(Math.sqrt(xp / 200)) + 1;
    const box = document.createElement("div");
    box.className = "stat";
    box.innerHTML = `<div class="sname">${s}</div><div class="sval">Level ${lvl} • XP ${xp}</div>`;
    grid.appendChild(box);
  }
}

function renderCalendar(){
  const grid = document.getElementById("calendarGrid");
  const detail = document.getElementById("dayDetail");
  grid.innerHTML = "";
  detail.classList.add("hidden");
  detail.innerHTML = "";

  // show last 28 days
  const days = [];
  for (let i=0;i<28;i++){
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d);
  }
  days.reverse();

  for (const d of days){
    const k = todayKey(d);
    const log = state.logs[k];
    const cell = document.createElement("div");
    cell.className = "day";
    const dnum = document.createElement("div");
    dnum.className = "dnum";
    dnum.textContent = d.getDate();

    const meta = document.createElement("div");
    meta.className = "dmeta";

    if (log?.summary?.finalized){
      meta.textContent = `${log.summary.dailyRank} • ${log.summary.xpEarned} XP`;
      if (log.summary.daySucceeded) cell.classList.add("good");
      else cell.classList.add("bad");
      if (log.summary.hadSkip) cell.classList.add("skip");
    } else if (k === todayKey()){
      const sum = computeTodaySummary();
      meta.textContent = `Today: ${sum.rank} • ${sum.xpToday} XP`;
    } else if (log){
      meta.textContent = "Unfinalized";
    } else {
      meta.textContent = "";
    }

    cell.appendChild(dnum);
    cell.appendChild(meta);

    cell.onclick = () => {
      const log2 = state.logs[k];
      detail.classList.remove("hidden");
      detail.innerHTML = `<div class="panel-title">${k}</div>`;

      if (!log2){
        detail.innerHTML += `<div class="muted">No data.</div>`;
        return;
      }
      if (!log2.summary?.finalized){
        detail.innerHTML += `<div class="muted">Not finalized yet (this can happen for past days created before install). It will finalize automatically after midnight once tracked going forward.</div>`;
      } else {
        detail.innerHTML += `<div class="muted">Rank ${log2.summary.dailyRank} • XP ${log2.summary.xpEarned} • ${log2.summary.daySucceeded ? "Success" : "Failed"} ${log2.summary.hadSkip ? "• had skips" : ""}</div>`;
      }

      const stack = document.createElement("div");
      stack.className = "stack";
      const activeHabits = state.habits; // even archived, show if present in log

      for (const h of activeHabits){
        const entry = log2.habits?.[h.id];
        if (!entry) continue;
        const row = document.createElement("div");
        row.className = "row";
        const left = document.createElement("div");
        left.innerHTML = `<div style="font-weight:900">${h.name}</div><div class="muted">${h.stat}</div>`;
        const right = document.createElement("div");
        right.style.fontWeight = "1000";
        right.textContent = entry.status + (entry.value != null ? ` (${entry.value})` : "");
        row.appendChild(left);
        row.appendChild(right);
        stack.appendChild(row);
      }
      detail.appendChild(stack);
    };

    grid.appendChild(cell);
  }
}

function wireTabs(){
  const tabs = Array.from(document.querySelectorAll(".tab"));
  tabs.forEach(btn => {
    btn.addEventListener("click", () => {
      tabs.forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const tab = btn.dataset.tab;

      document.querySelectorAll(".tabview").forEach(v => v.classList.remove("active"));
      document.getElementById(`tab-${tab}`).classList.add("active");

      // re-render views when opened
      renderAll();
    });
  });
}

function wireHabitForm(){
  const form = document.getElementById("habitForm");
  const typeSel = document.getElementById("habitType");
  const targetRow = document.getElementById("targetRow");

  const toggleTarget = () => {
    targetRow.style.display = (typeSel.value === "number") ? "flex" : "none";
  };
  typeSel.addEventListener("change", toggleTarget);
  toggleTarget();

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("habitName").value.trim();
    const group = document.getElementById("habitGroup").value;
    const type = document.getElementById("habitType").value;
    const target = Number(document.getElementById("habitTarget").value || "1");
    const stat = document.getElementById("habitStat").value;

    if (!name) return;

    const habit = {
      id: uid(),
      name,
      group,
      type,
      target: type === "number" ? clamp(target, 1, 999999) : 1,
      stat,
      streak: 0,
      bestStreak: 0,
      archived: false
    };

    state.habits.push(habit);
    saveState();
    form.reset();
    document.getElementById("habitTarget").value = "1";
    document.getElementById("habitType").value = "check";
    renderAll();
  });
}

function renderAll(){
  renderToday();
  renderHabitsManager();
  renderStats();
  renderRPG();
  renderCalendar();
}

let state = loadState();

(function init(){
  wireTabs();
  wireHabitForm();

  // Ensure today log exists
  ensureTodayLog();

  // Process past day if needed (after midnight behavior)
  finalizeDayIfNeeded();

  // Keep UI in sync
  renderAll();

  // Also re-check day boundary on focus
  window.addEventListener("focus", () => {
    finalizeDayIfNeeded();
    renderAll();
  });
})();
