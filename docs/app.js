/* IronPulse AI Frontend Application */

const state = {
  view: "dashboard",
  programs: [],
  workouts: [],
  profile: {},
  loggerExercises: [], // [{ exercise_id, exercise_name_ru, exercise_name_en, sets: [{weight_kg, reps, rpe}] }]
  loggerProgramDayId: null,
  libOffset: 0,
  libTotal: 0,
  libItems: [],
  pickerContext: null, // 'logger' | { type: 'program_day', dayId }
  activeTechExercise: null,
  timerSec: 90,
  timerDefault: 90,
  timerInterval: null,
  aiStrengthCache: null,
};

const DRAFT_KEY = "ironpulse_active_workout_v1";

function saveDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      title: document.getElementById("w-title")?.value || "Силовая тренировка",
      notes: document.getElementById("w-notes")?.value || "",
      program_day_id: state.loggerProgramDayId,
      exercises: state.loggerExercises,
    }));
  } catch (_) {}
}

function restoreDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    if (d && Array.isArray(d.exercises) && d.exercises.length) {
      state.loggerExercises = d.exercises;
      state.loggerProgramDayId = d.program_day_id || null;
      if (d.title) document.getElementById("w-title").value = d.title;
      if (d.notes) document.getElementById("w-notes").value = d.notes;
    }
  } catch (_) {}
}

function playTimerBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.22].forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.18, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.19);
    });
  } catch (_) {}
}

// ---------------- API Helpers ----------------
function getMediaSrc(relPath) {
  if (typeof window.mediaUrl === "function") return window.mediaUrl(relPath);
  return `/api/media/${relPath}`;
}

async function api(url, opts = {}) {
  if (typeof window.STATIC_API_HANDLER === "function") {
    return window.STATIC_API_HANDLER(url, opts);
  }
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 2800);
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function calcLocal1RM(w, r, rpe = 9) {
  w = parseFloat(w) || 0;
  r = parseInt(r, 10) || 0;
  rpe = Math.max(5, Math.min(10, parseFloat(rpe) || 9));
  if (w <= 0 || r <= 0) return 0;
  const eff = r + Math.max(0, 10 - rpe);
  if (eff <= 1) return Math.round(w * 10) / 10;
  const epley = w * (1 + eff / 30);
  const wathen = (100 * w) / (48.8 + 53.8 * Math.exp(-0.075 * eff));
  return Math.round(((epley + wathen) / 2) * 10) / 10;
}

// ---------------- Navigation ----------------
function switchView(view) {
  state.view = view;
  document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
  document.getElementById(`view-${view}`).classList.remove("hidden");
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });

  if (view === "dashboard") loadDashboard();
  if (view === "journal") { loadProgramsForSelect(); loadWorkoutsHistory(); }
  if (view === "programs") loadPrograms();
  if (view === "ai") { loadProfile(); loadAIStrength(); runQuick1RM(); }
  if (view === "scanner") { loadProfile().then(() => calcBodyFatNow()); }
  if (view === "library" && state.libItems.length === 0) loadLibrary(true);
}

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});

function closeModal(id) {
  document.getElementById(id).classList.remove("open");
}

// ---------------- DASHBOARD ----------------
async function loadDashboard() {
  const data = await api("/api/dashboard");
  document.getElementById("dash-name").textContent = data.profile.name || "Атлет";

  const st = data.stats;
  const bwText = data.profile.bodyweight_kg > 0 ? `Ваш вес: ${data.profile.bodyweight_kg} кг` : "Укажите вес в профиле";
  document.getElementById("dash-kpis").innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Уровень силы</div>
      <div class="kpi-value text-accent">${esc(st.overall_level)}</div>
      <div class="kpi-sub">${bwText}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Индекс силы</div>
      <div class="kpi-value text-cyan">${st.dots_score || "—"}</div>
      <div class="kpi-sub">Сумма максимумов: ${st.sbd_total ? st.sbd_total + " кг" : "запишите базу"}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Общий тоннаж</div>
      <div class="kpi-value">${Math.round(st.total_volume_kg).toLocaleString("ru-RU")} кг</div>
      <div class="kpi-sub">${st.total_sets} рабочих подходов · ${st.total_reps} повт.</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Тренировок записано</div>
      <div class="kpi-value">${st.workouts_count}</div>
      <div class="kpi-sub">Личный дневник</div>
    </div>
  `;

  // Volume SVG Bar Chart
  const series = data.volume_series || [];
  const chartEl = document.getElementById("dash-volume-chart");
  if (!series.length) {
    chartEl.innerHTML = `<div style="color:var(--text-dim);padding:40px 0;text-align:center;">Запишите первую тренировку, чтобы увидеть график тоннажа</div>`;
  } else {
    const maxV = Math.max(...series.map((s) => s.volume), 100);
    const w = 520, h = 190, padB = 28, padT = 18;
    const barW = Math.min(44, Math.floor((w - 40) / series.length) - 8);
    const bars = series.map((s, i) => {
      const bh = Math.max(8, Math.round(((s.volume / maxV) * (h - padB - padT))));
      const x = 24 + i * ((w - 40) / series.length);
      const y = h - padB - bh;
      const lbl = s.date.slice(5);
      return `
        <g>
          <rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="6" fill="url(#barGrad)" />
          <text x="${x + barW / 2}" y="${y - 5}" text-anchor="middle" fill="#cbd5e1" font-size="10" font-weight="700">${Math.round(s.volume)}</text>
          <text x="${x + barW / 2}" y="${h - 8}" text-anchor="middle" fill="#64748b" font-size="10">${lbl}</text>
        </g>
      `;
    }).join("");
    chartEl.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;">
        <defs>
          <linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#f43f5e" stop-opacity="0.92" />
            <stop offset="100%" stop-color="#881337" stop-opacity="0.65" />
          </linearGradient>
        </defs>
        <line x1="16" y1="${h - padB}" x2="${w - 16}" y2="${h - padB}" stroke="#27272a" stroke-width="1" />
        <line x1="16" y1="${Math.round((h - padB) / 2)}" x2="${w - 16}" y2="${Math.round((h - padB) / 2)}" stroke="#27272a" stroke-dasharray="4 4" stroke-width="1" />
        ${bars}
      </svg>
    `;
  }

  // Insights
  const insEl = document.getElementById("dash-insights");
  if (!data.insights.length) {
    insEl.innerHTML = `<div style="color:var(--text-dim);">Запишите тренировки с весами — ИИ выявит сильные стороны и дисбалансы.</div>`;
  } else {
    insEl.innerHTML = data.insights.map((ins) => `
      <div class="insight-box ${esc(ins.type)}">
        <div style="font-weight:700;font-size:13.5px;margin-bottom:3px;">${esc(ins.title)}</div>
        <div style="font-size:13px;color:var(--text-muted);">${esc(ins.text)}</div>
      </div>
    `).join("");
  }

  // Calendar
  renderCalendar(data.workout_dates || []);

  // Bodyweight quick chart
  const bws = data.bodyweight_logs || [];
  document.getElementById("dash-bw-latest").textContent = data.profile.bodyweight_kg > 0 ? `${data.profile.bodyweight_kg} кг` : "Не указан";
  document.getElementById("quick-bw-input").placeholder = data.profile.bodyweight_kg > 0 ? `Вес сегодня (текущий ${data.profile.bodyweight_kg} кг)` : "Введите ваш вес (кг)";
  renderLineChart("dash-bw-chart", bws.map((b) => ({ label: b.date.slice(5), value: b.weight_kg })), "кг", "#f43f5e");

  // Top Lifts
  const liftsEl = document.getElementById("dash-top-lifts");
  if (!data.top_lifts.length) {
    liftsEl.innerHTML = `<div style="color:var(--text-dim);">Запишите первую тренировку — здесь появятся ваши рекорды</div>`;
  } else {
    liftsEl.innerHTML = data.top_lifts.map((l) => `
      <div class="row" style="justify-content:space-between;padding:9px 0;border-bottom:1px solid var(--border);">
        <div>
          <div style="font-weight:700;font-size:13.5px;">${esc(l.name_ru)}</div>
          <div style="font-size:12px;color:var(--text-dim);">Последний раз: ${l.last_weight} кг × ${l.last_reps} (тяжесть ${l.last_rpe}/10)</div>
        </div>
        <div style="text-align:right;">
          <div style="font-weight:800;font-size:16px;color:var(--accent);">${l.all_time_1rm} кг</div>
          <div style="font-size:11px;color:var(--text-muted);">Макс. на 1 раз</div>
        </div>
      </div>
    `).join("");
  }

  // Recent Workouts
  const rwEl = document.getElementById("dash-recent-workouts");
  if (!data.recent_workouts.length) {
    rwEl.innerHTML = `<div style="color:var(--text-dim);">Тренировок пока нет</div>`;
  } else {
    rwEl.innerHTML = data.recent_workouts.map((w) => `
      <div class="row" style="justify-content:space-between;padding:9px 0;border-bottom:1px solid var(--border);">
        <div>
          <div style="font-weight:700;font-size:13.5px;">${esc(w.title)}</div>
          <div style="font-size:12px;color:var(--text-dim);">${esc(w.date)} · ${w.duration_min} мин · RPE ${w.mood_rpe}</div>
        </div>
        <span class="pill pill-green">Записано</span>
      </div>
    `).join("");
  }
}

