/* IronPulse AI — 100% Client-Side Backend (AI Strength Engine + localStorage DB + 1,324 Exercises Search)
   Enables zero-cost, zero-server HTTPS hosting on GitHub Pages where every user gets their own private database. */

(function () {
  const GITHUB_MEDIA_BASE = "https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/main/";
  const SUPABASE_URL = "https://serusznduqgscwtujqai.supabase.co";
  const SUPABASE_KEY = "sb_publishable_FUpV18p_CWwhbUMq4vEXng_MHroJtD6";
  const SB_SESSION_KEY = "ironpulse_sb_session_v1";
  const LEGACY_DB_KEY = "ironpulse_static_db_v1";

  function getSession() {
    try { return JSON.parse(localStorage.getItem(SB_SESSION_KEY) || "null"); } catch (_) { return null; }
  }
  function setSession(sess) {
    if (sess) localStorage.setItem(SB_SESSION_KEY, JSON.stringify(sess));
    else localStorage.removeItem(SB_SESSION_KEY);
  }
  function getActiveUserId() {
    return getSession()?.user?.id || "";
  }
  function getDBKeyForUser(uid) {
    return uid ? `ironpulse_cloud_db_${uid}` : LEGACY_DB_KEY;
  }

  async function sbFetch(path, opts = {}, accessToken = null) {
    const headers = {
      apikey: SUPABASE_KEY,
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(opts.headers || {}),
    };
    const res = await fetch(`${SUPABASE_URL}${path}`, { ...opts, headers });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}
    if (!res.ok) {
      const msg = json?.msg || json?.error_description || json?.message || `Ошибка облака (${res.status})`;
      throw new Error(msg);
    }
    return json;
  }

  async function ensureFreshToken() {
    const sess = getSession();
    if (!sess || !sess.access_token) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (sess.expires_at && sess.expires_at - nowSec < 120 && sess.refresh_token) {
      try {
        const refreshed = await sbFetch("/auth/v1/token?grant_type=refresh_token", {
          method: "POST",
          body: JSON.stringify({ refresh_token: sess.refresh_token }),
        });
        if (refreshed?.access_token) {
          const next = {
            access_token: refreshed.access_token,
            refresh_token: refreshed.refresh_token,
            expires_at: Math.floor(Date.now() / 1000) + (refreshed.expires_in || 3600),
            user: refreshed.user || sess.user,
          };
          setSession(next);
          return next.access_token;
        }
      } catch (_) {}
    }
    return sess.access_token;
  }

  let syncDebounceTimer = null;
  async function pushVaultToCloud(dbObj) {
    const sess = getSession();
    if (!sess?.user?.id) return false;
    const token = await ensureFreshToken();
    if (!token) return false;
    await sbFetch(
      "/rest/v1/user_vault?on_conflict=user_id",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          user_id: sess.user.id,
          data: dbObj,
          updated_at: new Date().toISOString(),
        }),
      },
      token
    );
    window.IRONPULSE_LAST_SYNC = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    return true;
  }

  function scheduleCloudPush(dbObj) {
    if (!getActiveUserId()) return;
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
      pushVaultToCloud(dbObj).catch(() => {});
    }, 500);
  }

  async function pullVaultFromCloud() {
    const sess = getSession();
    if (!sess?.user?.id) return null;
    const token = await ensureFreshToken();
    if (!token) return null;
    const rows = await sbFetch(
      `/rest/v1/user_vault?user_id=eq.${encodeURIComponent(sess.user.id)}&select=data,updated_at`,
      { method: "GET" },
      token
    );
    if (Array.isArray(rows) && rows.length && rows[0].data && rows[0].data.profile) {
      localStorage.setItem(getDBKeyForUser(sess.user.id), JSON.stringify(rows[0].data));
      window.IRONPULSE_LAST_SYNC = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
      return rows[0].data;
    }
    // No cloud vault yet: upload current local/migrated DB to cloud
    const local = loadDB();
    await pushVaultToCloud(local);
    return local;
  }

  window.IRONPULSE_AUTH = {
    getCurrentUser() {
      const sess = getSession();
      if (!sess?.user) return null;
      const email = sess.user.email || "";
      const displayName = sess.user.user_metadata?.display_name || email.split("@")[0] || "Атлет";
      return { id: sess.user.id, username: email, displayName, cloud: true };
    },
    async register(email, password, displayName = "") {
      const cleanEmail = String(email || "").trim().toLowerCase();
      if (!cleanEmail.includes("@")) throw new Error("Введите корректный Email (например: alex@gmail.com)");
      if (String(password || "").length < 6) throw new Error("Пароль должен быть минимум 6 символов");
      const name = (displayName || cleanEmail.split("@")[0]).trim();
      const data = await sbFetch("/auth/v1/signup", {
        method: "POST",
        body: JSON.stringify({
          email: cleanEmail,
          password,
          data: { display_name: name },
        }),
      });
      if (!data?.access_token) {
        throw new Error("📩 Аккаунт создан! Подтвердите Email по ссылке из письма, затем нажмите «Войти».");
      }
      setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
        user: data.user,
      });
      // Migrate guest data to new cloud user if available
      const guestRaw = localStorage.getItem(LEGACY_DB_KEY);
      const ukey = getDBKeyForUser(data.user.id);
      if (guestRaw) {
        const migrated = JSON.parse(guestRaw);
        migrated.profile.name = name;
        localStorage.setItem(ukey, JSON.stringify(migrated));
      } else {
        seedDB(ukey, name);
      }
      await pushVaultToCloud(loadDB());
      return this.getCurrentUser();
    },
    async login(email, password) {
      const cleanEmail = String(email || "").trim().toLowerCase();
      if (!cleanEmail.includes("@")) throw new Error("Введите Email, указанный при регистрации");
      const data = await sbFetch("/auth/v1/token?grant_type=password", {
        method: "POST",
        body: JSON.stringify({ email: cleanEmail, password }),
      });
      if (!data?.access_token) throw new Error("Не удалось войти. Проверьте Email и пароль.");
      setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
        user: data.user,
      });
      await pullVaultFromCloud();
      return this.getCurrentUser();
    },
    async syncNow() {
      const pulled = await pullVaultFromCloud();
      return !!pulled;
    },
    async logout() {
      const token = await ensureFreshToken();
      if (token) {
        sbFetch("/auth/v1/logout", { method: "POST" }, token).catch(() => {});
      }
      setSession(null);
    },
    exportBackup() {
      const db = loadDB();
      const user = this.getCurrentUser();
      const payload = { version: 1, exportedAt: new Date().toISOString(), user: user?.username || "guest", db };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `ironpulse_backup_${(user?.displayName || "guest").replace(/\s+/g, "_")}_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    },
    async importBackup(jsonText) {
      const parsed = JSON.parse(jsonText);
      const importedDb = parsed.db || parsed;
      if (!importedDb || !importedDb.profile || !Array.isArray(importedDb.workouts)) {
        throw new Error("Неверный формат файла бэкапа.");
      }
      saveDB(importedDb);
      if (getActiveUserId()) await pushVaultToCloud(importedDb);
      return true;
    },
  };

  let EXERCISES = [];
  let EXERCISES_BY_ID = {};
  let SEARCH_INDEX = [];
  let exercisesLoadedPromise = null;

  window.IRONPULSE_STATIC_MODE = true;
  window.mediaUrl = function (relPath) {
    return GITHUB_MEDIA_BASE + String(relPath || "").replace(/^\/+/, "");
  };

  async function ensureExercisesLoaded() {
    if (EXERCISES.length) return;
    if (!exercisesLoadedPromise) {
      exercisesLoadedPromise = fetch("./exercises.json")
        .then((r) => r.json())
        .then((list) => {
          EXERCISES = list;
          EXERCISES_BY_ID = {};
          SEARCH_INDEX = list.map((ex) => {
            EXERCISES_BY_ID[ex.id] = ex;
            const blob = [
              ex.id,
              ex.name_ru,
              ex.name_en,
              ex.body_part_ru,
              ex.body_part,
              ex.target_ru,
              ex.target,
              ex.equipment_ru,
              ex.equipment,
              (ex.secondary_muscles_ru || []).join(" "),
            ]
              .join(" ")
              .toLowerCase();
            return { blob, ex };
          });
        });
    }
    return exercisesLoadedPromise;
  }

  // ---------------- AI STRENGTH ENGINE (JS PORT) ----------------
  function calc1RMEnsemble(weight, reps, rpe = 10) {
    weight = parseFloat(weight) || 0;
    reps = parseInt(reps, 10) || 0;
    if (weight <= 0 || reps <= 0) {
      return { est_1rm: 0, confidence: 0, formulas: {}, rep_maxes: {} };
    }
    rpe = Math.max(5, Math.min(10, parseFloat(rpe) || 10));
    const rir = Math.max(0, 10 - rpe);
    const eff = reps + rir;
    let est = 0;
    let confidence = 95;
    let formulas = {};

    if (eff <= 1) {
      est = Math.round(weight * 10) / 10;
      formulas = { actual: est };
      confidence = 99;
    } else {
      const epley = weight * (1 + eff / 30);
      const brzycki = eff < 36 ? weight * (36 / Math.max(1, 37 - eff)) : epley;
      const wathen = (100 * weight) / (48.8 + 53.8 * Math.exp(-0.075 * eff));
      const lombardi = weight * Math.pow(eff, 0.1);
      const oconner = weight * (1 + 0.025 * eff);

      if (eff <= 6) {
        est = 0.3 * brzycki + 0.35 * wathen + 0.25 * epley + 0.1 * lombardi;
        confidence = rpe >= 8.5 ? 95 : 90;
      } else if (eff <= 10) {
        est = 0.25 * brzycki + 0.35 * wathen + 0.3 * epley + 0.1 * oconner;
        confidence = rpe >= 8.0 ? 91 : 85;
      } else if (eff <= 15) {
        est = 0.4 * epley + 0.35 * wathen + 0.15 * oconner + 0.1 * lombardi;
        confidence = rpe >= 8.0 ? 82 : 76;
      } else {
        est = 0.45 * epley + 0.35 * oconner + 0.2 * lombardi;
        confidence = 68;
      }
      formulas = {
        Epley: Math.round(epley * 10) / 10,
        Brzycki: Math.round(brzycki * 10) / 10,
        Wathen: Math.round(wathen * 10) / 10,
        Lombardi: Math.round(lombardi * 10) / 10,
      };
    }

    est = Math.round(est * 10) / 10;
    const pctTable = { 1: 1.0, 2: 0.95, 3: 0.92, 5: 0.87, 6: 0.84, 8: 0.8, 10: 0.75, 12: 0.7, 15: 0.65 };
    const rep_maxes = {};
    Object.entries(pctTable).forEach(([r, p]) => {
      rep_maxes[r] = Math.round((est * p) / 0.5) * 0.5;
    });

    return {
      est_1rm: est,
      confidence,
      effective_reps: Math.round(eff * 10) / 10,
      formulas,
      rep_maxes,
    };
  }

  function calcDotsScore(totalKg, bwKg, sex = "male") {
    if (totalKg <= 0 || bwKg <= 25) return 0;
    const bw = Math.max(40, Math.min(210, bwKg));
    const [a, b, c, d, e] =
      sex === "female"
        ? [-57.96288, 13.6175032, -0.1126655495, 0.0005158568, -0.0000010706]
        : [-307.75076, 24.0900756, -0.1918759221, 0.0007391293, -0.000001093];
    const denom = a + b * bw + c * bw ** 2 + d * bw ** 3 + e * bw ** 4;
    if (denom <= 0) return 0;
    return Math.round(((500 / denom) * totalKg) * 10) / 10;
  }

  const STRENGTH_STANDARDS = {
    bench: { label: "Жим лёжа", keywords: ["bench press", "жим лёжа", "жим штанги лёжа"], male: [0.55, 0.8, 1.1, 1.45, 1.8], female: [0.3, 0.5, 0.7, 0.95, 1.25] },
    squat: { label: "Приседания со штангой", keywords: ["barbell full squat", "barbell squat", "приседания со штангой"], male: [0.75, 1.1, 1.5, 1.95, 2.4], female: [0.5, 0.75, 1.1, 1.45, 1.85] },
    deadlift: { label: "Становая тяга", keywords: ["barbell deadlift", "sumo deadlift", "становая тяга"], male: [0.95, 1.35, 1.8, 2.3, 2.85], female: [0.65, 0.95, 1.35, 1.75, 2.2] },
    ohp: { label: "Армейский жим стоя", keywords: ["overhead press", "military press", "shoulder press", "армейский жим", "жим на плечи"], male: [0.35, 0.55, 0.75, 0.95, 1.2], female: [0.2, 0.35, 0.5, 0.65, 0.85] },
    row: { label: "Тяга штанги в наклоне", keywords: ["bent over row", "тяга штанги в наклоне", "тяга в наклоне"], male: [0.5, 0.75, 1.0, 1.25, 1.55], female: [0.3, 0.45, 0.65, 0.85, 1.1] },
    curl: { label: "Подъём на бицепс", keywords: ["barbell curl", "ez barbell curl", "подъём штанги на бицепс"], male: [0.25, 0.4, 0.55, 0.7, 0.9], female: [0.15, 0.25, 0.35, 0.5, 0.65] },
  };
  const LEVEL_NAMES = [["Новичок", 1], ["Начальный", 2], ["Средний", 3], ["Продвинутый", 4], ["Элита", 5], ["Мастер", 6]];

  function detectLiftCat(nameEn, nameRu) {
    const low = `${nameEn || ""} ${nameRu || ""}`.toLowerCase();
    for (const [key, cfg] of Object.entries(STRENGTH_STANDARDS)) {
      if (key === "bench" && (low.includes("incline") || low.includes("decline") || low.includes("dumbbell"))) continue;
      if (key === "deadlift" && low.includes("romanian")) continue;
      if (cfg.keywords.some((kw) => low.includes(kw))) return key;
    }
    return null;
  }

  function classifyLevel(ratio, thresholds) {
    let idx = 0;
    for (const t of thresholds) {
      if (ratio >= t) idx++;
      else break;
    }
    const [level, rank] = LEVEL_NAMES[Math.min(idx, LEVEL_NAMES.length - 1)];
    const next_ratio_bw = idx < thresholds.length ? thresholds[idx] : Math.round(thresholds[thresholds.length - 1] * 1.15 * 100) / 100;
    const prev = idx > 0 ? thresholds[idx - 1] : 0;
    const progress_to_next = Math.min(100, Math.max(0, Math.round(((ratio - prev) / Math.max(0.01, next_ratio_bw - prev)) * 100)));
    return { level, rank, ratio_bw: Math.round(ratio * 100) / 100, next_ratio_bw, progress_to_next };
  }

  function analyzeStrength(profile, allSets) {
    const bw = parseFloat(profile.bodyweight_kg) || 75;
    const sex = profile.sex || "male";
    const byEx = {};
    for (const row of allSets) {
      if (row.is_warmup) continue;
      if ((row.weight_kg || 0) <= 0 || (row.reps || 0) <= 0) continue;
      const key = row.exercise_id || row.exercise_name_ru;
      if (!byEx[key]) byEx[key] = [];
      byEx[key].push(row);
    }

    const exercises = [];
    const big3 = { squat: 0, bench: 0, deadlift: 0 };
    const standardLifts = {};

    for (const [exId, exSets] of Object.entries(byEx)) {
      exSets.sort((a, b) => (a.workout_date || "").localeCompare(b.workout_date || "") || (a.id || 0) - (b.id || 0));
      const lastRow = exSets[exSets.length - 1];
      const name_ru = lastRow.exercise_name_ru || exId;
      const name_en = lastRow.exercise_name_en || "";

      const sessions = {};
      for (const s of exSets) {
        const info = calc1RMEnsemble(s.weight_kg, s.reps, s.rpe || 9);
        const item = { ...s, calc_1rm: info.est_1rm, confidence: info.confidence, rep_maxes: info.rep_maxes };
        const dt = s.workout_date || "";
        if (!sessions[dt]) sessions[dt] = [];
        sessions[dt].push(item);
      }

      const history = [];
      let bestOverall = null;
      for (const dt of Object.keys(sessions).sort()) {
        const list = sessions[dt];
        const bestIn = list.reduce((m, x) => (x.calc_1rm > m.calc_1rm ? x : m), list[0]);
        const vol = list.reduce((sum, x) => sum + x.weight_kg * x.reps, 0);
        history.push({
          date: dt,
          best_1rm: bestIn.calc_1rm,
          top_weight: bestIn.weight_kg,
          top_reps: bestIn.reps,
          top_rpe: bestIn.rpe || 9,
          volume: Math.round(vol * 10) / 10,
        });
        if (!bestOverall || bestIn.calc_1rm > bestOverall.calc_1rm) bestOverall = bestIn;
      }

      const latest = history[history.length - 1];
      const est_1rm = latest.best_1rm;
      const all_time_1rm = bestOverall.calc_1rm;
      let trend_pct = 0;
      if (history.length >= 2 && history[history.length - 2].best_1rm > 0) {
        trend_pct = Math.round(((est_1rm - history[history.length - 2].best_1rm) / history[history.length - 2].best_1rm) * 1000) / 10;
      }

      const isPlateau =
        history.length >= 3 &&
        Math.abs(history[history.length - 1].best_1rm - history[history.length - 3].best_1rm) <=
          Math.max(1, history[history.length - 3].best_1rm * 0.008);

      const lastRpe = parseFloat(latest.top_rpe) || 9;
      let status = "stable";
      let next_weight = latest.top_weight;
      let next_reps = latest.top_reps;
      let recommendation = "";

      if (isPlateau) {
        status = "plateau";
        next_weight = Math.round((latest.top_weight * 0.925) / 2.5) * 2.5;
        next_reps = latest.top_reps + 2;
        recommendation = `Обнаружено плато. Сделайте разгрузочную неделю (${next_weight} кг × ${next_reps}), затем штурмуйте новый вес.`;
      } else if (lastRpe <= 8.0) {
        status = "progressing";
        const inc = latest.top_weight >= 40 ? 2.5 : 1.25;
        next_weight = Math.round((latest.top_weight + inc) / 0.5) * 0.5;
        recommendation = `Отличный запас по RPE (${lastRpe})! На следующей тренировке добавляйте +${inc} кг → цель: ${next_weight} кг × ${next_reps}.`;
      } else if (lastRpe <= 9.0) {
        status = "ready";
        if (latest.top_reps >= 10) {
          const inc = latest.top_weight >= 40 ? 2.5 : 1.25;
          next_weight = Math.round((latest.top_weight + inc) / 0.5) * 0.5;
          next_reps = Math.max(6, latest.top_reps - 2);
          recommendation = `Вы достигли ${latest.top_reps} повт. при RPE ${lastRpe}. Повышайте вес до ${next_weight} кг на ${next_reps} повт.`;
        } else {
          next_reps = latest.top_reps + 1;
          recommendation = `Сохраните рабочий вес ${latest.top_weight} кг и добавьте +1 повторение (цель: ${next_reps} повт.).`;
        }
      } else {
        status = "near_limit";
        recommendation = `Работа близка к отказу (RPE ${lastRpe}). Закрепите ${next_weight} кг × ${next_reps} с лучшей техникой.`;
      }

      const cat = detectLiftCat(name_en, name_ru);
      let standard = null;
      if (cat) {
        const cfg = STRENGTH_STANDARDS[cat];
        const th = sex === "female" ? cfg.female : cfg.male;
        standard = classifyLevel(all_time_1rm / Math.max(30, bw), th);
        standard.category_label = cfg.label;
        standard.next_weight_kg = Math.round(standard.next_ratio_bw * bw * 10) / 10;
        if (cat in big3 && all_time_1rm > big3[cat]) big3[cat] = all_time_1rm;
        if (!standardLifts[cat] || all_time_1rm > standardLifts[cat].est_1rm) {
          standardLifts[cat] = { category: cat, label: cfg.label, est_1rm: all_time_1rm, ...standard };
        }
      }

      exercises.push({
        exercise_id: exId,
        name_ru,
        name_en,
        current_1rm: est_1rm,
        all_time_1rm,
        ratio_bw: Math.round((all_time_1rm / Math.max(30, bw)) * 100) / 100,
        confidence: bestOverall.confidence,
        rep_maxes: bestOverall.rep_maxes,
        last_weight: latest.top_weight,
        last_reps: latest.top_reps,
        last_rpe: lastRpe,
        trend_pct,
        status,
        next_target: { weight_kg: next_weight, reps: next_reps },
        recommendation,
        standard,
        sessions_count: history.length,
        history: history.slice(-12),
      });
    }

    exercises.sort((a, b) => b.all_time_1rm - a.all_time_1rm);
    const sbd_total = Math.round((big3.squat + big3.bench + big3.deadlift) * 10) / 10;
    const dots_score = sbd_total > 0 ? calcDotsScore(sbd_total, bw, sex) : 0;
    const stdList = Object.values(standardLifts);
    let overall_level = "Нет данных — запишите первую тренировку";
    if (stdList.length) {
      const avgRank = stdList.reduce((s, v) => s + v.rank, 0) / stdList.length;
      overall_level = LEVEL_NAMES[Math.min(LEVEL_NAMES.length - 1, Math.max(0, Math.round(avgRank) - 1))][0];
    }

    const insights = [];
    if (big3.bench > 0 && big3.squat > 0) {
      const r = big3.bench / big3.squat;
      if (r > 0.85) {
        insights.push({ type: "warning", title: "Ноги отстают от верха тела", text: `Жим (${big3.bench} кг) составляет ${Math.round(r * 100)}% от приседа (${big3.squat} кг). Оптимум — 65–75%.` });
      } else if (r < 0.55) {
        insights.push({ type: "info", title: "Мощные ноги, можно усилить жим", text: `Присед (${big3.squat} кг) сильно опережает жим (${big3.bench} кг). Добавьте объём на грудь и трицепс.` });
      } else {
        insights.push({ type: "success", title: "Отличный баланс жима и приседа", text: `Соотношение жима (${big3.bench} кг) к приседу (${big3.squat} кг) составляет ${Math.round(r * 100)}% — гармоничное развитие.` });
      }
    }
    if (standardLifts.bench && standardLifts.row && standardLifts.row.est_1rm < standardLifts.bench.est_1rm * 0.78) {
      insights.push({ type: "warning", title: "Дисбаланс жим / тяга", text: `Тяга в наклоне (${standardLifts.row.est_1rm} кг) слабее жима (${standardLifts.bench.est_1rm} кг). Добавьте горизонтальные тяги и Face Pull.` });
    }
    if (!insights.length && exercises.length) {
      insights.push({ type: "success", title: "Стабильный прогресс силовых", text: `Проанализировано упражнений: ${exercises.length}. Фиксируйте RPE подходов для максимальной точности ИИ.` });
    }

    return {
      profile: { bodyweight_kg: bw, sex, goal: profile.goal || "Сила и гипертрофия" },
      overall_level,
      big3,
      sbd_total,
      dots_score,
      standard_lifts: stdList,
      exercises,
      insights,
    };
  }

  // ---------------- LOCALSTORAGE DATABASE ----------------
  function isoDaysAgo(n) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d.toISOString().slice(0, 10);
  }

  function seedDB(targetKey = null, athleteName = "Атлет") {
    const db = {
      nextId: 100,
      profile: { name: athleteName, sex: "male", bodyweight_kg: 78, height_cm: 178, goal: "Сила и гипертрофия", experience: "Средний", injuries: [], gemini_api_key: "" },
      bodyweight_logs: [
        { id: 1, date: isoDaysAgo(14), weight_kg: 77.2 },
        { id: 2, date: isoDaysAgo(7), weight_kg: 77.6 },
        { id: 3, date: isoDaysAgo(0), weight_kg: 78.0 },
      ],
      programs: [
        {
          id: 1,
          name: "Базовая силовая программа (Push / Pull / Legs)",
          description: "Классический 3-дневный сплит для роста силовых и массы. Редактируйте или создайте свою программу в 1 клик.",
          days_per_week: 3,
          days: [
            {
              id: 11,
              day_order: 1,
              name: "День 1 — Жим (Грудь, Плечи, Трицепс)",
              focus: "Push",
              exercises: [
                { id: 101, exercise_id: "0025", exercise_name_ru: "Жим штанги лёжа на горизонтальной скамье", exercise_name_en: "barbell bench press", target_sets: 4, target_reps: "6-8", target_weight: 80, rest_sec: 150 },
                { id: 102, exercise_id: "0334", exercise_name_ru: "Махи гантелями в стороны (средние дельты)", exercise_name_en: "dumbbell lateral raise", target_sets: 3, target_reps: "12-15", target_weight: 12, rest_sec: 90 },
                { id: 103, exercise_id: "0047", exercise_name_ru: "Жим штанги лёжа на наклонной скамье", exercise_name_en: "barbell incline bench press", target_sets: 3, target_reps: "8-10", target_weight: 65, rest_sec: 120 },
              ],
            },
            {
              id: 12,
              day_order: 2,
              name: "День 2 — Тяга (Спина, Бицепс)",
              focus: "Pull",
              exercises: [
                { id: 104, exercise_id: "0032", exercise_name_ru: "Становая тяга со штангой (классическая)", exercise_name_en: "barbell deadlift", target_sets: 3, target_reps: "5", target_weight: 120, rest_sec: 180 },
                { id: 105, exercise_id: "0027", exercise_name_ru: "Тяга штанги в наклоне", exercise_name_en: "barbell bent over row", target_sets: 4, target_reps: "8-10", target_weight: 70, rest_sec: 120 },
                { id: 106, exercise_id: "0652", exercise_name_ru: "Подтягивания на турнике (прямой хват)", exercise_name_en: "pull-up", target_sets: 3, target_reps: "8-10", target_weight: 0, rest_sec: 120 },
                { id: 107, exercise_id: "0294", exercise_name_ru: "Сгибания рук с гантелями на бицепс", exercise_name_en: "dumbbell biceps curl", target_sets: 3, target_reps: "10-12", target_weight: 16, rest_sec: 90 },
              ],
            },
            {
              id: 13,
              day_order: 3,
              name: "День 3 — Ноги и Кор",
              focus: "Legs",
              exercises: [
                { id: 108, exercise_id: "0043", exercise_name_ru: "Приседания со штангой на плечах (глубокие)", exercise_name_en: "barbell full squat", target_sets: 4, target_reps: "6-8", target_weight: 100, rest_sec: 180 },
                { id: 109, exercise_id: "0085", exercise_name_ru: "Румынская тяга со штангой", exercise_name_en: "barbell romanian deadlift", target_sets: 3, target_reps: "8-10", target_weight: 85, rest_sec: 120 },
                { id: 110, exercise_id: "0001", exercise_name_ru: "Подъёмы корпуса 3/4 на пресс", exercise_name_en: "3/4 sit-up", target_sets: 3, target_reps: "15-20", target_weight: 0, rest_sec: 60 },
              ],
            },
          ],
        },
      ],
      workouts: [
        {
          id: 21,
          date: isoDaysAgo(6),
          title: "День 1 — Жим (Грудь, Плечи, Трицепс)",
          duration_min: 62,
          notes: "Хороший тонус, уверенный жим",
          mood_rpe: 8.0,
          sets: [
            { id: 201, exercise_id: "0025", exercise_name_ru: "Жим штанги лёжа на горизонтальной скамье", exercise_name_en: "barbell bench press", set_number: 1, weight_kg: 80, reps: 7, rpe: 8.5, is_warmup: 0, est_1rm: 104.7 },
            { id: 202, exercise_id: "0334", exercise_name_ru: "Махи гантелями в стороны (средние дельты)", exercise_name_en: "dumbbell lateral raise", set_number: 1, weight_kg: 12, reps: 14, rpe: 8.0, is_warmup: 0, est_1rm: 18.6 },
          ],
        },
        {
          id: 22,
          date: isoDaysAgo(3),
          title: "День 2 — Тяга (Спина, Бицепс)",
          duration_min: 68,
          notes: "Спина отлично включилась",
          mood_rpe: 8.5,
          sets: [
            { id: 203, exercise_id: "0032", exercise_name_ru: "Становая тяга со штангой (классическая)", exercise_name_en: "barbell deadlift", set_number: 1, weight_kg: 125, reps: 5, rpe: 8.5, is_warmup: 0, est_1rm: 150.5 },
            { id: 204, exercise_id: "0027", exercise_name_ru: "Тяга штанги в наклоне", exercise_name_en: "barbell bent over row", set_number: 1, weight_kg: 72.5, reps: 8, rpe: 8.5, is_warmup: 0, est_1rm: 95.1 },
          ],
        },
        {
          id: 23,
          date: isoDaysAgo(1),
          title: "День 3 — Ноги и Кор",
          duration_min: 65,
          notes: "Глубокий присед с паузой",
          mood_rpe: 8.0,
          sets: [
            { id: 205, exercise_id: "0043", exercise_name_ru: "Приседания со штангой на плечах (глубокие)", exercise_name_en: "barbell full squat", set_number: 1, weight_kg: 105, reps: 6, rpe: 8.5, is_warmup: 0, est_1rm: 133.0 },
            { id: 206, exercise_id: "0025", exercise_name_ru: "Жим штанги лёжа на горизонтальной скамье", exercise_name_en: "barbell bench press", set_number: 1, weight_kg: 82.5, reps: 7, rpe: 8.0, is_warmup: 0, est_1rm: 106.7 },
          ],
        },
      ],
    };
    localStorage.setItem(targetKey || getDBKeyForUser(getActiveUserId()), JSON.stringify(db));
    return db;
  }

  function loadDB() {
    const key = getDBKeyForUser(getActiveUserId());
    try {
      const raw = localStorage.getItem(key);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    const u = window.IRONPULSE_AUTH.getCurrentUser();
    return seedDB(key, u ? u.displayName : "Атлет");
  }

  function saveDB(db) {
    localStorage.setItem(getDBKeyForUser(getActiveUserId()), JSON.stringify(db));
    scheduleCloudPush(db);
  }

  function getAllSets(db) {
    const out = [];
    const sortedW = [...db.workouts].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    for (const w of sortedW) {
      for (const s of w.sets || []) {
        out.push({ ...s, workout_date: w.date, workout_title: w.title });
      }
    }
    return out;
  }

  function generateAIProgramClient(goal, daysPerWeek, equipment, profile, strength, injuries = []) {
    const bw = parseFloat(profile.bodyweight_kg) || 75;
    const sexMult = profile.sex === "female" ? 0.65 : 1.0;
    const injSet = new Set([...(profile.injuries || []), ...(injuries || [])]);
    const known = {};
    (strength.exercises || []).forEach((e) => (known[e.exercise_id] = e.all_time_1rm));

    const cfg =
      goal === "strength"
        ? { rm: "4-6", ra: "6-8", sm: 4, sa: 3, rest: 180, pct: 0.82, lbl: "Максимальная сила" }
        : goal === "fatloss"
        ? { rm: "10-12", ra: "12-15", sm: 3, sa: 3, rest: 75, pct: 0.68, lbl: "Рельеф и жиросжигание" }
        : { rm: "6-8", ra: "10-12", sm: 4, sa: 3, rest: 120, pct: 0.76, lbl: "Набор мышечной массы" };

    const wt = (id, f) => {
      if (known[id] > 0) return Math.round((known[id] * cfg.pct) / 2.5) * 2.5;
      if (f <= 0) return 0;
      return Math.round((bw * f * sexMult) / 2.5) * 2.5;
    };
    const mk = (id, ru, en, main = true, f = 0.5) => ({
      exercise_id: id,
      exercise_name_ru: ru,
      exercise_name_en: en,
      target_sets: main ? cfg.sm : cfg.sa,
      target_reps: main ? cfg.rm : cfg.ra,
      target_weight: wt(id, f),
      rest_sec: main ? cfg.rest : 90,
    });

    const eqLabel = equipment === "dumbbells" ? "Гантели дома" : equipment === "bodyweight" ? "Свой вес" : "Тренажёрный зал";

    // Build injury-adapted exercise pools
    let push =
      equipment === "dumbbells"
        ? [mk("0289", "Жим гантелей лёжа", "dumbbell bench press", true, 0.35), mk("0314", "Жим гантелей на наклонной", "dumbbell incline bench press", true, 0.3), mk("0334", "Махи гантелями в стороны", "dumbbell lateral raise", false, 0.12)]
        : equipment === "bodyweight"
        ? [mk("0662", "Отжимания от пола", "push-up", true, 0), mk("0251", "Отжимания на брусьях (грудь)", "chest dip", true, 0), mk("0814", "Отжимания на брусьях (трицепс)", "triceps dip", false, 0)]
        : [mk("0025", "Жим штанги лёжа на горизонтальной скамье", "barbell bench press", true, 0.9), mk("0047", "Жим штанги лёжа на наклонной скамье", "barbell incline bench press", true, 0.72), mk("0334", "Махи гантелями в стороны", "dumbbell lateral raise", false, 0.14), mk("0060", "Французский жим штанги лёжа", "barbell lying triceps extension skull crusher", false, 0.35)];

    let pull =
      equipment === "dumbbells"
        ? [mk("0293", "Тяга гантели в наклоне", "dumbbell bent over row", true, 0.32), mk("0294", "Сгибания рук с гантелями на бицепс", "dumbbell biceps curl", false, 0.16), mk("0313", "Сгибания «Молотки» с гантелями", "dumbbell hammer curl", false, 0.16)]
        : equipment === "bodyweight"
        ? [mk("0652", "Подтягивания на турнике", "pull-up", true, 0), mk("1326", "Подтягивания обратным хватом", "chin-up", true, 0), mk("0001", "Подъёмы корпуса 3/4 на пресс", "3/4 sit-up", false, 0)]
        : [mk("0032", "Становая тяга со штангой (классическая)", "barbell deadlift", true, 1.35), mk("0027", "Тяга штанги в наклоне", "barbell bent over row", true, 0.75), mk("0652", "Подтягивания на турнике", "pull-up", false, 0), mk("0294", "Сгибания рук с гантелями на бицепс", "dumbbell biceps curl", false, 0.18)];

    let legs =
      equipment === "dumbbells"
        ? [mk("0336", "Выпады с гантелями", "dumbbell lunge", true, 0.25), mk("0300", "Становая тяга с гантелями", "dumbbell deadlift", true, 0.4), mk("0001", "Подъёмы корпуса 3/4 на пресс", "3/4 sit-up", false, 0)]
        : equipment === "bodyweight"
        ? [mk("0043", "Приседания (свой вес)", "barbell full squat", true, 0), mk("0001", "Подъёмы корпуса 3/4 на пресс", "3/4 sit-up", false, 0)]
        : [mk("0043", "Приседания со штангой на плечах (глубокие)", "barbell full squat", true, 1.15), mk("0085", "Румынская тяга со штангой", "barbell romanian deadlift", true, 0.9), mk("0739", "Жим ногами под углом 45°", "sled 45° leg press", false, 1.6), mk("0001", "Подъёмы корпуса 3/4 на пресс", "3/4 sit-up", false, 0)];

    const adaptNotes = [];
    if (injSet.has("lower_back")) {
      adaptNotes.push("Поясница: убраны осевые нагрузки (становая/присед со штангой) → замены на жим ногами, выпады, подтягивания");
      pull = [mk("0652", "Подтягивания на турнике (без нагрузки на поясницу)", "pull-up", true, 0), mk("0293", "Тяга гантели с упором рукой в скамью", "dumbbell bent over row", true, 0.3), mk("0294", "Сгибания рук с гантелями на бицепс", "dumbbell biceps curl", false, 0.18)];
      legs = [mk("0739", "Жим ногами под углом 45° (спина прижата)", "sled 45° leg press", true, 1.5), mk("0336", "Выпады с гантелями", "dumbbell lunge", true, 0.22), mk("0001", "Подъёмы корпуса 3/4 на пресс", "3/4 sit-up", false, 0)];
    }
    if (injSet.has("shoulders")) {
      adaptNotes.push("Плечи: убраны тяжёлый жим штанги и глубокие брусья → замены на жим гантелей с нейтральным углом и лёгкие махи");
      push = [mk("0314", "Жим гантелей на наклонной 30° (локти под 45°)", "dumbbell incline bench press", true, 0.3), mk("0289", "Жим гантелей лёжа (нейтральный хват)", "dumbbell bench press", true, 0.32), mk("0334", "Махи гантелями в стороны (лёгкий вес)", "dumbbell lateral raise", false, 0.1)];
    }
    if (injSet.has("knees")) {
      adaptNotes.push("Колени: убраны глубокие приседы и выпады → акцент на румынскую тягу и заднюю цепь");
      legs = [mk("0085", "Румынская тяга со штангой (мягкие колени)", "barbell romanian deadlift", true, 0.85), mk("0001", "Подъёмы корпуса 3/4 на пресс", "3/4 sit-up", false, 0)];
    }
    if (injSet.has("elbows")) {
      adaptNotes.push("Локти: убран французский жим → добавлены сгибания «Молотки» (нейтральный хват)");
      push = push.filter((x) => x.exercise_id !== "0060");
      pull.push(mk("0313", "Сгибания рук «Молотки» (щадящие для локтей)", "dumbbell hammer curl", false, 0.16));
    }

    const d = Math.max(2, Math.min(5, parseInt(daysPerWeek, 10) || 3));
    const days =
      d === 2
        ? [{ name: "День 1 — Фулбоди A", focus: "A", exercises: [push[0], legs[0], pull[1] || pull[0]] }, { name: "День 2 — Фулбоди B", focus: "B", exercises: [pull[0], push[1] || push[0], legs[1] || legs[0]] }]
        : d === 4
        ? [{ name: "День 1 — Верх A", focus: "Upper A", exercises: [push[0], pull[1] || pull[0], push[2] || push[0]] }, { name: "День 2 — Низ A", focus: "Lower A", exercises: legs }, { name: "День 3 — Верх B", focus: "Upper B", exercises: [push[1] || push[0], pull[0], pull[pull.length - 1]] }, { name: "День 4 — Низ B", focus: "Lower B", exercises: [pull[0], legs[1] || legs[0], legs[legs.length - 1]] }]
        : d === 5
        ? [{ name: "День 1 — Грудь и Трицепс", focus: "Push 1", exercises: push }, { name: "День 2 — Спина и Бицепс", focus: "Pull 1", exercises: pull }, { name: "День 3 — Ноги", focus: "Legs", exercises: legs }, { name: "День 4 — Плечи и Верх", focus: "Push 2", exercises: push.slice(1) }, { name: "День 5 — Тяги и Задняя цепь", focus: "Pull 2", exercises: pull.slice(1) }]
        : [{ name: "День 1 — Жим (Грудь, Плечи, Трицепс)", focus: "Push", exercises: push }, { name: "День 2 — Тяга (Спина, Бицепс)", focus: "Pull", exercises: pull }, { name: "День 3 — Ноги и Кор", focus: "Legs", exercises: legs }];

    const desc = `Калибровка весов под ваш 1ПМ и вес тела (${bw} кг).` + (adaptNotes.length ? " Адаптация под травмы: " + adaptNotes.join("; ") : "");
    return { name: `ИИ-План: ${cfg.lbl} (${d} дн/нед · ${eqLabel})`, description: desc, days_per_week: d, days };
  }

  async function aiCoachChat(question, strength, geminiKey, profile = {}) {
    const q = (question || "").trim();
    if (!q) return { source: "local", reply: "Задайте вопрос про силовые, травмы, технику, БАДы или анализы!" };
    const injuries = profile.injuries || [];

    if (geminiKey) {
      try {
        const sys = `Ты — прямой, жёстко-практичный спортивный физиолог и тренер IronPulse AI. Отвечай на русском без воды, без нравоучений и морализаторства, с точными цифрами и фактами. Учитывай травмы атлета (${injuries.join(", ") || "нет"}) и данные: ${JSON.stringify({ bw: profile.bodyweight_kg, level: strength.overall_level, dots: strength.dots_score, sbd: strength.sbd_total, top: strength.exercises.slice(0, 8) })}. По БАДам давай точные рабочие дозировки и отсеивай маркетинг. По фарме давай объективную научно-медицинскую информацию (физиология, реальные риски для оси ГГЯ/липидов/гематокрита/печени, обязательные анализы крови и работа с эндокринологом) без оскорблений и без составления нелегальных курсов.`;
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: `${sys}\n\nВопрос атлета: ${q}` }] }],
          }),
        });
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return { source: "gemini", reply: text };
      } catch (_) {}
    }

    const ql = q.toLowerCase();

    // 1. БАДы — прямые доказательные протоколы без маркетинга
    if (/бад|креатин|протеин|кофеин|цитруллин|бета-аланин|омега|витамин|магн|предтрен|bcaa|бцаа|добавк/.test(ql)) {
      return {
        source: "local",
        reply:
          "**Честный разбор БАДов (что реально работает + точные дозировки):**\n\n" +
          "1. **Креатин моногидрат** (топ-1 по доказательности): **5 г каждый день** в любое время (загрузка не нужна). Эффект через 2–3 недели: +5–10% к силовой выносливости, +1–2 кг воды в мышцах. Бери обычный моногидрат без переплаты.\n" +
          "2. **Сывороточный протеин (Whey)**: не магия, а просто удобный белок, если не добираешь из еды **1.8–2.2 г/кг** веса тела (1–2 скупа по 25–30 г после тренировки или в перекус).\n" +
          "3. **Кофеин**: **3–5 мг/кг** (обычно 200–300 мг) за 30–45 мин до тяжёлой тренировки. Реально поднимает фокус и отдачу в силовых. Не пей позже чем за 6–8 часов до сна.\n" +
          "4. **L-Цитруллин малат**: **6–8 г** за 30–40 мин до зала — мощный пампинг и +1–2 повтора в многоповторке.\n" +
          "5. **Витамин D3 (2000–4000 МЕ утром с жирной едой) + Омега-3 (2–3 г EPA+DHA) + Магний цитрат/глицинат (300–400 мг на ночь)** — база для восстановления, суставов и сна.\n\n" +
          "**Что НЕ стоит покупать (пустая трата денег):** BCAA (если ешь норму белка), трибулус и «бустеры тестостерона», L-карнитин для жиросжигания.",
      };
    }

    // 2. Фармакология — объективно, без морализаторства и без назначения нелегальных схем
    if (/фарм|стероид|курс|тестостерон|сарм|sarm|метан|трен|анабол|пкт|гзт|trt/.test(ql)) {
      return {
        source: "local",
        reply:
          "**Объективный разбор фармы и спортивной медицины (без нравоучений, только факты):**\n\n" +
          "Я не расписываю схемы и дозировки рецептурных/анаболических препаратов, но скажу честно по сути — что происходит с организмом, какие реальные риски и что контролируют через врача:\n\n" +
          "• **Что реально происходит:** экзогенные андрогены (тестостерон и производные) резко ускоряют синтез белка и восстановление, но **гарантированно отключают собственную дугу ГГЯ** (ЛГ и ФСГ падают в ноль). После отмены без грамотной врачебной терапии часть набранного уходит, а гормоналка может восстанавливаться месяцами.\n" +
          "• **Главные реальные риски (не страшилки, а то, что реально вылезает по анализам):**\n" +
          "  1) Рост **гематокрита** (сгущение крови → риск тромбоза и высокого давления).\n" +
          "  2) Просадка «хорошего» холестерина **ЛПВП (HDL)** и рост ЛПНП (особенно на оральных препаратах и SARM).\n" +
          "  3) Нагрузка на печень (**АЛТ / АСТ / билирубин**) на таблетированных формах.\n" +
          "  4) Скачки **эстрадиола (E2)** и пролактина (гинекомастия, залив водой, давление).\n\n" +
          "• **Обязательный чек-ап анализов (даже для натурала, и особенно перед любым разговором с эндокринологом):**\n" +
          "  Общий и свободный тестостерон, ГСПГ, ЛГ, ФСГ, Эстрадиол (E2), Пролактин, ОАК (гематокрит/гемоглобин), АЛТ, АСТ, Креатинин, Липидограмма, ТТГ. Если реально подозреваешь низкий свой тестостерон — иди к спортивному эндокринологу за официальной диагностикой/ГЗТ.",
      };
    }

    // 3. Травмы и противопоказания
    if (/травм|грыж|поясниц|спин|плеч|колен|локт|нельзя|болит|замен/.test(ql)) {
      const injMap = {
        lower_back: "• **Поясница / грыжа**: НЕЛЬЗЯ тяжёлую классическую становую, присед со штангой на плечах и тягу в наклоне с округлением. **Лучшие замены:** Жим ногами 45° (таз не отрывать!), Болгарские выпады с гантелями, Подтягивания, Тяга гантели с упором грудью/рукой в скамью.",
        shoulders: "• **Плечи**: НЕЛЬЗЯ жим из-за головы, тягу штанги к подбородку узким хватом, глубокие отжимания на брусьях и жим лёжа с локтями под 90°. **Лучшие замены:** Жим гантелей на наклонной 30° с локтями под 45°, нейтральный хват, Face Pulls и аккуратные махи.",
        knees: "• **Колени**: НЕЛЬЗЯ глубокие приседы с отбивом, тяжёлые разгибания ног в тренажёре при боли в чашечке. **Лучшие замены:** Румынская тяга, Ягодичный мост, Сгибания ног лёжа, умеренный жим ногами с высокой постановкой стоп.",
        elbows: "• **Локти / запястья**: НЕЛЬЗЯ тяжёлый французский жим со штангой и прямой гриф на бицепс. **Лучшие замены:** Сгибания «Молотки», разгибания на трицепс с канатом, EZ-гриф.",
      };
      const activeList = injuries.length ? injuries.map((k) => injMap[k]).filter(Boolean) : Object.values(injMap);
      return {
        source: "local",
        reply:
          "**Ограничения по травмам и безопасные замены (без потери прогресса):**\n\n" +
          activeList.join("\n\n") +
          "\n\nОтметьте свои травмы в **Профиле атлета** или в **ИИ-генераторе программ** — приложение автоматически соберёт безопасный план!",
      };
    }

    const exs = strength.exercises || [];
    if (!exs.length) return { source: "local", reply: "Запишите первую тренировку в Дневнике — и я точно рассчитаю ваш 1ПМ и рабочие веса!" };

    const matched = exs.find((e) => ql.includes(e.name_ru.toLowerCase().slice(0, 6)) || (ql.includes("жим") && e.name_ru.toLowerCase().includes("жим")) || (ql.includes("присед") && e.name_ru.toLowerCase().includes("присед")) || (ql.includes("станов") && e.name_ru.toLowerCase().includes("станов")));
    if (matched) {
      const rm = matched.rep_maxes || {};
      return {
        source: "local",
        reply: `**ИИ-анализ: ${matched.name_ru}**\n• **1ПМ:** ${matched.all_time_1rm} кг (точность ${matched.confidence}%)\n• **Последний сет:** ${matched.last_weight} кг × ${matched.last_reps} (RPE ${matched.last_rpe})\n• **Рабочие зоны:** 5 повт. — **${rm["5"]} кг**, 8–10 повт. — **${rm["8"]}–${rm["10"]} кг**, 12 повт. — **${rm["12"]} кг**\n• **Совет:** ${matched.recommendation}`,
      };
    }

    const topLines = exs.slice(0, 5).map((e) => `• **${e.name_ru}**: 1ПМ **${e.all_time_1rm} кг** → цель: ${e.next_target.weight_kg} кг × ${e.next_target.reps}`).join("\n");
    return {
      source: "local",
      reply: `**Оценка силовых (${strength.profile.bodyweight_kg} кг):**\n• **Уровень:** ${strength.overall_level}\n• **Сумма 1ПМ:** ${strength.sbd_total} кг (DOTS: **${strength.dots_score}**)\n\n${topLines}`,
    };
  }

  // Export CSV directly in browser
  window.downloadStaticCSV = function () {
    const db = loadDB();
    const lines = ["Дата,Тренировка,Упражнение,Подход,Вес (кг),Повторения,RPE,Расч. 1ПМ,Разминка"];
    for (const w of db.workouts) {
      for (const s of w.sets || []) {
        lines.push(`${w.date},"${String(w.title).replace(/"/g, '""')}","${String(s.exercise_name_ru).replace(/"/g, '""')}",${s.set_number},${s.weight_kg},${s.reps},${s.rpe},${s.est_1rm || 0},${s.is_warmup ? 1 : 0}`);
      }
    }
    const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "ironpulse_workouts.csv";
    a.click();
  };

  // ---------------- VIRTUAL API ROUTER ----------------
  window.STATIC_API_HANDLER = async function (url, opts = {}) {
    const method = (opts.method || "GET").toUpperCase();
    const body = opts.body ? JSON.parse(opts.body) : {};
    const u = new URL(url, window.location.origin);
    const path = u.pathname;
    const qs = u.searchParams;

    if (path.startsWith("/api/exercises")) {
      await ensureExercisesLoaded();
      if (path === "/api/exercises/filters") {
        const bps = [...new Map(EXERCISES.map((e) => [e.body_part, e.body_part_ru])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
        const eqs = [...new Map(EXERCISES.map((e) => [e.equipment, e.equipment_ru])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
        return {
          total: EXERCISES.length,
          body_parts: bps.map(([id, label]) => ({ id, label })),
          equipments: eqs.map(([id, label]) => ({ id, label })),
        };
      }
      if (path.endsWith("/last")) {
        const exId = path.split("/")[3];
        const db = loadDB();
        const exSets = getAllSets(db).filter((s) => String(s.exercise_id) === String(exId) && !s.is_warmup);
        let last_sets = [];
        if (exSets.length) {
          const ld = exSets[exSets.length - 1].workout_date;
          last_sets = exSets.filter((s) => s.workout_date === ld).map((s) => ({ weight_kg: s.weight_kg, reps: s.reps, rpe: s.rpe }));
        }
        const rep = exSets.length ? analyzeStrength(db.profile, exSets) : { exercises: [] };
        const aiEx = rep.exercises[0] || null;
        return { exercise_id: exId, last_sets, ai_target: aiEx ? aiEx.next_target : null, all_time_1rm: aiEx ? aiEx.all_time_1rm : 0 };
      }
      if (path === "/api/exercises") {
        const q = (qs.get("q") || "").trim().toLowerCase();
        const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
        const bp = (qs.get("body_part") || "").toLowerCase();
        const eq = (qs.get("equipment") || "").toLowerCase();
        const limit = Math.min(100, parseInt(qs.get("limit") || "24", 10));
        const offset = parseInt(qs.get("offset") || "0", 10);
        const popular = new Set(["0025", "0043", "0032", "0652", "0294", "0334", "0027", "0047", "0085", "0001"]);
        const res = [];
        for (const { blob, ex } of SEARCH_INDEX) {
          if (bp && ex.body_part !== bp) continue;
          if (eq && ex.equipment !== eq) continue;
          if (tokens.length && !tokens.every((t) => blob.includes(t))) continue;
          let score = popular.has(ex.id) ? 45 : 0;
          if (q) {
            const nru = ex.name_ru.toLowerCase();
            if (nru.includes(q) || ex.name_en.toLowerCase().includes(q)) score += 100;
            tokens.forEach((t) => { if (nru.includes(t)) score += 30; });
          }
          res.push({ score, ex });
        }
        res.sort((a, b) => b.score - a.score || a.ex.name_ru.localeCompare(b.ex.name_ru));
        return { total: res.length, items: res.slice(offset, offset + limit).map((x) => x.ex) };
      }
      const exId = decodeURIComponent(path.slice("/api/exercises/".length));
      return EXERCISES_BY_ID[exId] || { error: "Not found" };
    }

    const db = loadDB();

    if (path === "/api/profile") {
      if (method === "POST") {
        db.profile = { ...db.profile, ...body };
        saveDB(db);
      }
      return db.profile;
    }

    if (path === "/api/bodyweight") {
      if (method === "POST") {
        const wt = parseFloat(body.weight_kg) || 75;
        const dt = body.date || new Date().toISOString().slice(0, 10);
        db.bodyweight_logs.push({ id: ++db.nextId, date: dt, weight_kg: wt });
        db.profile.bodyweight_kg = wt;
        saveDB(db);
        return { ok: true, weight_kg: wt, date: dt };
      }
      return db.bodyweight_logs;
    }

    if (path === "/api/dashboard") {
      const sets = getAllSets(db);
      const strength = analyzeStrength(db.profile, sets);
      const volByDate = {};
      let totalVol = 0, totalSets = 0, totalReps = 0;
      sets.forEach((s) => {
        if (s.is_warmup) return;
        totalSets++;
        totalReps += s.reps || 0;
        const v = (s.weight_kg || 0) * (s.reps || 0);
        totalVol += v;
        volByDate[s.workout_date] = (volByDate[s.workout_date] || 0) + v;
      });
      const volume_series = Object.keys(volByDate).sort().slice(-12).map((d) => ({ date: d, volume: Math.round(volByDate[d]) }));
      const recent = [...db.workouts].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
      return {
        profile: db.profile,
        stats: {
          workouts_count: db.workouts.length,
          total_volume_kg: Math.round(totalVol),
          total_sets: totalSets,
          total_reps: totalReps,
          overall_level: strength.overall_level,
          dots_score: strength.dots_score,
          sbd_total: strength.sbd_total,
        },
        volume_series,
        workout_dates: [...new Set(db.workouts.map((w) => w.date))],
        bodyweight_logs: db.bodyweight_logs.slice(-15),
        top_lifts: strength.exercises.slice(0, 6),
        insights: strength.insights,
        recent_workouts: recent.slice(0, 5),
      };
    }

    if (path === "/api/programs") {
      if (method === "POST") {
        const p = {
          id: ++db.nextId,
          name: body.name || "Новая программа",
          description: body.description || "",
          days_per_week: body.days_per_week || 3,
          days: (body.days || []).map((d, i) => ({ id: ++db.nextId, day_order: i + 1, name: d.name, focus: d.focus || "", exercises: [] })),
        };
        db.programs.unshift(p);
        saveDB(db);
        return { id: p.id, ok: true };
      }
      return db.programs;
    }

    if (path.startsWith("/api/programs/") && path.endsWith("/days") && method === "POST") {
      const pid = parseInt(path.split("/")[3], 10);
      const p = db.programs.find((x) => x.id === pid);
      if (p) {
        const d = { id: ++db.nextId, day_order: p.days.length + 1, name: body.name || "Новый день", focus: "", exercises: [] };
        p.days.push(d);
        saveDB(db);
        return { id: d.id, ok: true };
      }
    }

    if (path.startsWith("/api/programs/") && method === "DELETE") {
      const pid = parseInt(path.split("/")[3], 10);
      db.programs = db.programs.filter((x) => x.id !== pid);
      saveDB(db);
      return { ok: true };
    }

    if (path.startsWith("/api/days/") && path.endsWith("/exercises") && method === "POST") {
      const did = parseInt(path.split("/")[3], 10);
      for (const p of db.programs) {
        const d = p.days.find((x) => x.id === did);
        if (d) {
          const ex = { id: ++db.nextId, ...body };
          d.exercises.push(ex);
          saveDB(db);
          return { id: ex.id, ok: true };
        }
      }
    }

    if (path.startsWith("/api/days/") && method === "DELETE") {
      const did = parseInt(path.split("/")[3], 10);
      db.programs.forEach((p) => (p.days = p.days.filter((d) => d.id !== did)));
      saveDB(db);
      return { ok: true };
    }

    if (path.startsWith("/api/program-exercises/") && method === "DELETE") {
      const peid = parseInt(path.split("/")[3], 10);
      db.programs.forEach((p) => p.days.forEach((d) => (d.exercises = d.exercises.filter((e) => e.id !== peid))));
      saveDB(db);
      return { ok: true };
    }

    if (path === "/api/workouts") {
      if (method === "POST") {
        const sets = (body.sets || []).map((s) => ({
          id: ++db.nextId,
          ...s,
          est_1rm: s.weight_kg > 0 && s.reps > 0 ? calc1RMEnsemble(s.weight_kg, s.reps, s.rpe || 8.5).est_1rm : 0,
        }));
        const w = {
          id: ++db.nextId,
          date: body.date || new Date().toISOString().slice(0, 10),
          title: body.title || "Тренировка",
          duration_min: body.duration_min || 60,
          notes: body.notes || "",
          mood_rpe: body.mood_rpe || 8.0,
          sets,
        };
        db.workouts.unshift(w);
        saveDB(db);
        return { id: w.id, ok: true };
      }
      return [...db.workouts]
        .sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id)
        .map((w) => ({
          ...w,
          total_volume: Math.round((w.sets || []).reduce((s, x) => s + (x.is_warmup ? 0 : x.weight_kg * x.reps), 0)),
        }));
    }

    if (path.startsWith("/api/workouts/") && method === "DELETE") {
      const wid = parseInt(path.split("/")[3], 10);
      db.workouts = db.workouts.filter((w) => w.id !== wid);
      saveDB(db);
      return { ok: true };
    }

    if (path === "/api/ai/calc1rm") {
      return calc1RMEnsemble(body.weight_kg, body.reps, body.rpe || 10);
    }

    if (path === "/api/ai/strength") {
      return analyzeStrength(db.profile, getAllSets(db));
    }

    if (path === "/api/ai/generate-program") {
      const strength = analyzeStrength(db.profile, getAllSets(db));
      const plan = generateAIProgramClient(body.goal, body.days_per_week, body.equipment, db.profile, strength, body.injuries || []);
      const p = {
        id: ++db.nextId,
        name: plan.name,
        description: plan.description,
        days_per_week: plan.days_per_week,
        days: plan.days.map((d, i) => ({
          id: ++db.nextId,
          day_order: i + 1,
          name: d.name,
          focus: d.focus,
          exercises: d.exercises.map((e) => ({ id: ++db.nextId, ...e })),
        })),
      };
      db.programs.unshift(p);
      saveDB(db);
      return { id: p.id, name: p.name, ok: true };
    }

    if (path === "/api/ai/chat") {
      const strength = analyzeStrength(db.profile, getAllSets(db));
      return aiCoachChat(body.question, strength, db.profile.gemini_api_key || "", db.profile);
    }

    return { error: "Not found" };
  };
})();