function renderCalendar(workoutDates) {
  const set = new Set(workoutDates);
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const monthNames = ["Январь","Февраль","Март","Апрель","Май","Июнь","Июль","Август","Сентябрь","Октябрь","Ноябрь","Декабрь"];
  document.getElementById("dash-cal-month").textContent = `${monthNames[month]} ${year}`;

  const firstDay = new Date(year, month, 1).getDay(); // 0=Sun
  const startOffset = (firstDay + 6) % 7; // Mon=0
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayStr = now.toISOString().slice(0, 10);

  const heads = ["Пн","Вт","Ср","Чт","Пт","Сб","Вс"].map((h) => `<div class="cal-head">${h}</div>`).join("");
  let cells = "";
  for (let i = 0; i < startOffset; i++) cells += `<div class="cal-cell empty"></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const cls = ["cal-cell"];
    if (set.has(iso)) cls.push("has-workout");
    if (iso === todayStr) cls.push("today");
    cells += `<div class="${cls.join(" ")}" title="${iso}">${d}</div>`;
  }
  document.getElementById("dash-calendar").innerHTML = `<div class="cal-grid">${heads}${cells}</div>`;
}

function renderLineChart(elId, points, unit = "кг", color = "#f43f5e") {
  const el = document.getElementById(elId);
  if (!points || !points.length) {
    el.innerHTML = `<div style="color:var(--text-dim);text-align:center;padding:24px 0;">Пока нет записей для графика</div>`;
    return;
  }
  const w = 500, h = 155, padX = 34, padT = 24, padB = 26;
  const vals = points.map((p) => p.value);
  const minV = Math.min(...vals) * 0.96;
  const maxV = Math.max(...vals) * 1.04 + 0.1;
  const stepX = points.length > 1 ? (w - padX * 2) / (points.length - 1) : 0;

  const coords = points.map((p, i) => {
    const x = points.length > 1 ? padX + i * stepX : w / 2;
    const y = padT + (1 - (p.value - minV) / (maxV - minV)) * (h - padT - padB);
    return { x, y, ...p };
  });

  const poly = coords.map((c) => `${c.x},${c.y}`).join(" ");
  const area = coords.length > 1
    ? `${coords[0].x},${h - padB} ${poly} ${coords[coords.length - 1].x},${h - padB}`
    : "";
  const gradId = `lg_${elId}`;
  const dots = coords.map((c) => `
    <circle cx="${c.x}" cy="${c.y}" r="4" fill="${color}" stroke="#15151a" stroke-width="2" />
    <text x="${c.x}" y="${c.y - 9}" text-anchor="middle" fill="#e4e4e7" font-size="10.5" font-weight="700">${c.value}</text>
    <text x="${c.x}" y="${h - 6}" text-anchor="middle" fill="#71717a" font-size="10">${esc(c.label)}</text>
  `).join("");

  el.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.28" />
          <stop offset="100%" stop-color="${color}" stop-opacity="0.0" />
        </linearGradient>
      </defs>
      <line x1="18" y1="${h - padB}" x2="${w - 18}" y2="${h - padB}" stroke="#27272a" stroke-width="1" />
      ${area ? `<polygon points="${area}" fill="url(#${gradId})" />` : ""}
      ${coords.length > 1 ? `<polyline fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${poly}" />` : ""}
      ${dots}
    </svg>
  `;
}

async function logQuickBodyweight() {
  const inp = document.getElementById("quick-bw-input");
  const wt = parseFloat(inp.value);
  if (!wt || wt < 25 || wt > 250) { toast("Введите корректный вес (кг)"); return; }
  await api("/api/bodyweight", { method: "POST", body: JSON.stringify({ weight_kg: wt }) });
  inp.value = "";
  toast(`⚖️ Вес ${wt} кг записан и синхронизирован с ИИ!`);
  loadDashboard();
}

// ---------------- REST TIMER ----------------
function updateTimerDisplay() {
  const m = String(Math.floor(state.timerSec / 60)).padStart(2, "0");
  const s = String(state.timerSec % 60).padStart(2, "0");
  document.getElementById("timer-display").textContent = `${m}:${s}`;
}

function setTimer(sec) {
  clearInterval(state.timerInterval);
  state.timerInterval = null;
  state.timerSec = sec;
  state.timerDefault = sec;
  document.getElementById("timer-toggle-btn").textContent = "Старт";
  updateTimerDisplay();
}

function toggleTimer() {
  const btn = document.getElementById("timer-toggle-btn");
  if (state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
    btn.textContent = "Старт";
  } else {
    btn.textContent = "Пауза";
    state.timerInterval = setInterval(() => {
      state.timerSec--;
      if (state.timerSec <= 0) {
        clearInterval(state.timerInterval);
        state.timerInterval = null;
        state.timerSec = 0;
        btn.textContent = "Старт";
        playTimerBeep();
        toast("⏱️ Отдых закончен! Пора делать следующий подход!");
      }
      updateTimerDisplay();
    }, 1000);
  }
}

function startRestTimerAuto(sec = 90) {
  const toggle = document.getElementById("auto-timer-toggle");
  if (!toggle || !toggle.checked) return;
  setTimer(sec);
  toggleTimer();
}

function resetTimer() {
  setTimer(state.timerDefault);
}

// ---------------- WORKOUT JOURNAL / LOGGER ----------------
async function loadProgramsForSelect() {
  state.programs = await api("/api/programs");
  const sel = document.getElementById("logger-program-select");
  const curVal = sel.value;
  sel.innerHTML = `<option value="">Загрузить день из программы...</option>`;
  state.programs.forEach((p) => {
    (p.days || []).forEach((d) => {
      const opt = document.createElement("option");
      opt.value = d.id;
      opt.textContent = `${p.name} — ${d.name}`;
      sel.appendChild(opt);
    });
  });
  sel.value = curVal;
}

async function fetchLastExerciseHint(exObj) {
  if (!exObj.exercise_id) return;
  try {
    const info = await api(`/api/exercises/${encodeURIComponent(exObj.exercise_id)}/last`);
    exObj.ai_target = info.ai_target;
    exObj.last_sets = info.last_sets || [];
    exObj.all_time_1rm = info.all_time_1rm || 0;
    // Smart auto-fill if all weights are currently 0 and we have history
    if (info.ai_target && exObj.sets.every((s) => !s.weight_kg)) {
      exObj.sets.forEach((s) => {
        s.weight_kg = info.ai_target.weight_kg;
        s.reps = info.ai_target.reps;
      });
    }
    renderLoggerExercises();
  } catch (_) {}
}

function startProgramDayInJournal(dayId) {
  let foundDay = null;
  for (const p of state.programs) {
    const d = (p.days || []).find((x) => x.id === dayId);
    if (d) { foundDay = d; break; }
  }
  if (!foundDay) return;

  state.loggerProgramDayId = foundDay.id;
  document.getElementById("w-title").value = foundDay.name;
  state.loggerExercises = (foundDay.exercises || []).map((ex) => {
    const count = Math.max(1, ex.target_sets || 3);
    const repNum = parseInt(String(ex.target_reps || "8").split("-")[0], 10) || 8;
    const sets = [];
    for (let i = 0; i < count; i++) {
      sets.push({ weight_kg: ex.target_weight || 0, reps: repNum, rpe: 8.5, completed: false, is_warmup: false });
    }
    return {
      exercise_id: ex.exercise_id,
      exercise_name_ru: ex.exercise_name_ru,
      exercise_name_en: ex.exercise_name_en || "",
      rest_sec: ex.rest_sec || 120,
      sets,
    };
  });
  switchView("journal");
  renderLoggerExercises();
  // Fetch smart AI suggestions for each exercise in parallel
  state.loggerExercises.forEach((exObj) => fetchLastExerciseHint(exObj));
  toast(`⚡ Загружен план: ${foundDay.name} (подтягиваю ИИ-веса...)`);
}

function loadSelectedProgramDay() {
  const id = parseInt(document.getElementById("logger-program-select").value, 10);
  if (!id) { toast("Выберите день программы из списка"); return; }
  startProgramDayInJournal(id);
}

function addExerciseToLogger(ex) {
  const exObj = {
    exercise_id: ex.id,
    exercise_name_ru: ex.name_ru,
    exercise_name_en: ex.name_en,
    rest_sec: 120,
    sets: [
      { weight_kg: 0, reps: 10, rpe: 8.0, completed: false, is_warmup: false },
      { weight_kg: 0, reps: 10, rpe: 8.5, completed: false, is_warmup: false },
      { weight_kg: 0, reps: 10, rpe: 9.0, completed: false, is_warmup: false },
    ],
  };
  state.loggerExercises.push(exObj);
  renderLoggerExercises();
  fetchLastExerciseHint(exObj);
}

function applyAITargetToEx(eIdx) {
  const ex = state.loggerExercises[eIdx];
  if (!ex || !ex.ai_target) return;
  ex.sets.forEach((s) => {
    if (!s.is_warmup) {
      s.weight_kg = ex.ai_target.weight_kg;
      s.reps = ex.ai_target.reps;
    }
  });
  renderLoggerExercises();
  toast(`⚡ Применена ИИ-цель: ${ex.ai_target.weight_kg} кг × ${ex.ai_target.reps}`);
}

function addWarmupSets(eIdx) {
  const ex = state.loggerExercises[eIdx];
  const workSet = ex.sets.find((s) => !s.is_warmup && s.weight_kg > 0);
  const workWt = workSet ? workSet.weight_kg : (ex.ai_target ? ex.ai_target.weight_kg : 40);
  const w1 = Math.max(0, Math.round((workWt * 0.5) / 2.5) * 2.5);
  const w2 = Math.max(0, Math.round((workWt * 0.75) / 2.5) * 2.5);
  ex.sets.unshift(
    { weight_kg: w1, reps: 8, rpe: 6.0, completed: false, is_warmup: true },
    { weight_kg: w2, reps: 4, rpe: 7.0, completed: false, is_warmup: true }
  );
  renderLoggerExercises();
  toast(`🔥 Добавлена разминка: ${w1} кг×8 и ${w2} кг×4`);
}

function stepWeight(eIdx, sIdx, delta) {
  const s = state.loggerExercises[eIdx].sets[sIdx];
  s.weight_kg = Math.max(0, Math.round(((parseFloat(s.weight_kg) || 0) + delta) * 10) / 10);
  renderLoggerExercises();
}

function toggleSetDone(eIdx, sIdx) {
  const ex = state.loggerExercises[eIdx];
  const s = ex.sets[sIdx];
  s.completed = !s.completed;
  renderLoggerExercises();
  if (s.completed) {
    startRestTimerAuto(s.is_warmup ? 60 : (ex.rest_sec || 120));
  }
}

function renderLoggerExercises() {
  saveDraft();
  const box = document.getElementById("logger-exercises-list");
  if (!state.loggerExercises.length) {
    box.innerHTML = `
      <div style="text-align:center;padding:28px;border:1px dashed var(--border-light);border-radius:12px;color:var(--text-muted);">
        Нажмите <strong>«+ Добавить упражнение»</strong> или выберите готовый день из программы выше.
      </div>
    `;
    updateLoggerSummary();
    return;
  }

  box.innerHTML = state.loggerExercises.map((ex, eIdx) => {
    const lastStr = ex.last_sets && ex.last_sets.length
      ? `Прошлый раз: <strong>${ex.last_sets[0].weight_kg} кг × ${ex.last_sets[0].reps}</strong>`
      : "";
    const aiStr = ex.ai_target
      ? `ИИ советует: <strong style="color:var(--accent);">${ex.ai_target.weight_kg} кг × ${ex.ai_target.reps}</strong>`
      : "";
    const hintHtml = (lastStr || aiStr) ? `
      <div class="ai-hint-bar">
        <div>🧠 ${[lastStr, aiStr].filter(Boolean).join(" &nbsp;·&nbsp; ")}</div>
        ${ex.ai_target ? `<button class="btn btn-sm btn-cyan" onclick="applyAITargetToEx(${eIdx})">⚡ Применить ИИ-вес</button>` : ""}
      </div>
    ` : "";

    return `
    <div class="logger-ex-card">
      <div class="row" style="justify-content:space-between;">
        <div>
          <span style="font-weight:800;font-size:15px;">${esc(ex.exercise_name_ru)}</span>
          <span style="font-size:12px;color:var(--text-dim);margin-left:8px;">${esc(ex.exercise_name_en)}</span>
        </div>
        <div class="row">
          ${ex.exercise_id ? `<button class="btn btn-sm btn-cyan" onclick="openTechModal('${esc(ex.exercise_id)}')">🎬 2D Техника</button>` : ""}
          <button class="btn btn-sm" onclick="addWarmupSets(${eIdx})">🔥 + Разминка</button>
          <button class="btn btn-sm" onclick="addSetToLogger(${eIdx})">+ Подход</button>
          <button class="btn btn-sm btn-danger" onclick="removeLoggerEx(${eIdx})">✕</button>
        </div>
      </div>
      ${hintHtml}

      <table class="set-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Вес (кг)</th>
            <th>Повт.</th>
            <th title="7 = легко, 8 = запас 2 раза, 9 = тяжело, 10 = до отказа">Тяжесть (1–10)</th>
            <th>Макс. (1 раз)</th>
            <th>Готово</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${ex.sets.map((s, sIdx) => {
            const est = s.is_warmup ? 0 : calcLocal1RM(s.weight_kg, s.reps, s.rpe);
            const rowCls = [s.completed ? "set-done" : "", s.is_warmup ? "set-warmup" : ""].join(" ");
            return `
              <tr class="${rowCls}">
                <td style="font-weight:700;color:${s.is_warmup ? "var(--amber)" : "var(--text-dim)"};">${s.is_warmup ? "W" : sIdx + 1}</td>
                <td>
                  <div class="row" style="gap:3px;flex-wrap:nowrap;">
                    <button class="step-btn" onclick="stepWeight(${eIdx},${sIdx},-2.5)">-2.5</button>
                    <input type="number" step="0.5" min="0" value="${s.weight_kg}" oninput="updateLoggerSet(${eIdx},${sIdx},'weight_kg',this.value)" />
                    <button class="step-btn" onclick="stepWeight(${eIdx},${sIdx},2.5)">+2.5</button>
                  </div>
                </td>
                <td><input type="number" min="0" value="${s.reps}" oninput="updateLoggerSet(${eIdx},${sIdx},'reps',this.value)" /></td>
                <td><input type="number" step="0.5" min="5" max="10" value="${s.rpe}" oninput="updateLoggerSet(${eIdx},${sIdx},'rpe',this.value)" /></td>
                <td id="est-${eIdx}-${sIdx}" style="font-weight:700;color:var(--accent);">${est > 0 ? est + " кг" : (s.is_warmup ? "разм." : "—")}</td>
                <td><button class="btn-check ${s.completed ? "done" : ""}" onclick="toggleSetDone(${eIdx},${sIdx})" title="Отметить подход и запустить таймер отдыха">✓</button></td>
                <td><button class="btn btn-sm btn-danger" onclick="removeLoggerSet(${eIdx},${sIdx})">×</button></td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    </div>
  `;
  }).join("");
  updateLoggerSummary();
}

function updateLoggerSet(eIdx, sIdx, field, val) {
  const s = state.loggerExercises[eIdx].sets[sIdx];
  s[field] = parseFloat(val) || 0;
  const est = s.is_warmup ? 0 : calcLocal1RM(s.weight_kg, s.reps, s.rpe);
  const cell = document.getElementById(`est-${eIdx}-${sIdx}`);
  if (cell) cell.textContent = est > 0 ? `${est} кг` : (s.is_warmup ? "разм." : "—");
  updateLoggerSummary();
  saveDraft();
}

function addSetToLogger(eIdx) {
  const sets = state.loggerExercises[eIdx].sets;
  const last = sets[sets.length - 1] || { weight_kg: 0, reps: 10, rpe: 8.5 };
  sets.push({ weight_kg: last.weight_kg, reps: last.reps, rpe: last.rpe, completed: false, is_warmup: false });
  renderLoggerExercises();
}

function removeLoggerSet(eIdx, sIdx) {
  state.loggerExercises[eIdx].sets.splice(sIdx, 1);
  renderLoggerExercises();
}

function removeLoggerEx(eIdx) {
  state.loggerExercises.splice(eIdx, 1);
  renderLoggerExercises();
}

function clearLogger() {
  state.loggerExercises = [];
  state.loggerProgramDayId = null;
  document.getElementById("w-notes").value = "";
  localStorage.removeItem(DRAFT_KEY);
  renderLoggerExercises();
}

function updateLoggerSummary() {
  let setsCount = 0, vol = 0;
  state.loggerExercises.forEach((ex) => {
    ex.sets.forEach((s) => {
      if (s.reps > 0 && !s.is_warmup) {
        setsCount++;
        vol += (s.weight_kg || 0) * (s.reps || 0);
      }
    });
  });
  document.getElementById("logger-summary").textContent = `Рабочих подходов: ${setsCount} · Тоннаж: ${Math.round(vol).toLocaleString("ru-RU")} кг (черновик автосохранён)`;
}

async function saveWorkout() {
  const sets = [];
  state.loggerExercises.forEach((ex) => {
    ex.sets.forEach((s, idx) => {
      if ((s.reps || 0) > 0) {
        sets.push({
          exercise_id: ex.exercise_id,
          exercise_name_ru: ex.exercise_name_ru,
          exercise_name_en: ex.exercise_name_en,
          set_number: idx + 1,
          weight_kg: parseFloat(s.weight_kg) || 0,
          reps: parseInt(s.reps, 10) || 0,
          rpe: parseFloat(s.rpe) || 8.5,
          is_warmup: !!s.is_warmup,
          completed: true,
        });
      }
    });
  });

  if (!sets.length) {
    toast("Добавьте хотя бы один выполненный подход!");
    return;
  }

  await api("/api/workouts", {
    method: "POST",
    body: JSON.stringify({
      title: document.getElementById("w-title").value || "Тренировка",
      date: document.getElementById("w-date").value,
      duration_min: parseInt(document.getElementById("w-duration").value, 10) || 60,
      mood_rpe: parseFloat(document.getElementById("w-mood").value) || 8.0,
      notes: document.getElementById("w-notes").value,
      program_day_id: state.loggerProgramDayId,
      sets,
    }),
  });

  toast("✅ Тренировка сохранена! ИИ пересчитал ваши силовые.");
  clearLogger();
  loadWorkoutsHistory();
}

async function loadWorkoutsHistory() {
  const list = await api("/api/workouts");
  state.workouts = list;
  document.getElementById("history-count-pill").textContent = `${list.length} записей`;
  const box = document.getElementById("workout-history-list");
  if (!list.length) {
    box.innerHTML = `<div style="color:var(--text-dim);">История тренировок пока пуста</div>`;
    return;
  }

  box.innerHTML = list.map((w) => {
    // Group sets by exercise
    const grouped = {};
    (w.sets || []).forEach((s) => {
      const k = s.exercise_name_ru;
      if (!grouped[k]) grouped[k] = [];
      grouped[k].push(s);
    });
    const exRows = Object.entries(grouped).map(([name, sets]) => {
      const setStr = sets.map((s) => `${s.weight_kg}кг×${s.reps} <span style="color:var(--text-dim)">(RPE ${s.rpe})</span>`).join(" &nbsp;|&nbsp; ");
      const best1rm = Math.max(...sets.map((s) => s.est_1rm || 0));
      return `
        <div style="padding:6px 0;border-bottom:1px solid rgba(35,45,66,0.5);font-size:13px;">
          <div class="row" style="justify-content:space-between;">
            <strong>${esc(name)}</strong>
            ${best1rm > 0 ? `<span class="pill pill-green">1ПМ: ${best1rm} кг</span>` : ""}
          </div>
          <div style="color:var(--text-muted);margin-top:3px;">${setStr}</div>
        </div>
      `;
    }).join("");

    return `
      <div class="logger-ex-card">
        <div class="row" style="justify-content:space-between;margin-bottom:8px;">
          <div>
            <span style="font-weight:800;font-size:15px;">${esc(w.title)}</span>
            <span class="pill" style="margin-left:8px;">📅 ${esc(w.date)}</span>
            <span class="pill pill-cyan" style="margin-left:4px;">${Math.round(w.total_volume)} кг тоннаж</span>
          </div>
          <button class="btn btn-sm btn-danger" onclick="deleteWorkout(${w.id})">Удалить</button>
        </div>
        ${w.notes ? `<div style="font-size:12.5px;color:var(--amber);margin-bottom:8px;">📝 ${esc(w.notes)}</div>` : ""}
        ${exRows}
      </div>
    `;
  }).join("");
}

async function deleteWorkout(id) {
  if (!confirm("Удалить эту запись тренировки?")) return;
  await api(`/api/workouts/${id}`, { method: "DELETE" });
  toast("Запись удалена");
  loadWorkoutsHistory();
}

// ---------------- PROGRAMS ----------------
async function loadPrograms() {
  state.programs = await api("/api/programs");
  const box = document.getElementById("programs-container");
  if (!state.programs.length) {
    box.innerHTML = `<div class="card" style="text-align:center;color:var(--text-muted);">У вас пока нет программ. Создайте первую!</div>`;
    return;
  }

  box.innerHTML = state.programs.map((p) => `
    <div class="card mb-12">
      <div class="row" style="justify-content:space-between;align-items:flex-start;">
        <div>
          <h2 style="font-size:19px;font-weight:800;">${esc(p.name)}</h2>
          <div style="font-size:13px;color:var(--text-muted);margin-top:2px;">${esc(p.description || "Персональная программа тренировок")}</div>
        </div>
        <div class="row">
          <button class="btn btn-sm btn-cyan" onclick="addDayToProgram(${p.id})">+ Добавить день</button>
          <button class="btn btn-sm btn-danger" onclick="deleteProgram(${p.id})">Удалить программу</button>
        </div>
      </div>

      <div class="grid-3 mt-18">
        ${(p.days || []).map((d) => `
          <div style="background:var(--bg-elev);border:1px solid var(--border);border-radius:12px;padding:15px;display:flex;flex-direction:column;">
            <div class="row" style="justify-content:space-between;margin-bottom:8px;">
              <div style="font-weight:800;font-size:14.5px;">${esc(d.name)}</div>
              <button class="btn btn-sm btn-danger" onclick="deleteProgramDay(${d.id})">×</button>
            </div>
            <div style="flex:1;">
              ${(d.exercises || []).length ? d.exercises.map((ex) => `
                <div style="padding:7px 0;border-bottom:1px solid var(--border);font-size:13px;">
                  <div class="row" style="justify-content:space-between;">
                    <span style="font-weight:600;cursor:pointer;color:var(--text);" onclick="openTechModal('${esc(ex.exercise_id)}')">${esc(ex.exercise_name_ru)}</span>
                    <button style="background:none;border:none;color:var(--text-dim);cursor:pointer;" onclick="deleteProgramExercise(${ex.id})">✕</button>
                  </div>
                  <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
                    ${ex.target_sets} × ${esc(ex.target_reps)} ${ex.target_weight > 0 ? `· <strong>${ex.target_weight} кг</strong>` : ""} · отдых ${ex.rest_sec}с
                  </div>
                </div>
              `).join("") : `<div style="font-size:12.5px;color:var(--text-dim);padding:12px 0;">Нет упражнений</div>`}
            </div>
            <div class="row mt-12" style="justify-content:space-between;">
              <button class="btn btn-sm" onclick="openExercisePicker({type:'program_day', dayId:${d.id}})">+ Упражнение</button>
              <button class="btn btn-sm btn-primary" onclick="startProgramDayInJournal(${d.id})">▶ Начать</button>
            </div>
          </div>
        `).join("")}
      </div>
    </div>
  `).join("");
}

function openNewProgramModal() {
  document.getElementById("np-name").value = "";
  document.getElementById("np-desc").value = "";
  document.getElementById("program-modal").classList.add("open");
}

function openAIProgramModal() {
  document.getElementById("ai-program-modal").classList.add("open");
}

async function generateAIProgram() {
  const goal = document.getElementById("aip-goal").value;
  const days_per_week = parseInt(document.getElementById("aip-days").value, 10) || 3;
  const equipment = document.getElementById("aip-equip").value;
  const injuries = [...document.querySelectorAll("#aip-injuries input:checked")].map((i) => i.value);
  const res = await api("/api/ai/generate-program", {
    method: "POST",
    body: JSON.stringify({ goal, days_per_week, equipment, injuries }),
  });
  closeModal("ai-program-modal");
  toast(`⚡ Создана ИИ-программа: ${res.name}`);
  loadPrograms();
}

async function createProgram() {
  const name = document.getElementById("np-name").value.trim();
  if (!name) { toast("Введите название программы"); return; }
  const daysCount = Math.max(1, Math.min(7, parseInt(document.getElementById("np-days").value, 10) || 3));
  const days = [];
  for (let i = 1; i <= daysCount; i++) {
    days.push({ name: `День ${i}`, focus: "Силовая", exercises: [] });
  }
  await api("/api/programs", {
    method: "POST",
    body: JSON.stringify({
      name,
      description: document.getElementById("np-desc").value.trim(),
      days_per_week: daysCount,
      days,
    }),
  });
  closeModal("program-modal");
  toast("Программа создана!");
  loadPrograms();
}

async function addDayToProgram(progId) {
  const name = prompt("Название тренировочного дня:", "Новый день");
  if (!name) return;
  await api(`/api/programs/${progId}/days`, { method: "POST", body: JSON.stringify({ name }) });
  loadPrograms();
}

async function deleteProgram(id) {
  if (!confirm("Удалить программу целиком?")) return;
  await api(`/api/programs/${id}`, { method: "DELETE" });
  loadPrograms();
}

async function deleteProgramDay(id) {
  if (!confirm("Удалить этот день из программы?")) return;
  await api(`/api/days/${id}`, { method: "DELETE" });
  loadPrograms();
}

async function deleteProgramExercise(id) {
  await api(`/api/program-exercises/${id}`, { method: "DELETE" });
  loadPrograms();
}

// ---------------- PERSISTENT PRO PERSONAL TRAINER CHAT & STRICT BAN ENGINE ----------------
const PROG_CHAT_STORAGE_KEY = "ironpulse_prog_trainer_v2";
let progChatHistory = [];
let currentProgVariants = [];
let rememberedBans = {};

function loadProgChatState() {
  try {
    const raw = localStorage.getItem(PROG_CHAT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      progChatHistory = Array.isArray(parsed.history) ? parsed.history : [];
      currentProgVariants = Array.isArray(parsed.variants) ? parsed.variants : [];
      rememberedBans = parsed.bans || {};
    }
  } catch (_) {}
  renderProgChatMessages();
  renderProgBansBar();
  renderProgVariants();
}

function saveProgChatState() {
  try {
    localStorage.setItem(
      PROG_CHAT_STORAGE_KEY,
      JSON.stringify({ history: progChatHistory.slice(-30), variants: currentProgVariants, bans: rememberedBans })
    );
  } catch (_) {}
}

function clearProgChat() {
  progChatHistory = [];
  currentProgVariants = [];
  rememberedBans = {};
  localStorage.removeItem(PROG_CHAT_STORAGE_KEY);
  renderProgChatMessages();
  renderProgBansBar();
  renderProgVariants();
  toast("Чат с тренером и список запретов очищены");
}

function renderProgChatMessages() {
  const box = document.getElementById("prog-chat-messages");
  if (!box) return;
  if (!progChatHistory.length) {
    box.innerHTML = `
      <div class="chat-msg ai">
        Привет! Я твой <strong>персональный тренер IronPulse</strong> — я запоминаю весь наш диалог и все твои ограничения.<br/><br/>
        Напиши прямо сейчас: <strong>что хочешь прокачать, сколько раз в неделю ходишь, что тебе СТРОГО НЕЛЬЗЯ делать (например: «нельзя становую и присед», «болят колени», «нет штанги»)</strong> — и я соберу для тебя 2 продуманных про-варианта без запрещённых движений!
      </div>
    `;
    return;
  }
  box.innerHTML = progChatHistory
    .map((m) => `<div class="chat-msg ${m.role === "user" ? "user" : "ai"}">${esc(m.text).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br/>")}</div>`)
    .join("");
  box.scrollTop = box.scrollHeight;
}

function renderProgBansBar() {
  const bar = document.getElementById("prog-bans-bar");
  if (!bar) return;
  const labels = {
    deadlift: "Становая / румынская тяга",
    squat: "Приседания",
    lunge: "Выпады",
    bench_barbell: "Жим штанги лёжа",
    barbell: "Упражнения со штангой",
    pullup: "Подтягивания",
    lower_back: "Осевая нагрузка на поясницу",
    knees: "Ударная нагрузка на колени",
    shoulders: "Тяжёлые жимы/брусья на плечи",
  };
  const active = Object.keys(rememberedBans).filter((k) => rememberedBans[k]);
  if (!active.length) {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = `<strong>🚫 Тренер запомнил ваши запреты (строго исключены из всех вариантов):</strong> ` +
    active.map((k) => `<span class="pill pill-red" style="margin:2px 3px;">${labels[k] || k}</span>`).join("");
}

function extractBansFromText(fullText, profileInjuries = []) {
  const ql = fullText.toLowerCase();
  const hasNeg = (kw) => {
    const p1 = new RegExp(`(нельз|без|запрещ|убер|убрат|исключ|не\\s+буду|не\\s+хочу|не\\s+могу|не\\s+делаю|не\\s+люблю|противопоказ|болит|боль)[^.\\n,;!]{0,45}(${kw})`, "i");
    const p2 = new RegExp(`(${kw})[^.\\n,;!]{0,30}(нельз|запрещ|убер|исключ|не\\s+буду|не\\s+хочу|не\\s+могу|не\\s+делаю|не\\s+люблю|противопоказ|болит)`, "i");
    return p1.test(ql) || p2.test(ql);
  };

  const bans = { ...rememberedBans };
  if (hasNeg("станов|румынск|мертв|deadlift")) bans.deadlift = true;
  if (hasNeg("присед|squat")) bans.squat = true;
  if (hasNeg("выпад|lunge")) bans.lunge = true;
  if (hasNeg("жим\\s+штан|жим\\s+л[её]жа|bench")) bans.bench_barbell = true;
  if (hasNeg("штан|гриф") || /только\s+гантел|дома\s+с\s+гантел/.test(ql)) bans.barbell = true;
  if (hasNeg("подтягив|турник")) bans.pullup = true;
  if (/поясниц|грыж|протруз/.test(ql) || profileInjuries.includes("lower_back")) {
    bans.lower_back = true;
    bans.deadlift = true;
  }
  if (/колен|мениск/.test(ql) || profileInjuries.includes("knees")) {
    bans.knees = true;
  }
  if (/плеч.*бол|бол.*плеч|импинджмент/.test(ql) || profileInjuries.includes("shoulders")) {
    bans.shoulders = true;
  }
  return bans;
}

function isExerciseBanned(ex, bans) {
  const txt = `${ex.exercise_name_ru || ""} ${ex.exercise_name_en || ""}`.toLowerCase();
  if (bans.deadlift && /станов|румынск|deadlift|тяга на прямых/.test(txt)) return "deadlift";
  if (bans.squat && /присед|squat/.test(txt)) return "squat";
  if (bans.lunge && /выпад|lunge/.test(txt)) return "lunge";
  if (bans.bench_barbell && /жим штанги л[её]жа|barbell bench/.test(txt)) return "bench_barbell";
  if (bans.barbell && /штан|barbell|гриф/.test(txt)) return "barbell";
  if (bans.pullup && /подтягив|pull-up|chin-up/.test(txt)) return "pullup";
  return null;
}

function getSafeReplacement(reason, bans, repRange = "8-12", rest = 100) {
  const mk = (id, ru, en, sets = 4, reps = repRange) => ({
    exercise_id: id, exercise_name_ru: ru, exercise_name_en: en, target_sets: sets, target_reps: reps, target_weight: 0, rest_sec: rest, included: true,
  });
  if (reason === "deadlift") {
    return mk("0586", "Сгибания ног лёжа в тренажёре (бицепс бедра без нагрузки на поясницу)", "lever lying leg curl", 4, "10-12");
  }
  if (reason === "squat") {
    return bans.knees
      ? mk("1409", "Ягодичный мост (мощная работа ног и ягодиц без нагрузки на колени)", "barbell glute bridge", 4, "10-12")
      : mk("0739", "Жим ногами под углом 45° (безопасная замена приседаниям)", "sled 45° leg press", 4, "10-12");
  }
  if (reason === "lunge") {
    return mk("0585", "Разгибания ног сидя в тренажёре (изоляция квадрицепса)", "lever leg extension", 3, "12-15");
  }
  if (reason === "bench_barbell" || reason === "barbell") {
    return mk("0314", "Жим гантелей на наклонной скамье 30° (безопаснее для плеч)", "dumbbell incline bench press", 4, repRange);
  }
  if (reason === "pullup") {
    return mk("0150", "Тяга верхнего блока к груди широким хватом", "cable bar lateral pulldown", 4, "10-12");
  }
  return mk("0334", "Махи гантелями в стороны (средние дельты)", "dumbbell lateral raise", 3, "12-15");
}

function enforceBansOnVariants(variants, bans) {
  return (variants || []).map((v) => ({
    ...v,
    days: (v.days || []).map((d) => {
      const seenIds = new Set();
      const cleaned = [];
      for (const ex of d.exercises || []) {
        const banReason = isExerciseBanned(ex, bans);
        const finalEx = banReason ? getSafeReplacement(banReason, bans, ex.target_reps || "8-12", ex.rest_sec || 100) : { ...ex, included: true };
        const key = finalEx.exercise_id || finalEx.exercise_name_ru;
        if (!seenIds.has(key)) {
          seenIds.add(key);
          cleaned.push(finalEx);
        }
      }
      return { ...d, exercises: cleaned };
    }),
  }));
}

function sendProgPrompt(text) {
  document.getElementById("prog-chat-input").value = text;
  sendProgChat();
}

function buildProLocalVariants(allUserText, bans) {
  const ql = allUserText.toLowerCase();
  const daysMatch = ql.match(/([2-5])\s*(раз|дн|трен)/);
  const daysCount = daysMatch ? parseInt(daysMatch[1], 10) : 3;
  const isHome = /дом|только гантел/.test(ql) || bans.barbell;
  const isFatloss = /похуд|рельеф|сушк|жир/.test(ql);
  const isStrength = /сил|веса/.test(ql);
  const repRange = isFatloss ? "12-15" : isStrength ? "5-8" : "8-12";
  const rest = isFatloss ? 75 : isStrength ? 150 : 105;

  const ex = (id, ru, en, sets = 3, reps = repRange) => ({
    exercise_id: id, exercise_name_ru: ru, exercise_name_en: en, target_sets: sets, target_reps: reps, target_weight: 0, rest_sec: rest, included: true,
  });

  // Pro-level exercise pools strictly respecting all bans
  const chestPool = isHome || bans.shoulders || bans.bench_barbell
    ? [
        ex("0314", "Жим гантелей на наклонной скамье 30° (акцент на верх груди)", "dumbbell incline bench press", 4),
        ex("0289", "Жим гантелей на горизонтальной скамье (контроль 3 сек вниз)", "dumbbell bench press", 3),
        ex("0308", "Разведение гантелей лёжа (глубокое растяжение грудных)", "dumbbell fly", 3, "12-15"),
      ]
    : [
        ex("0025", "Жим штанги лёжа (база на силу и объём груди)", "barbell bench press", 4),
        ex("0314", "Жим гантелей на наклонной 30° (верх груди)", "dumbbell incline bench press", 3),
        ex("0155", "Сведения рук в кроссовере (пиковое прожимание)", "cable cross-over variation", 3, "12-15"),
      ];

  const backPool = isHome
    ? [
        ex("0293", "Тяга гантели с упором рукой в скамью (0 нагрузки на поясницу)", "dumbbell bent over row", 4),
        ex("0376", "Тяга двух гантелей лёжа грудью на наклонной скамье", "dumbbell incline row", 4),
        ex("0406", "Шраги с гантелями (трапеции и верх спины)", "dumbbell shrug", 3, "12-15"),
      ]
    : [
        bans.pullup
          ? ex("0150", "Тяга верхнего блока к груди (ширина спины)", "cable bar lateral pulldown", 4)
          : ex("0652", "Подтягивания широким/средним хватом (широчайшие)", "pull-up", 4),
        ex("0861", "Тяга горизонтального блока сидя к поясу (толщина спины)", "cable seated row", 4),
        ex("0293", "Тяга гантели одной рукой с упором в скамью (безопасно для спины)", "dumbbell bent over row", 3),
      ];

  const legsPool = [];
  if (!bans.squat && !isHome && !bans.lower_back) {
    legsPool.push(ex("0043", "Приседания со штангой (контроль глубины)", "barbell full squat", 4));
  } else if (!isHome) {
    legsPool.push(ex("0739", "Жим ногами 45° (спина прижата — мощная замена приседу)", "sled 45° leg press", 4, "10-12"));
  }
  if (!bans.deadlift && !bans.lower_back && !isHome) {
    legsPool.push(ex("0085", "Румынская тяга со штангой (задняя поверхность бедра)", "barbell romanian deadlift", 4));
  } else if (!isHome) {
    legsPool.push(ex("0586", "Сгибания ног лёжа в тренажёре (бицепс бедра без становой)", "lever lying leg curl", 4, "10-12"));
  }
  if (!isHome) {
    legsPool.push(ex("0585", "Разгибания ног сидя в тренажёре (квадрицепс с паузой 1 сек)", "lever leg extension", 3, "12-15"));
  } else if (!bans.lunge && !bans.knees) {
    legsPool.push(ex("0336", "Болгарские / классические выпады с гантелями", "dumbbell lunge", 4, "10-12"));
  }
  if (legsPool.length < 2) {
    legsPool.push(ex("1409", "Ягодичный мост с акцентом на сжатие вверху", "glute bridge", 4, "12-15"));
  }
  legsPool.push(ex("0417", "Подъёмы на носки стоя (икры, пауза внизу 1 сек)", "dumbbell standing calf raise", 3, "15-20"));

  const deltsArmsPool = [
    ex("0334", "Махи гантелями в стороны (ширина плеч, локти чуть согнуты)", "dumbbell lateral raise", 4, "12-15"),
    ex("0203", "Тяга каната к лицу Face Pull (задняя дельта + здоровье плеч)", "cable face pull", 3, "15"),
    ex("0294", "Сгибания рук с гантелями с супинацией (бицепс)", "dumbbell biceps curl", 3, "10-12"),
    ex("0313", "Сгибания «Молотки» (брахиалис + предплечья)", "dumbbell hammer curl", 3, "10-12"),
    ex("0200", "Разгибания на трицепс в блоке с канатом", "cable pushdown (with rope attachment)", 3, "10-12"),
    ex("0001", "Скручивания на пресс с выдохом на усилии", "3/4 sit-up", 3, "15-20"),
  ];

  const v1Days =
    daysCount >= 4
      ? [
          { name: "День 1 — Верх A (Грудь + Плечи + Трицепс)", exercises: [chestPool[0], chestPool[1], deltsArmsPool[0], deltsArmsPool[4]] },
          { name: "День 2 — Ноги и Кор (Безопасный силовой объём)", exercises: [...legsPool.slice(0, 3), deltsArmsPool[5]] },
          { name: "День 3 — Верх B (Спина + Задняя дельта + Бицепс)", exercises: [backPool[0], backPool[1], deltsArmsPool[1], deltsArmsPool[2], deltsArmsPool[3]] },
          { name: "День 4 — Добивка акцентов (Грудь / Спина / Плечи)", exercises: [chestPool[2] || chestPool[0], backPool[2] || backPool[0], deltsArmsPool[0], deltsArmsPool[5]] },
        ]
      : [
          { name: "День 1 — Жим (Грудь, Плечи, Трицепс)", exercises: [chestPool[0], chestPool[1], deltsArmsPool[0], deltsArmsPool[4]] },
          { name: "День 2 — Тяга (Спина, Задняя дельта, Бицепс)", exercises: [backPool[0], backPool[1], deltsArmsPool[1], deltsArmsPool[2], deltsArmsPool[3]] },
          { name: "День 3 — Ноги и Пресс (без запрещённых движений)", exercises: [...legsPool.slice(0, 3), deltsArmsPool[5]] },
        ].slice(0, daysCount);

  const v2Days = [
    { name: "День 1 — Грудь + Спина (Антагонисты — мощный пампинг)", exercises: [chestPool[0], backPool[0], chestPool[1], backPool[1]] },
    { name: "День 2 — Ноги + Плечи + Пресс", exercises: [...legsPool.slice(0, 2), deltsArmsPool[0], deltsArmsPool[1], deltsArmsPool[5]] },
    { name: "День 3 — Руки (Бицепс/Трицепс) + Верх спины и груди", exercises: [chestPool[2] || chestPool[0], backPool[2] || backPool[0], deltsArmsPool[2], deltsArmsPool[4], deltsArmsPool[3]] },
  ].slice(0, Math.min(daysCount, 3));
  if (daysCount >= 4) {
    v2Days.push({ name: "День 4 — Ноги (Изоляция) + Кор + Плечи", exercises: [legsPool[0], legsPool[2] || legsPool[1], deltsArmsPool[0], deltsArmsPool[5]] });
  }

  const banNames = Object.keys(bans).filter((k) => bans[k]);
  const banNote = banNames.length
    ? `\n• **Запреты учтены на 100%**: полностью исключил запрещённые движения и заменил их на безопасные тренажёры и углы с максимальной стимуляцией мышц.`
    : "";

  return {
    reply:
      `Принял как твой персональный тренер! Вот 2 рабочих варианта на **${daysCount} дня в неделю** (${repRange} повт., отдых ${rest} сек):${banNote}\n` +
      `• **Вариант 1** — классический сплит с чётким восстановлением мышц.\n` +
      `• **Вариант 2** — чередование антагонистов (грудь+спина, бицепс+трицепс) для плотного пампинга и экономии времени.\n\n` +
      `Можешь прямо в карточках ниже снять галочки с лишнего, перенести любое упражнение в другой день и нажать **«✅ Выбрать и сохранить»** — или написать мне в чат, что ещё поменять!`,
    variants: enforceBansOnVariants(
      [
        { name: `Про-Вариант 1 — Сбалансированный сплит (${daysCount} дн/нед)`, description: "Оптимальный объём (12–16 подходов на группу в неделю) и безопасная биомеханика.", days: v1Days },
        { name: `Про-Вариант 2 — Антагонисты и Пампинг (${v2Days.length} дн/нед)`, description: "Чередование противоположных мышц — интенсивнее и быстрее (~45–50 мин).", days: v2Days },
      ],
      bans
    ),
  };
}

async function sendProgChat() {
  const inp = document.getElementById("prog-chat-input");
  const text = inp.value.trim();
  if (!text) return;
  inp.value = "";

  progChatHistory.push({ role: "user", text });

  // Update remembered bans cumulatively from ALL user messages in chat + profile
  const allUserText = progChatHistory.filter((m) => m.role === "user").map((m) => m.text).join("\n");
  rememberedBans = extractBansFromText(allUserText, state.profile?.injuries || []);
  renderProgBansBar();
  renderProgChatMessages();

  const box = document.getElementById("prog-chat-messages");
  const thinking = document.createElement("div");
  thinking.className = "chat-msg ai";
  thinking.textContent = "🔥 Тренер изучает ваш запрос, проверяет запреты и собирает 2 про-варианта...";
  box.appendChild(thinking);
  box.scrollTop = box.scrollHeight;

  let result = null;
  try {
    const prof = state.profile || {};
    const activeBansList = Object.keys(rememberedBans).filter((k) => rememberedBans[k]);
    const prompt =
      `Ты — элитный персональный тренер по бодибилдингу и силовой подготовке (уровень IFBB Pro / NSCA), а не шаблонный советчик. ` +
      `Ты общаешься напрямую, уверенно, без воды, подбираешь реально крутые биомеханически эффективные упражнения.\n` +
      `Профиль клиента: пол=${prof.sex || "male"}, вес=${prof.bodyweight_kg || "не указан"} кг, цель=${prof.goal || "не указана"}.\n` +
      `СТРОГИЕ ЗАПРЕТЫ КЛИЕНТА (КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО ВКЛЮЧАТЬ В ЛЮБОМ ВИДЕ): ${activeBansList.join(", ") || "нет"}.\n` +
      `Вся история диалога с клиентом:\n${progChatHistory.slice(-10).map((m) => `${m.role === "user" ? "Клиент" : "Тренер"}: ${m.text}`).join("\n")}\n\n` +
      `ВЕРНИ СТРОГО ВАЛИДНЫЙ JSON БЕЗ MARKDOWN:\n` +
      `{"reply":"Прямой ответ тренера на русском: почему именно такой сплит, какие упражнения строго исключены, какой темп и прогрессия","variants":[{"name":"Вариант 1 — ...","description":"Фишка этого варианта","days":[{"name":"День 1 — ...","exercises":[{"exercise_id":"0739","exercise_name_ru":"Название на русском","exercise_name_en":"english name","target_sets":4,"target_reps":"8-12","target_weight":0,"rest_sec":105}]}]}]}\n` +
      `Правила: 1) Дай 2 разных сильных варианта. 2) Если запрещены становая или присед — НЕ включай НИ ОДНОГО вида становой/румынской тяги или приседаний! Заменяй их на жим ногами 45° (0739), сгибания ног лёжа (0586), разгибания ног сидя (0585), ягодичный мост (1409), тягу верхнего блока (0150), тягу горизонтального блока (0861), тягу гантели с упором в скамью (0293), жим гантелей 30° (0314), кроссовер (0155), махи гантелями (0334), Face Pull (0203), сгибания на бицепс (0294), молотки (0313), трицепс канатом (0200).`;

    const res = await fetch("https://serusznduqgscwtujqai.supabase.co/functions/v1/gemini-proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: "sb_publishable_FUpV18p_CWwhbUMq4vEXng_MHroJtD6" },
      body: JSON.stringify({ prompt, userApiKey: prof.gemini_api_key || "" }),
    });
    if (res.ok) {
      const data = await res.json();
      const raw = String(data?.text || "").trim();
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed && Array.isArray(parsed.variants) && parsed.variants.length) {
          parsed.variants = enforceBansOnVariants(parsed.variants, rememberedBans);
          result = parsed;
        }
      }
    }
  } catch (_) {}

  if (!result) {
    result = buildProLocalVariants(allUserText, rememberedBans);
  }

  currentProgVariants = enforceBansOnVariants(result.variants || [], rememberedBans);
  progChatHistory.push({ role: "assistant", text: result.reply });
  saveProgChatState();
  renderProgChatMessages();
  renderProgVariants();
}

function renderProgVariants() {
  const stage = document.getElementById("prog-variants-stage");
  if (!currentProgVariants.length) {
    stage.classList.add("hidden");
    return;
  }
  stage.classList.remove("hidden");

  stage.innerHTML = `
    <div style="font-weight:800;font-size:15px;margin-bottom:10px;">🎯 Предложенные варианты — отметьте нужные упражнения и выберите, что куда перенести:</div>
    <div class="grid-2">
      ${currentProgVariants.map((v, vIdx) => `
        <div class="variant-card">
          <div style="font-weight:800;font-size:16px;color:var(--accent-bright);">${esc(v.name)}</div>
          <div style="font-size:12.5px;color:var(--text-muted);margin-top:3px;">${esc(v.description || "")}</div>

          ${(v.days || []).map((d, dIdx) => `
            <div class="variant-day-box">
              <div style="font-weight:700;font-size:13.5px;margin-bottom:6px;">${esc(d.name)}</div>
              ${(d.exercises || []).length ? d.exercises.map((ex, eIdx) => `
                <div class="variant-ex-row">
                  <label>
                    <input type="checkbox" ${ex.included !== false ? "checked" : ""} onchange="toggleVariantEx(${vIdx},${dIdx},${eIdx},this.checked)" />
                    <span>
                      <strong>${esc(ex.exercise_name_ru)}</strong>
                      <span style="color:var(--text-dim);font-size:11.5px;"> · ${ex.target_sets}×${esc(ex.target_reps)}</span>
                    </span>
                  </label>
                  <div class="row" style="gap:5px;">
                    ${ex.exercise_id ? `<button class="btn btn-sm" style="padding:3px 7px;" onclick="openTechModal('${esc(ex.exercise_id)}')" title="Посмотреть технику">🎬</button>` : ""}
                    <select onchange="moveVariantEx(${vIdx},${dIdx},${eIdx},this.value)" title="Перенести в другой день">
                      ${v.days.map((optD, optIdx) => `<option value="${optIdx}" ${optIdx === dIdx ? "selected" : ""}>День ${optIdx + 1}</option>`).join("")}
                    </select>
                  </div>
                </div>
              `).join("") : `<div style="font-size:12px;color:var(--text-dim);">Нет упражнений в этом дне</div>`}
            </div>
          `).join("")}

          <button class="btn btn-primary mt-12" style="width:100%;" onclick="saveSelectedVariant(${vIdx})">✅ Выбрать и сохранить этот вариант</button>
        </div>
      `).join("")}
    </div>
  `;
}

function toggleVariantEx(vIdx, dIdx, eIdx, checked) {
  currentProgVariants[vIdx].days[dIdx].exercises[eIdx].included = checked;
}

function moveVariantEx(vIdx, fromDayIdx, eIdx, toDayIdxStr) {
  const toDayIdx = parseInt(toDayIdxStr, 10);
  if (isNaN(toDayIdx) || toDayIdx === fromDayIdx) return;
  const [ex] = currentProgVariants[vIdx].days[fromDayIdx].exercises.splice(eIdx, 1);
  currentProgVariants[vIdx].days[toDayIdx].exercises.push(ex);
  renderProgVariants();
  toast(`Перенесено в День ${toDayIdx + 1}`);
}

async function saveSelectedVariant(vIdx) {
  const v = currentProgVariants[vIdx];
  if (!v) return;
  const cleanDays = (v.days || []).map((d) => ({
    name: d.name,
    focus: d.focus || "",
    exercises: (d.exercises || []).filter((e) => e.included !== false),
  })).filter((d) => d.exercises.length > 0);

  if (!cleanDays.length) {
    toast("Отметьте хотя бы одно упражнение!");
    return;
  }

  await api("/api/programs", {
    method: "POST",
    body: JSON.stringify({
      name: v.name,
      description: v.description || "Собрано в ИИ-Конструкторе программ",
      days_per_week: cleanDays.length,
      days: cleanDays,
    }),
  });
  toast(`✅ Программа «${v.name}» сохранена в Мои программы!`);
  document.getElementById("prog-variants-stage").classList.add("hidden");
  loadPrograms();
}

// ---------------- AI STRENGTH LAB ----------------
async function loadProfile() {
  const p = await api("/api/profile");
  state.profile = p;
  if (document.getElementById("prof-name")) document.getElementById("prof-name").value = p.name || "";
  if (document.getElementById("prof-sex")) document.getElementById("prof-sex").value = p.sex || "male";
  if (document.getElementById("prof-bw")) document.getElementById("prof-bw").value = p.bodyweight_kg || "";
  if (document.getElementById("prof-goal")) document.getElementById("prof-goal").value = p.goal || "";
  if (document.getElementById("prof-gemini")) document.getElementById("prof-gemini").value = p.gemini_api_key || "";
  const inj = Array.isArray(p.injuries) ? p.injuries : [];
  document.querySelectorAll("#prof-injuries input").forEach((cb) => { cb.checked = inj.includes(cb.value); });
  document.querySelectorAll("#aip-injuries input").forEach((cb) => { cb.checked = inj.includes(cb.value); });
  if (document.getElementById("bf-weight") && p.bodyweight_kg > 0) document.getElementById("bf-weight").value = p.bodyweight_kg;
  if (document.getElementById("bf-height") && p.height_cm > 0) document.getElementById("bf-height").value = p.height_cm;
  if (document.getElementById("bf-sex")) document.getElementById("bf-sex").value = p.sex || "male";
  if (document.getElementById("ai-chat-mode")) {
    document.getElementById("ai-chat-mode").textContent = p.gemini_api_key ? "Gemini AI + Локальный" : "Встроенный ИИ";
  }
}

async function saveProfile() {
  const injuries = [...document.querySelectorAll("#prof-injuries input:checked")].map((i) => i.value);
  await api("/api/profile", {
    method: "POST",
    body: JSON.stringify({
      name: document.getElementById("prof-name").value || "Атлет",
      sex: document.getElementById("prof-sex").value,
      bodyweight_kg: parseFloat(document.getElementById("prof-bw").value) || 78,
      goal: document.getElementById("prof-goal").value,
      injuries,
      gemini_api_key: document.getElementById("prof-gemini").value.trim(),
    }),
  });
  toast("✅ Профиль и ограничения сохранены");
  loadProfile();
  loadAIStrength();
}

async function runQuick1RM() {
  const wt = parseFloat(document.getElementById("calc-wt").value) || 0;
  const reps = parseInt(document.getElementById("calc-reps").value, 10) || 0;
  const rpe = parseFloat(document.getElementById("calc-rpe").value) || 10;
  const res = await api("/api/ai/calc1rm", {
    method: "POST",
    body: JSON.stringify({ weight_kg: wt, reps, rpe }),
  });

  const box = document.getElementById("calc-result");
  if (!res.est_1rm) {
    box.innerHTML = `<div style="color:var(--text-dim);">Введите вес и повторения</div>`;
    return;
  }
  const rm = res.rep_maxes;
  box.innerHTML = `
    <div class="row" style="justify-content:space-between;background:var(--bg-elev);padding:12px 14px;border-radius:10px;border:1px solid var(--border);">
      <div>
        <div style="font-size:12px;color:var(--text-muted);">Ваш расчётный максимум на 1 раз</div>
        <div style="font-size:28px;font-weight:900;color:var(--accent);">${res.est_1rm} кг</div>
      </div>
      <div style="text-align:right;">
        <span class="pill pill-cyan">Точность: ${res.confidence}%</span>
        <div style="font-size:11px;color:var(--text-dim);margin-top:4px;">С учётом запаса сил</div>
      </div>
    </div>
    <div class="row mt-12" style="gap:6px;">
      ${[1, 3, 5, 8, 10, 12, 15].map((r) => `
        <div style="flex:1;min-width:62px;background:#0d0d11;border:1px solid var(--border);border-radius:8px;padding:7px 4px;text-align:center;">
          <div style="font-size:10px;color:var(--text-dim);">На ${r} раз</div>
          <div style="font-weight:800;font-size:13px;">${rm[String(r)]}</div>
        </div>
      `).join("")}
    </div>
  `;
}

async function loadAIStrength() {
  const rep = await api("/api/ai/strength");
  state.aiStrengthCache = rep;
  document.getElementById("ai-dots-pill").textContent = `Индекс силы: ${rep.dots_score} · Сумма: ${rep.sbd_total} кг`;

  const stdEl = document.getElementById("ai-standards-list");
  if (!rep.standard_lifts.length) {
    stdEl.innerHTML = `<div style="color:var(--text-dim);padding:20px 0;">Запишите базовые упражнения (жим лёжа, присед, становая, армейский жим, тяга в наклоне), чтобы увидеть стандарты силы.</div>`;
  } else {
    stdEl.innerHTML = rep.standard_lifts.map((s) => `
      <div style="margin-bottom:14px;">
        <div class="row" style="justify-content:space-between;margin-bottom:5px;">
          <span style="font-weight:700;font-size:14px;">${esc(s.label)} — <span class="text-accent">${s.est_1rm} кг</span></span>
          <span class="pill pill-cyan">${esc(s.level)} (${s.ratio_bw}×BW)</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${s.progress_to_next}%"></div></div>
        <div style="font-size:11.5px;color:var(--text-dim);margin-top:4px;">Следующий уровень: ${s.next_weight_kg} кг (${s.next_ratio_bw}× веса тела)</div>
      </div>
    `).join("");
  }

  const tbody = document.getElementById("ai-exercises-tbody");
  if (!rep.exercises.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-dim);padding:24px;">Пока нет записанных подходов с весом</td></tr>`;
  } else {
    const statusMap = {
      progressing: ["pill-green", "Прогресс ↑"],
      ready: ["pill-cyan", "Готов к росту"],
      plateau: ["pill-amber", "Плато"],
      near_limit: ["pill-red", "На пределе"],
      stable: ["pill", "Стабильно"],
    };
    tbody.innerHTML = rep.exercises.map((e, idx) => {
      const [cls, lbl] = statusMap[e.status] || statusMap.stable;
      const rm = e.rep_maxes || {};
      return `
        <tr style="cursor:pointer;" onclick="openExerciseProgressModal(${idx})" title="Нажмите, чтобы открыть график прогресса 1ПМ">
          <td>
            <div style="font-weight:700;color:var(--text);">${esc(e.name_ru)} <span style="font-size:11px;color:var(--cyan);">📈</span></div>
            <div style="font-size:11px;color:var(--text-dim);">Сессий: ${e.sessions_count} · ${e.ratio_bw}×BW</div>
          </td>
          <td>
            <div style="font-weight:800;font-size:15px;color:var(--accent);">${e.all_time_1rm} кг</div>
            <div style="font-size:11px;color:var(--text-dim);">Точность ${e.confidence}%</div>
          </td>
          <td>${e.last_weight} кг × ${e.last_reps}<br><span style="font-size:11px;color:var(--text-dim);">RPE ${e.last_rpe}</span></td>
          <td style="font-size:12.5px;color:var(--text-muted);">${rm["5"] || "—"} / ${rm["8"] || "—"} / ${rm["12"] || "—"} кг</td>
          <td><span class="pill ${cls}">${lbl}</span></td>
          <td style="max-width:290px;">
            <div style="font-weight:700;color:var(--cyan);">${e.next_target.weight_kg} кг × ${e.next_target.reps}</div>
            <div style="font-size:12px;color:var(--text-muted);">${esc(e.recommendation)}</div>
          </td>
        </tr>
      `;
    }).join("");
  }
}

async function askAI(text) {
  document.getElementById("ai-chat-input").value = text;
  sendAIChat();
}

async function sendAIChat() {
  const inp = document.getElementById("ai-chat-input");
  const q = inp.value.trim();
  if (!q) return;
  inp.value = "";

  const box = document.getElementById("ai-chat-messages");
  box.innerHTML += `<div class="chat-msg user">${esc(q)}</div>`;
  const thinking = document.createElement("div");
  thinking.className = "chat-msg ai";
  thinking.textContent = "Анализирую ваши силовые...";
  box.appendChild(thinking);
  box.scrollTop = box.scrollHeight;

  try {
    const res = await api("/api/ai/chat", {
      method: "POST",
      body: JSON.stringify({ question: q }),
    });
    thinking.innerHTML = esc(res.reply).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  } catch (err) {
    thinking.textContent = "Ошибка соединения с ИИ-сервером.";
  }
  box.scrollTop = box.scrollHeight;
}

// ---------------- 2D TECHNIQUE LIBRARY (1324+ EXERCISES) ----------------
async function initLibraryFilters() {
  const f = await api("/api/exercises/filters");
  document.getElementById("nav-ex-count").textContent = f.total;
  const bpSel = document.getElementById("lib-bodypart");
  f.body_parts.forEach((b) => {
    const o = document.createElement("option");
    o.value = b.id;
    o.textContent = b.label;
    bpSel.appendChild(o);
  });
  const eqSel = document.getElementById("lib-equipment");
  f.equipments.forEach((e) => {
    const o = document.createElement("option");
    o.value = e.id;
    o.textContent = e.label;
    eqSel.appendChild(o);
  });
}

let libTimer = null;
function debouncedLibrarySearch() {
  clearTimeout(libTimer);
  libTimer = setTimeout(() => loadLibrary(true), 220);
}

async function loadLibrary(reset = false) {
  if (reset) {
    state.libOffset = 0;
    state.libItems = [];
  }
  const q = encodeURIComponent(document.getElementById("lib-search").value.trim());
  const bp = encodeURIComponent(document.getElementById("lib-bodypart").value);
  const eq = encodeURIComponent(document.getElementById("lib-equipment").value);

  const data = await api(`/api/exercises?q=${q}&body_part=${bp}&equipment=${eq}&limit=24&offset=${state.libOffset}`);
  state.libTotal = data.total;
  state.libItems = state.libItems.concat(data.items);
  state.libOffset += data.items.length;

  document.getElementById("lib-count-pill").textContent = `Найдено: ${data.total}`;
  renderLibraryGrid();
}

function loadMoreLibrary() {
  loadLibrary(false);
}

function renderLibraryGrid() {
  const grid = document.getElementById("lib-grid");
  if (!state.libItems.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:40px;">Упражнения не найдены. Попробуйте другой запрос (например: жим, присед, спина, бицепс).</div>`;
  } else {
    grid.innerHTML = state.libItems.map((ex) => `
      <div class="ex-card" onclick="openTechModal('${esc(ex.id)}')">
        <div class="ex-thumb-wrap">
          <span class="ex-2d-badge">2D GIF</span>
          <img src="${esc(getMediaSrc(ex.gif_path))}" loading="lazy" alt="${esc(ex.name_ru)}" />
        </div>
        <div class="ex-body">
          <div class="ex-name">${esc(ex.name_ru)}</div>
          <div class="ex-name-en">${esc(ex.name_en)}</div>
          <div class="ex-tags">
            <span class="pill pill-green">${esc(ex.target_ru)}</span>
            <span class="pill">${esc(ex.equipment_ru)}</span>
          </div>
        </div>
      </div>
    `).join("");
  }

  const moreBtn = document.getElementById("lib-load-more");
  moreBtn.classList.toggle("hidden", state.libItems.length >= state.libTotal);
}

async function openTechModal(exId) {
  const ex = await api(`/api/exercises/${encodeURIComponent(exId)}`);
  state.activeTechExercise = ex;

  document.getElementById("tm-title").textContent = ex.name_ru;
  document.getElementById("tm-subtitle").textContent = ex.name_en;
  document.getElementById("tm-pills").innerHTML = `
    <span class="pill pill-green">🎯 ${esc(ex.target_ru)}</span>
    <span class="pill pill-cyan">💪 ${esc(ex.body_part_ru)}</span>
    <span class="pill">🏋️ ${esc(ex.equipment_ru)}</span>
  `;
  document.getElementById("tm-gif").src = getMediaSrc(ex.gif_path);
  const vidBtn = document.getElementById("tm-3d-video-btn");
  if (vidBtn) {
    vidBtn.href = `https://www.youtube.com/results?search_query=${encodeURIComponent("3D muscle animation " + (ex.name_en || ex.name_ru))}`;
  }
  document.getElementById("tm-feel").textContent = ex.feel_ru;
  document.getElementById("tm-steps").innerHTML = (ex.steps_ru || []).map((s) => `<li>${esc(s)}</li>`).join("");
  document.getElementById("tm-mistakes").innerHTML = (ex.mistakes_ru || []).map((m) => `<li>${esc(m)}</li>`).join("");
  document.getElementById("tm-breathing").textContent = ex.breathing_ru;

  document.getElementById("tm-add-journal-btn").onclick = () => {
    addExerciseToLogger(ex);
    closeModal("tech-modal");
    switchView("journal");
    toast(`Добавлено в дневник: ${ex.name_ru}`);
  };

  document.getElementById("tm-add-program-btn").onclick = async () => {
    const progs = await api("/api/programs");
    if (!progs.length || !progs[0].days.length) {
      toast("Сначала создайте программу во вкладке «Мои программы»");
      return;
    }
    const dayOptions = [];
    progs.forEach((p) => p.days.forEach((d) => dayOptions.push({ id: d.id, label: `${p.name} — ${d.name}` })));
    const listText = dayOptions.map((d, i) => `${i + 1}. ${d.label}`).join("\n");
    const pick = prompt(`Введите номер дня программы:\n${listText}`, "1");
    const idx = parseInt(pick, 10) - 1;
    if (isNaN(idx) || !dayOptions[idx]) return;
    await api(`/api/days/${dayOptions[idx].id}/exercises`, {
      method: "POST",
      body: JSON.stringify({
        exercise_id: ex.id,
        exercise_name_ru: ex.name_ru,
        exercise_name_en: ex.name_en,
        target_sets: 3,
        target_reps: "8-12",
        target_weight: 0,
        rest_sec: 120,
      }),
    });
    closeModal("tech-modal");
    toast(`Добавлено в «${dayOptions[idx].label}»`);
    if (state.view === "programs") loadPrograms();
  };

  document.getElementById("tech-modal").classList.add("open");
}

// ---------------- EXERCISE PICKER MODAL ----------------
function openExercisePicker(context) {
  state.pickerContext = context;
  document.getElementById("picker-search").value = "";
  document.getElementById("picker-modal").classList.add("open");
  searchPicker();
}

let pickerTimer = null;
function debouncedPickerSearch() {
  clearTimeout(pickerTimer);
  pickerTimer = setTimeout(searchPicker, 200);
}

async function searchPicker() {
  const q = encodeURIComponent(document.getElementById("picker-search").value.trim());
  const data = await api(`/api/exercises?q=${q}&limit=25`);
  const box = document.getElementById("picker-results");
  box.innerHTML = data.items.map((ex) => `
    <div class="row" style="justify-content:space-between;background:var(--bg-elev);border:1px solid var(--border);border-radius:10px;padding:10px 12px;">
      <div class="row" style="flex:1;min-width:200px;">
        <img src="${esc(getMediaSrc(ex.image_path))}" style="width:46px;height:46px;object-fit:contain;background:#fff;border-radius:7px;" loading="lazy" />
        <div>
          <div style="font-weight:700;font-size:13.5px;">${esc(ex.name_ru)}</div>
          <div style="font-size:11.5px;color:var(--text-dim);">${esc(ex.target_ru)} · ${esc(ex.equipment_ru)}</div>
        </div>
      </div>
      <div class="row">
        <button class="btn btn-sm btn-cyan" onclick="openTechModal('${esc(ex.id)}')">2D</button>
        <button class="btn btn-sm btn-primary" onclick='pickExercise(${JSON.stringify({id: ex.id, name_ru: ex.name_ru, name_en: ex.name_en}).replace(/'/g, "&#39;")})'>Выбрать</button>
      </div>
    </div>
  `).join("");
}

async function pickExercise(ex) {
  if (state.pickerContext === "logger") {
    addExerciseToLogger(ex);
    closeModal("picker-modal");
    toast(`Добавлено: ${ex.name_ru}`);
  } else if (state.pickerContext && state.pickerContext.type === "program_day") {
    const sets = parseInt(prompt("Сколько подходов?", "3"), 10) || 3;
    const reps = prompt("Сколько повторений? (например: 8-10)", "8-10") || "8-10";
    const weight = parseFloat(prompt("Целевой рабочий вес (кг, 0 если свой вес):", "0")) || 0;
    await api(`/api/days/${state.pickerContext.dayId}/exercises`, {
      method: "POST",
      body: JSON.stringify({
        exercise_id: ex.id,
        exercise_name_ru: ex.name_ru,
        exercise_name_en: ex.name_en,
        target_sets: sets,
        target_reps: reps,
        target_weight: weight,
        rest_sec: 120,
      }),
    });
    closeModal("picker-modal");
    toast(`Добавлено в программу: ${ex.name_ru}`);
    loadPrograms();
  }
}

function openExerciseProgressModal(idx) {
  const rep = state.aiStrengthCache;
  if (!rep || !rep.exercises[idx]) return;
  const ex = rep.exercises[idx];
  document.getElementById("pm-title").textContent = `📈 Прогресс 1ПМ: ${ex.name_ru}`;
  renderLineChart(
    "pm-chart",
    (ex.history || []).map((h) => ({ label: h.date.slice(5), value: h.best_1rm })),
    "кг",
    "#ff1e3c"
  );
  document.getElementById("pm-rec").innerHTML = `
    <div style="font-weight:700;margin-bottom:4px;">🧠 ИИ-рекомендация на следующую тренировку: ${ex.next_target.weight_kg} кг × ${ex.next_target.reps}</div>
    <div style="font-size:13px;color:var(--text-muted);">${esc(ex.recommendation)}</div>
  `;
  document.getElementById("progress-modal").classList.add("open");
}

// ---------------- CAMERA BODY FAT SCANNER ----------------
let camStream = null;
let capturedPhotoBase64 = null;
let camFacingMode = "environment"; // rear camera by default, toggleable to "user"

async function startBodyCamera() {
  stopBodyCamera();
  try {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: camFacingMode } },
        audio: false,
      });
    } catch (_) {
      camStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
    const v = document.getElementById("cam-video");
    v.srcObject = camStream;
    v.classList.remove("hidden");
    document.getElementById("cam-preview").classList.add("hidden");
    document.getElementById("cam-placeholder").classList.add("hidden");
    document.getElementById("cam-snap-btn").classList.remove("hidden");
    document.getElementById("cam-stop-btn").classList.remove("hidden");
    const flipBtn = document.getElementById("cam-flip-btn");
    if (flipBtn) flipBtn.textContent = camFacingMode === "environment" ? "🔄 Переключить на Фронт" : "🔄 Переключить на Заднюю";
  } catch (e) {
    toast("Камера недоступна — загрузите фото кнопкой «📁 Загрузить фото»");
  }
}

function flipBodyCamera() {
  camFacingMode = camFacingMode === "environment" ? "user" : "environment";
  toast(camFacingMode === "environment" ? "📷 Выбрана задняя камера" : "🤳 Выбрана фронтальная камера");
  if (camStream) startBodyCamera();
  else {
    const flipBtn = document.getElementById("cam-flip-btn");
    if (flipBtn) flipBtn.textContent = camFacingMode === "environment" ? "🔄 Сейчас: Задняя" : "🔄 Сейчас: Фронт";
  }
}

function stopBodyCamera() {
  if (camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
  document.getElementById("cam-video").classList.add("hidden");
  document.getElementById("cam-snap-btn").classList.add("hidden");
  document.getElementById("cam-stop-btn").classList.add("hidden");
}

function captureBodyPhoto() {
  const v = document.getElementById("cam-video");
  const c = document.getElementById("cam-canvas");
  c.width = v.videoWidth || 640;
  c.height = v.videoHeight || 480;
  c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
  const dataUrl = c.toDataURL("image/jpeg", 0.85);
  capturedPhotoBase64 = dataUrl.split(",")[1];
  const img = document.getElementById("cam-preview");
  img.src = dataUrl;
  img.classList.remove("hidden");
  stopBodyCamera();
  toast("📸 Снимок сделан! Нажмите «Проанализировать фото»");
}

function handlePhotoUpload(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = reader.result;
    capturedPhotoBase64 = String(dataUrl).split(",")[1];
    const img = document.getElementById("cam-preview");
    img.src = dataUrl;
    img.classList.remove("hidden");
    document.getElementById("cam-placeholder").classList.add("hidden");
    stopBodyCamera();
    toast("📸 Фото загружено! Нажмите «Проанализировать фото»");
  };
  reader.readAsDataURL(file);
}

function calcBodyFatNow() {
  const sex = document.getElementById("bf-sex").value;
  const wt = parseFloat(document.getElementById("bf-weight").value) || 0;
  const h = parseFloat(document.getElementById("bf-height").value) || 0;
  const neck = parseFloat(document.getElementById("bf-neck").value) || 0;
  const waist = parseFloat(document.getElementById("bf-waist").value) || 0;
  const hip = parseFloat(document.getElementById("bf-hip").value) || 0;
  document.getElementById("bf-hip-wrap").style.opacity = sex === "female" ? "1" : "0.45";

  const box = document.getElementById("bf-result");
  if (wt < 30 || h < 120 || neck < 20 || waist <= neck) {
    box.innerHTML = `<div style="color:var(--text-dim);">Введите корректные замеры (талия должна быть больше шеи).</div>`;
    return;
  }

  let bf = 0;
  if (sex === "female") {
    if (waist + hip <= neck) return;
    bf = 495 / (1.29579 - 0.35004 * Math.log10(waist + hip - neck) + 0.221 * Math.log10(h)) - 450;
  } else {
    bf = 495 / (1.0324 - 0.19077 * Math.log10(waist - neck) + 0.15456 * Math.log10(h)) - 450;
  }
  bf = Math.max(4, Math.min(50, Math.round(bf * 10) / 10));
  const fatKg = Math.round((wt * bf / 100) * 10) / 10;
  const leanKg = Math.round((wt - fatKg) * 10) / 10;
  const hm = h / 100;
  const ffmi = Math.round((leanKg / (hm * hm)) * 10) / 10;

  let cat = "Норма", advice = "";
  if (sex === "male") {
    if (bf < 10) { cat = "Соревновательный рельеф"; advice = "Очень низкий жир. Оптимально плавный набор (+250 ккал) для роста силовых."; }
    else if (bf < 15) { cat = "Атлетичная форма"; advice = "Идеальная база для сухого набора массы (+200–300 ккал, белок 1.8–2.2 г/кг)."; }
    else if (bf < 20) { cat = "Фитнес / умеренный"; advice = "Можно делать рекомпозицию (поддержка калорий) или лёгкую сушку (-300 ккал) до 13–14%."; }
    else { cat = "Избыток жира"; advice = "Лучше сначала сжечь жир (-400–500 ккал, белок 2 г/кг сухой массы, силовые 3–4 раза/нед)."; }
  } else {
    if (bf < 18) { cat = "Атлетичный рельеф"; advice = "Низкий % жира. Поддержка или лёгкий профицит для роста мышц."; }
    else if (bf < 24) { cat = "Фитнес-форма"; advice = "Отличный баланс для силы и гипертрофии."; }
    else if (bf < 30) { cat = "Норма"; advice = "Рекомпозиция или мягкий дефицит (-300 ккал) с силовыми тренировками."; }
    else { cat = "Избыток жира"; advice = "Дефицит -400 ккал + силовые 3 раза/нед + 8–10 тыс. шагов."; }
  }

  const proteinG = Math.round(leanKg * 2.1);
  box.innerHTML = `
    <div class="grid-3">
      <div class="kpi-card">
        <div class="kpi-label">Процент жира</div>
        <div class="kpi-value text-accent">${bf}%</div>
        <div class="kpi-sub">${cat}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Сухая масса</div>
        <div class="kpi-value">${leanKg} кг</div>
        <div class="kpi-sub">Жир: ${fatKg} кг</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Индекс мышц</div>
        <div class="kpi-value text-cyan">${ffmi}</div>
        <div class="kpi-sub">${ffmi >= 22 ? "Высокая мышечность" : ffmi >= 19.5 ? "Выше среднего" : "Есть большой запас роста"}</div>
      </div>
    </div>
    <div class="insight-box success mt-12">
      <div style="font-weight:800;margin-bottom:4px;">🎯 Честный вердикт</div>
      <div style="font-size:13px;color:var(--text-muted);">${advice} Рекомендуемая норма белка: <strong>${proteinG} г/день</strong>.</div>
    </div>
  `;
}

async function analyzeBodyPhotoAI() {
  const out = document.getElementById("cam-ai-result");
  if (!capturedPhotoBase64) {
    toast("Сначала сделайте снимок с камеры или загрузите фото!");
    return;
  }
  const key = (state.profile?.gemini_api_key || "").trim();
  const prompt = "Ты честный спортивный аналитик и тренер. Оцени фото тела объективно, без лести и без воды на русском языке: 1) Примерный диапазон % жира (честно укажи погрешность ±3% по фото), 2) Видимый уровень мышечной массы и пропорции (плечи/талия/руки/грудь), 3) На что сделать акцент в тренировках и питании (сушка / рекомпозиция / набор). Если на фото не видно тела для оценки, скажи об этом прямо.";

  out.innerHTML = `<div class="insight-box info">🧠 Нейросеть Gemini Vision анализирует фото...</div>`;
  try {
    const res = await fetch("https://serusznduqgscwtujqai.supabase.co/functions/v1/gemini-proxy", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: "sb_publishable_FUpV18p_CWwhbUMq4vEXng_MHroJtD6",
      },
      body: JSON.stringify({
        prompt,
        imageBase64: capturedPhotoBase64,
        mimeType: "image/jpeg",
        userApiKey: key,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data?.text) {
      out.innerHTML = `
        <div class="insight-box warning">
          <div style="font-weight:800;margin-bottom:4px;">🔑 Ключ Gemini ещё не сохранён на сервере</div>
          <div style="font-size:12.5px;color:var(--text-muted);">
            Добавьте секрет <code>GEMINI_API_KEY</code> в <a href="https://supabase.com/dashboard/project/serusznduqgscwtujqai/functions/secrets" target="_blank" rel="noopener" style="color:#ff4763;font-weight:700;text-decoration:underline;">Supabase Secrets ↗</a> (чтобы работало у всех без ввода ключа) или вставьте его в «🧠 ИИ-Силовые» → Профиль.
          </div>
        </div>
      `;
      return;
    }
    out.innerHTML = `<div class="insight-box success" style="white-space:pre-wrap;font-size:13px;">${esc(data.text).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")}</div>`;
  } catch (err) {
    out.innerHTML = `<div class="insight-box warning">Ошибка запроса к Gemini Vision: ${esc(err.message)}</div>`;
  }
}

// ---------------- ACCOUNT AUTH & BACKUP ----------------
let authMode = "login";

function updateAuthUI() {
  const auth = window.IRONPULSE_AUTH;
  const user = auth ? auth.getCurrentUser() : null;
  const sb = document.getElementById("sidebar-auth-btn");
  const db = document.getElementById("dash-auth-btn");
  const tb = document.getElementById("top-auth-btn");
  const pill = document.getElementById("top-cloud-pill");
  if (user) {
    if (sb) sb.textContent = `☁️ ${user.displayName}`;
    if (db) db.textContent = `☁️ ${user.displayName}`;
    if (tb) tb.textContent = `👤 ${user.displayName} (Аккаунт)`;
    if (pill) pill.textContent = "☁️ Синхронизировано";
  } else {
    if (sb) sb.textContent = "☁️ Войти / Регистрация";
    if (db) db.textContent = "☁️ Войти";
    if (tb) tb.textContent = "☁️ Войти / Регистрация";
    if (pill) pill.textContent = "Гость (локально)";
  }
}

async function syncCloudNow() {
  if (!window.IRONPULSE_AUTH?.syncNow) return;
  try {
    await window.IRONPULSE_AUTH.syncNow();
    toast("☁️ Данные синхронизированы с облаком!");
    switchView(state.view);
  } catch (e) {
    toast("Ошибка синхронизации: " + e.message);
  }
}

function setAuthMode(mode) {
  authMode = mode;
  document.getElementById("auth-tab-login").className = mode === "login" ? "btn btn-sm btn-primary" : "btn btn-sm";
  document.getElementById("auth-tab-reg").className = mode === "register" ? "btn btn-sm btn-primary" : "btn btn-sm";
  document.getElementById("auth-name-wrap").classList.toggle("hidden", mode !== "register");
  document.getElementById("auth-submit-btn").textContent = mode === "register" ? "Создать аккаунт и войти" : "Войти в аккаунт";
  document.getElementById("auth-error").classList.add("hidden");
}

function openAuthModal() {
  const auth = window.IRONPULSE_AUTH;
  const user = auth ? auth.getCurrentUser() : null;
  document.getElementById("auth-error").classList.add("hidden");
  if (user) {
    document.getElementById("auth-guest-view").classList.add("hidden");
    document.getElementById("auth-user-view").classList.remove("hidden");
    document.getElementById("auth-user-label").textContent = `${user.displayName} (@${user.username})`;
  } else {
    document.getElementById("auth-guest-view").classList.remove("hidden");
    document.getElementById("auth-user-view").classList.add("hidden");
    setAuthMode("login");
  }
  document.getElementById("auth-modal").classList.add("open");
}

async function submitAuth() {
  const auth = window.IRONPULSE_AUTH;
  const errEl = document.getElementById("auth-error");
  if (!auth) {
    errEl.textContent = "Авторизация работает в публичной PWA-версии.";
    errEl.classList.remove("hidden");
    return;
  }
  const u = document.getElementById("auth-username").value;
  const p = document.getElementById("auth-password").value;
  const n = document.getElementById("auth-displayname").value;
  try {
    const res = authMode === "register" ? await auth.register(u, p, n) : await auth.login(u, p);
    document.getElementById("auth-password").value = "";
    closeModal("auth-modal");
    updateAuthUI();
    toast(`✅ Добро пожаловать, ${res.displayName}! Данные загружены.`);
    switchView(state.view);
  } catch (e) {
    errEl.textContent = e.message || "Ошибка входа";
    errEl.classList.remove("hidden");
  }
}

function logoutAccount() {
  if (window.IRONPULSE_AUTH) window.IRONPULSE_AUTH.logout();
  closeModal("auth-modal");
  updateAuthUI();
  toast("Вы вышли из аккаунта");
  switchView("dashboard");
}

function exportAccountBackup() {
  if (window.IRONPULSE_AUTH) {
    window.IRONPULSE_AUTH.exportBackup();
    toast("📤 Файл бэкапа скачан!");
  }
}

function importAccountBackup(ev) {
  const file = ev.target.files?.[0];
  if (!file || !window.IRONPULSE_AUTH) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      window.IRONPULSE_AUTH.importBackup(reader.result);
      closeModal("auth-modal");
      toast("✅ Данные аккаунта успешно восстановлены!");
      switchView(state.view);
    } catch (e) {
      toast("❌ " + e.message);
    }
  };
  reader.readAsText(file);
}

// ---------------- ANIMATED 5-SLIDE ONBOARDING WIZARD ----------------
const obState = { goal: "hypertrophy", activity: "moderate", days: 3 };

function openOnboarding() {
  nextObSlide(1);
  if (state.profile?.name) document.getElementById("ob-name").value = state.profile.name;
  if (state.profile?.bodyweight_kg > 0) document.getElementById("ob-weight").value = state.profile.bodyweight_kg;
  if (state.profile?.height_cm > 0) document.getElementById("ob-height").value = state.profile.height_cm;
  document.getElementById("onboarding-overlay").classList.add("open");
}

function nextObSlide(step) {
  document.querySelectorAll(".ob-slide").forEach((s) => {
    s.classList.toggle("active", parseInt(s.dataset.step, 10) === step);
  });
  document.querySelectorAll("#ob-dots .ob-dot").forEach((d, idx) => {
    d.classList.toggle("active", idx < step);
  });
}

function pickObChoice(group, btn) {
  const container = btn.parentElement;
  container.querySelectorAll(".ob-choice").forEach((b) => b.classList.remove("selected"));
  btn.classList.add("selected");
  obState[group] = group === "days" ? parseInt(btn.dataset.val, 10) : btn.dataset.val;
}

async function finishOnboarding() {
  const name = document.getElementById("ob-name").value.trim() || "Атлет";
  const sex = document.getElementById("ob-sex").value;
  const bw = parseFloat(document.getElementById("ob-weight").value) || 0;
  const h = parseFloat(document.getElementById("ob-height").value) || 0;
  const equip = document.getElementById("ob-equip").value;
  const injuries = [...document.querySelectorAll("#ob-injuries input:checked")].map((i) => i.value);
  const goalLabels = { hypertrophy: "Набор мышечной массы", fatloss: "Похудение и рельеф", strength: "Максимальная сила", tone: "Тонус и форма" };

  await api("/api/profile", {
    method: "POST",
    body: JSON.stringify({
      name,
      sex,
      bodyweight_kg: bw,
      height_cm: h,
      goal: goalLabels[obState.goal] || "Набор мышечной массы",
      daily_activity: obState.activity,
      injuries,
      onboarding_done: true,
    }),
  });
  if (bw > 25) {
    await api("/api/bodyweight", { method: "POST", body: JSON.stringify({ weight_kg: bw }) });
  }
  const genGoal = obState.goal === "tone" ? "hypertrophy" : obState.goal;
  const prog = await api("/api/ai/generate-program", {
    method: "POST",
    body: JSON.stringify({ goal: genGoal, days_per_week: obState.days, equipment: equip, injuries }),
  });

  // Compute daily calories & protein estimate
  const actMult = obState.activity === "sedentary" ? 1.3 : obState.activity === "high" ? 1.65 : 1.48;
  const baseCal = bw > 25 ? Math.round((bw * 22 + (sex === "male" ? 200 : 50)) * actMult) : 0;
  const adjCal = obState.goal === "fatloss" ? baseCal - 350 : obState.goal === "hypertrophy" ? baseCal + 250 : baseCal;
  const prot = bw > 25 ? Math.round(bw * 1.9) : 0;

  document.getElementById("ob-summary-text").innerHTML =
    `Мы собрали программу <strong>«${esc(prog.name)}»</strong> на <strong>${obState.days} тренировки в неделю</strong>.` +
    (injuries.length ? `<br/>Учтены ваши ограничения — опасные упражнения автоматически заменены.` : "") +
    (adjCal > 0 ? `<br/>Ориентир питания под вашу цель: <strong>~${adjCal} ккал/день</strong> и <strong>${prot} г белка</strong>.` : "");

  nextObSlide(5);
  localStorage.setItem("ironpulse_ob_seen_v2", "1");
}

async function skipOnboarding() {
  localStorage.setItem("ironpulse_ob_seen_v2", "1");
  await api("/api/profile", { method: "POST", body: JSON.stringify({ onboarding_done: true }) });
  closeOnboarding();
}

function closeOnboarding() {
  localStorage.setItem("ironpulse_ob_seen_v2", "1");
  document.getElementById("onboarding-overlay").classList.remove("open");
  loadDashboard();
  loadPrograms();
}

// ---------------- INIT ----------------
(async function init() {
  document.getElementById("w-date").value = new Date().toISOString().slice(0, 10);
  updateAuthUI();
  if (window.IRONPULSE_AUTH?.getCurrentUser && window.IRONPULSE_AUTH.getCurrentUser()) {
    await window.IRONPULSE_AUTH.syncNow().catch(() => {});
  }
  restoreDraft();
  loadProgChatState();
  renderLoggerExercises();
  await initLibraryFilters();
  const dash = await api("/api/dashboard");
  state.profile = dash.profile || {};
  await loadDashboard();
  if (!dash.profile?.onboarding_done || !localStorage.getItem("ironpulse_ob_seen_v2")) {
    openOnboarding();
  }
})();
