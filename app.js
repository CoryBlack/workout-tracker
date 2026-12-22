// ---------- Storage keys ----------
const LS_DATA = 'workout-data-v1';
const LS_SHA = 'workout-data-sha';
const LS_SETTINGS = 'workout-settings-v1';
const LS_PENDING = 'workout-pending-sync';
const LS_REST_TIMER = 'workout-rest-timer-start'; // start timestamp of the running rest timer, so it survives the page being reloaded/killed in the background
const LS_DRAFT = 'workout-draft-v1'; // in-progress workout, saved after every edit so it survives a tab switch or the app getting reloaded/killed mid-workout

const DEFAULT_CATEGORIES = ['Push', 'Pull', 'Legs', 'Skill', 'Other'];

// ---------- State ----------
let state = loadLocalData();
let settings = loadSettings();
let currentWorkout = null; // { name, date, exercises: [...] } while building
let currentSets = [];      // sets being built for the exercise currently being added
let selectedCategory = null;
let draftPendingExerciseName = ''; // exercise name typed-but-not-added-yet, restored from a loaded draft

// ---------- Init ----------
document.addEventListener('DOMContentLoaded', init);

async function init() {
  wireEvents();
  initRestTimer();
  renderHistory();
  loadDraft();
  updateWorkoutTabLabel();
  if (currentWorkout) {
    // A workout was in progress when the app last closed/reloaded — reopen right
    // where things were left instead of losing it.
    resumeWorkoutView();
    showView('view-new');
  } else {
    setActiveTab('view-history');
  }
  await refreshFromGitHub(true);
}

// ---------- In-progress workout draft (persisted so it survives tab switches / reloads) ----------
function saveDraft() {
  if (!currentWorkout) { localStorage.removeItem(LS_DRAFT); return; }
  const draft = {
    id: currentWorkout.id,
    name: document.getElementById('newWorkoutName').value,
    date: document.getElementById('newWorkoutDate').value || currentWorkout.date,
    exercises: currentWorkout.exercises,
    pendingSets: currentSets,
    pendingCategory: selectedCategory,
    pendingExerciseName: document.getElementById('exercisePicker').value
  };
  localStorage.setItem(LS_DRAFT, JSON.stringify(draft));
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(LS_DRAFT);
    if (!raw) return;
    const draft = JSON.parse(raw);
    if (!draft || !draft.id) return;
    currentWorkout = { id: draft.id, name: draft.name || '', date: draft.date || todayISO(), exercises: draft.exercises || [] };
    currentSets = draft.pendingSets || [];
    selectedCategory = draft.pendingCategory || null;
    draftPendingExerciseName = draft.pendingExerciseName || '';
  } catch (e) { console.warn('draft parse failed', e); }
}

function clearDraft() {
  localStorage.removeItem(LS_DRAFT);
}

function updateWorkoutTabLabel() {
  const btn = document.getElementById('workoutTabBtn');
  if (!btn) return;
  btn.textContent = currentWorkout ? 'Workout' : '+ Workout';
  btn.classList.toggle('has-draft', !!currentWorkout);
}

function loadLocalData() {
  try {
    const raw = localStorage.getItem(LS_DATA);
    if (raw) return JSON.parse(raw);
  } catch (e) { console.warn('local data parse failed', e); }
  return { categories: [...DEFAULT_CATEGORIES], exercises: [], workouts: [] };
}

function saveLocalData() {
  localStorage.setItem(LS_DATA, JSON.stringify(state));
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_SETTINGS);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return { ghUser: '', ghRepo: '', ghBranch: 'main', ghToken: '' };
}

function saveSettings() {
  localStorage.setItem(LS_SETTINGS, JSON.stringify(settings));
}

function ghConfigured() {
  return !!(settings.ghUser && settings.ghRepo && settings.ghToken);
}

// ---------- GitHub sync ----------
function ghApiUrl() {
  const path = 'data.json';
  return `https://api.github.com/repos/${settings.ghUser}/${settings.ghRepo}/contents/${path}`;
}

function b64EncodeUnicode(str) {
  return btoa(unescape(encodeURIComponent(str)));
}
function b64DecodeUnicode(str) {
  return decodeURIComponent(escape(atob(str)));
}

async function ghFetchRemote() {
  const branch = settings.ghBranch || 'main';
  const res = await fetch(`${ghApiUrl()}?ref=${encodeURIComponent(branch)}&_=${Date.now()}`, {
    headers: {
      'Authorization': `Bearer ${settings.ghToken}`,
      'Accept': 'application/vnd.github+json'
    }
  });
  if (res.status === 404) return null; // file doesn't exist yet
  if (!res.ok) throw new Error(`GitHub GET failed: ${res.status}`);
  const json = await res.json();
  const content = JSON.parse(b64DecodeUnicode(json.content.replace(/\n/g, '')));
  localStorage.setItem(LS_SHA, json.sha);
  return content;
}

async function ghPushLocal() {
  if (!ghConfigured()) return;
  setSyncStatus('pending', 'Saving…');
  try {
    const sha = localStorage.getItem(LS_SHA) || undefined;
    const body = {
      message: `Update workout data — ${new Date().toISOString()}`,
      content: b64EncodeUnicode(JSON.stringify(state, null, 2)),
      branch: settings.ghBranch || 'main'
    };
    if (sha) body.sha = sha;
    const res = await fetch(ghApiUrl(), {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${settings.ghToken}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    if (res.status === 409 || res.status === 422) {
      // sha mismatch — remote changed since we last read it
      const remote = await ghFetchRemote();
      setSyncStatus('error', 'Sync conflict — reloaded latest from GitHub. Please redo your last change.');
      if (remote) {
        state = remote;
        saveLocalData();
        renderHistory();
      }
      localStorage.removeItem(LS_PENDING);
      return;
    }
    if (!res.ok) throw new Error(`GitHub PUT failed: ${res.status}`);
    const json = await res.json();
    localStorage.setItem(LS_SHA, json.content.sha);
    localStorage.removeItem(LS_PENDING);
    setSyncStatus('ok', 'Synced');
  } catch (e) {
    console.warn('push failed', e);
    localStorage.setItem(LS_PENDING, '1');
    setSyncStatus('error', 'Offline — will retry');
  }
}

async function refreshFromGitHub(initial) {
  if (!ghConfigured()) {
    setSyncStatus('pending', 'Not configured');
    return;
  }
  // If we have local edits pending, push those first instead of overwriting them.
  if (localStorage.getItem(LS_PENDING)) {
    await ghPushLocal();
    return;
  }
  setSyncStatus('pending', 'Syncing…');
  try {
    const remote = await ghFetchRemote();
    if (remote) {
      state = remote;
      saveLocalData();
      renderHistory();
      setSyncStatus('ok', 'Synced');
    } else if (initial) {
      // No file yet on GitHub — push whatever we have locally to create it.
      await ghPushLocal();
    }
  } catch (e) {
    console.warn('refresh failed', e);
    setSyncStatus('error', 'Offline (using cached data)');
  }
}

function setSyncStatus(cls, text) {
  const el = document.getElementById('syncStatus');
  el.className = cls;
  document.getElementById('syncStatusText').textContent = text;
}

async function persist() {
  saveLocalData();
  await ghPushLocal();
}

// ---------- Utilities ----------
function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

function formatSetText(s) {
  const repsText = `${s.reps} rep${s.reps === 1 ? '' : 's'}`;
  const w = (s.weight ?? '').toString().trim();
  if (!w) return repsText;
  const isNumeric = /^-?\d+(\.\d+)?$/.test(w);
  return `${repsText} @ ${w}${isNumeric ? ' lb' : ''}`;
}

function formatDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

// Short form used as the default workout name when none is given, e.g. "Aug 26, 2026".
function formatDateShort(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function sortedWorkouts() {
  return [...state.workouts].sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id));
}

function findLastInstance(exerciseName, beforeWorkoutId) {
  const matches = state.workouts
    .filter(w => w.id !== beforeWorkoutId && w.exercises.some(e => e.name === exerciseName))
    .sort((a, b) => b.date.localeCompare(a.date));
  if (!matches.length) return null;
  const w = matches[0];
  const ex = w.exercises.find(e => e.name === exerciseName);
  return { date: w.date, sets: ex.sets };
}

// ---------- Rendering: History ----------
function renderHistory() {
  const list = document.getElementById('historyList');
  const workouts = sortedWorkouts();
  if (!workouts.length) {
    list.innerHTML = `<div class="empty-state">No workouts logged yet.<br>Tap "+ Workout" to start tracking.</div>`;
    return;
  }
  list.innerHTML = workouts.map(w => {
    const summary = w.exercises.map(e => e.name).join(', ') || 'No exercises';
    return `<div class="workout-card" data-id="${w.id}">
      <div class="wc-top">
        <div class="wc-name">${escapeHtml(w.name)}</div>
        <div class="wc-date">${formatDate(w.date)}</div>
      </div>
      <div class="wc-summary">${escapeHtml(summary)}</div>
    </div>`;
  }).join('');

  list.querySelectorAll('.workout-card').forEach(card => {
    card.addEventListener('click', () => openDetail(card.dataset.id));
  });

  // keep the name datalist fresh
  const names = [...new Set(state.workouts.map(w => w.name))];
  document.getElementById('workoutNameList').innerHTML =
    names.map(n => `<option value="${escapeHtml(n)}">`).join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Matches anywhere in the name (not just the start), ranked by how recently you last
// did each exercise — most recently performed first. Exercises never logged sort last,
// alphabetically among themselves.
function matchExercises(pool, query) {
  const q = query.trim().toLowerCase();
  if (!q) return pool.slice();

  const filtered = pool.filter(e => e.name.toLowerCase().includes(q));

  const lastDates = new Map();
  filtered.forEach(e => {
    if (!lastDates.has(e.name)) {
      const last = findLastInstance(e.name);
      lastDates.set(e.name, last ? last.date : null);
    }
  });

  return filtered.sort((a, b) => {
    const da = lastDates.get(a.name);
    const db = lastDates.get(b.name);
    if (da && db) return db.localeCompare(da);
    if (da) return -1;
    if (db) return 1;
    return a.name.localeCompare(b.name);
  });
}

// ---------- Exercise library / per-exercise history ----------
function renderExerciseLibrary() {
  const box = document.getElementById('exerciseLibraryList');
  if (!state.exercises.length) {
    box.innerHTML = `<div class="empty-state">No exercises logged yet.<br>They'll show up here once you add them to a workout.</div>`;
    return;
  }

  const query = document.getElementById('exerciseSearch').value.trim();
  const pool = matchExercises(state.exercises, query);

  if (!pool.length) {
    box.innerHTML = `<div class="empty-state">No exercises matching "${escapeHtml(query)}".</div>`;
    return;
  }

  const byCat = {};
  pool.forEach(e => {
    (byCat[e.category] = byCat[e.category] || []).push(e);
  });

  // categories in their configured order, then any stray categories (e.g. deleted since)
  const catOrder = [...state.categories, ...Object.keys(byCat).filter(c => !state.categories.includes(c))];

  let html = '';
  catOrder.forEach(cat => {
    // With an active search, keep matchExercises' recency ordering; browsing
    // unfiltered still lists alphabetically.
    const list = (byCat[cat] || []).slice();
    if (!query) list.sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) return;
    html += `<h3 class="ex-lib-cat">${escapeHtml(cat)}</h3>`;
    html += list.map(e => {
      const last = findLastInstance(e.name);
      const lastText = last ? `Last: ${formatDate(last.date)}` : 'No history yet';
      return `<div class="current-ex-card exercise-lib-card" data-name="${escapeHtml(e.name)}">
        <div class="cx-info"><b>${escapeHtml(e.name)}</b><span>${lastText}</span></div>
        <span class="chev">›</span>
      </div>`;
    }).join('');
  });

  box.innerHTML = html;
  box.querySelectorAll('.exercise-lib-card').forEach(card => {
    card.addEventListener('click', () => openExerciseHistory(card.dataset.name));
  });
}

function openExerciseHistory(name) {
  document.getElementById('exerciseDetailTitle').textContent = name;

  const entries = state.workouts
    .filter(w => w.exercises.some(e => e.name === name))
    .sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id))
    .map(w => ({ workout: w, ex: w.exercises.find(e => e.name === name) }));

  const box = document.getElementById('exerciseHistoryContent');
  if (!entries.length) {
    box.innerHTML = `<div class="empty-state">No history yet for this exercise.</div>`;
  } else {
    box.innerHTML = entries.map(({ workout, ex }) => `
      <div class="workout-detail" style="margin-bottom:10px;">
        <div class="wc-top" style="margin-bottom:8px;">
          <div class="wc-name" style="font-size:15px;">${escapeHtml(workout.name)}</div>
          <div class="wc-date">${formatDate(workout.date)}</div>
        </div>
        ${ex.sets.map((s, i) => `<div class="set-line"><span class="setno">Set ${i + 1}</span><span>${formatSetText(s)}</span></div>`).join('')}
      </div>
    `).join('');
  }

  showView('view-exercise-detail');
}

// ---------- Detail view ----------
let openWorkoutId = null;

function openDetail(id) {
  openWorkoutId = id;
  const w = state.workouts.find(x => x.id === id);
  if (!w) return;
  const el = document.getElementById('detailContent');
  el.innerHTML = `
    <h2>${escapeHtml(w.name)}</h2>
    <p class="hint" style="margin-bottom:16px;">${formatDate(w.date)}</p>
    <div class="workout-detail">
      ${w.exercises.map(ex => `
        <div class="ex-row">
          <div class="ex-name">${escapeHtml(ex.name)}<span class="ex-cat">${escapeHtml(ex.category)}</span></div>
          ${ex.sets.map((s, i) => `<div class="set-line"><span class="setno">Set ${i + 1}</span><span>${formatSetText(s)}</span></div>`).join('')}
        </div>
      `).join('')}
    </div>
  `;
  showView('view-detail');
}

// ---------- New workout flow ----------
function startNewWorkout() {
  currentWorkout = { id: uuid(), name: '', date: todayISO(), exercises: [] };
  currentSets = [];
  selectedCategory = null;
  draftPendingExerciseName = '';
  resumeWorkoutView();
  showView('view-new');
  saveDraft();
}

// Populates the New Workout view's DOM from currentWorkout/currentSets/selectedCategory —
// used both when starting a fresh workout and when switching back to (or reloading into)
// one already in progress, so nothing about it gets reset in the process.
function resumeWorkoutView() {
  document.getElementById('newWorkoutName').value = currentWorkout.name || '';
  document.getElementById('newWorkoutDate').value = currentWorkout.date || todayISO();
  document.getElementById('exercisePicker').value = draftPendingExerciseName || '';
  renderCategoryChips();
  hideExerciseSuggestions();
  renderCurrentExList();
  renderSetsBuilder();
  if (draftPendingExerciseName.trim()) onExercisePicked();
  else document.getElementById('lastTimeBox').innerHTML = '';
  updateWorkoutTabLabel();
}

function discardWorkout() {
  if (!currentWorkout) return;
  if (!confirm('Discard this in-progress workout? This cannot be undone.')) return;
  currentWorkout = null;
  currentSets = [];
  selectedCategory = null;
  draftPendingExerciseName = '';
  clearDraft();
  updateWorkoutTabLabel();
  renderHistory();
  showView('view-history');
}

function renderCategoryChips() {
  const row = document.getElementById('categoryChips');
  row.innerHTML = state.categories.map(c =>
    `<button type="button" class="chip${c === selectedCategory ? ' active' : ''}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`
  ).join('');
  row.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      selectedCategory = chip.dataset.cat === selectedCategory ? null : chip.dataset.cat;
      renderCategoryChips();
      updateExerciseSuggestions();
      if (currentWorkout) saveDraft();
    });
  });
}

// ---------- Predictive exercise suggestions ----------
function updateExerciseSuggestions() {
  const input = document.getElementById('exercisePicker');
  const box = document.getElementById('exerciseSuggestions');
  const typed = input.value.trim();
  if (!typed) { hideExerciseSuggestions(); return; }

  const pool = selectedCategory
    ? state.exercises.filter(e => e.category === selectedCategory)
    : state.exercises;
  const matches = matchExercises(pool, typed).slice(0, 8);

  if (!matches.length) { hideExerciseSuggestions(); return; }

  box.innerHTML = matches.map(e =>
    `<div class="suggest-item" data-name="${escapeHtml(e.name)}">${escapeHtml(e.name)}<span class="si-cat">${escapeHtml(e.category)}</span></div>`
  ).join('');
  box.hidden = false;
  box.querySelectorAll('.suggest-item').forEach(item => {
    // Prevent the input from blurring when the item is tapped, so the click below
    // still lands with the input's value intact and last-time lookup uses the
    // correct (fully-typed) name rather than whatever was typed so far.
    item.addEventListener('mousedown', e => e.preventDefault());
    item.addEventListener('click', () => selectSuggestedExercise(item.dataset.name));
  });
}

function selectSuggestedExercise(name) {
  const ex = state.exercises.find(e => e.name === name);
  document.getElementById('exercisePicker').value = name;
  if (ex) { selectedCategory = ex.category; renderCategoryChips(); }
  hideExerciseSuggestions();
  onExercisePicked();
  if (currentWorkout) saveDraft();
  document.getElementById('exercisePicker').blur();
}

function hideExerciseSuggestions() {
  const box = document.getElementById('exerciseSuggestions');
  box.hidden = true;
  box.innerHTML = '';
}

function renderCurrentExList() {
  const box = document.getElementById('currentExList');
  if (!currentWorkout.exercises.length) {
    box.innerHTML = `<p class="hint">None yet — add your first exercise below.</p>`;
    return;
  }
  box.innerHTML = currentWorkout.exercises.map((ex, idx) => `
    <div class="current-ex-card">
      <div class="cx-info"><b>${escapeHtml(ex.name)}</b><span>${ex.sets.length} set${ex.sets.length === 1 ? '' : 's'} · ${escapeHtml(ex.category)}</span></div>
      <button type="button" class="btn small danger" data-idx="${idx}">Remove</button>
    </div>
  `).join('');
  box.querySelectorAll('button[data-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      currentWorkout.exercises.splice(Number(btn.dataset.idx), 1);
      renderCurrentExList();
      saveDraft();
    });
  });
}

function renderSetsBuilder() {
  const box = document.getElementById('setsBuilder');
  box.innerHTML = currentSets.map((s, i) => `
    <div class="set-input-row" data-i="${i}">
      <span class="setno">#${i + 1}</span>
      <input type="number" inputmode="numeric" placeholder="reps" class="reps-in" value="${s.reps ?? ''}">
      <input type="text" placeholder="lb (optional)" class="weight-in" value="${escapeHtml((s.weight ?? '').toString())}">
      <button type="button" class="btn small danger rm-set">✕</button>
    </div>
  `).join('');
  box.querySelectorAll('.set-input-row').forEach(row => {
    const i = Number(row.dataset.i);
    row.querySelector('.reps-in').addEventListener('input', e => { currentSets[i].reps = e.target.value === '' ? '' : Number(e.target.value); saveDraft(); });
    row.querySelector('.weight-in').addEventListener('input', e => { currentSets[i].weight = e.target.value; saveDraft(); });
    row.querySelector('.rm-set').addEventListener('click', () => {
      currentSets.splice(i, 1);
      renderSetsBuilder();
      saveDraft();
    });
  });
}

function onExercisePicked() {
  const name = document.getElementById('exercisePicker').value.trim();
  const box = document.getElementById('lastTimeBox');
  if (!name) { box.innerHTML = ''; return; }

  const existing = state.exercises.find(e => e.name.toLowerCase() === name.toLowerCase());
  if (existing && !selectedCategory) selectedCategory = existing.category;

  const last = findLastInstance(existing ? existing.name : name, currentWorkout.id);
  const clearBtn = `<button type="button" class="btn small" id="clearExercisePickBtn">Clear</button>`;
  if (last) {
    box.innerHTML = `<div class="last-time-row"><div class="last-time"><strong>Last time (${formatDate(last.date)}):</strong> ` +
      last.sets.map(s => formatSetText(s)).join(', ') + `</div>${clearBtn}</div>`;
    if (!currentSets.length) {
      currentSets = last.sets.map(s => ({ reps: s.reps, weight: s.weight }));
      renderSetsBuilder();
    }
  } else {
    box.innerHTML = `<div class="last-time-row"><div class="last-time">No previous record for this exercise yet.</div>${clearBtn}</div>`;
  }
  document.getElementById('clearExercisePickBtn').addEventListener('click', clearExercisePicker);
  saveDraft();
}

function clearExercisePicker() {
  document.getElementById('exercisePicker').value = '';
  document.getElementById('lastTimeBox').innerHTML = '';
  currentSets = [];
  renderSetsBuilder();
  hideExerciseSuggestions();
  document.getElementById('exercisePicker').focus();
  saveDraft();
}

function addExerciseToWorkout() {
  const nameInput = document.getElementById('exercisePicker');
  const name = nameInput.value.trim();
  if (!name) { alert('Enter or pick an exercise name.'); return; }
  if (!selectedCategory) { alert('Pick a category for this exercise.'); return; }
  const cleanSets = currentSets
    .filter(s => s.reps !== '' && s.reps != null)
    .map(s => ({ reps: Number(s.reps), weight: (s.weight ?? '').toString().trim() }));
  if (!cleanSets.length) { alert('Add at least one set with a rep count.'); return; }

  // register exercise in library if new
  if (!state.exercises.some(e => e.name.toLowerCase() === name.toLowerCase())) {
    state.exercises.push({ name, category: selectedCategory });
  }

  currentWorkout.exercises.push({ name, category: selectedCategory, sets: cleanSets });
  renderCurrentExList();

  // reset picker for next exercise
  nameInput.value = '';
  currentSets = [];
  selectedCategory = null;
  renderCategoryChips();
  hideExerciseSuggestions();
  renderSetsBuilder();
  document.getElementById('lastTimeBox').innerHTML = '';
  saveDraft();
}

async function finishWorkout() {
  const name = document.getElementById('newWorkoutName').value.trim();
  const date = document.getElementById('newWorkoutDate').value || todayISO();
  if (!currentWorkout.exercises.length) { alert('Add at least one exercise before saving.'); return; }

  currentWorkout.name = name || formatDateShort(date);
  currentWorkout.date = date;
  state.workouts.push(currentWorkout);
  saveLocalData();

  currentWorkout = null;
  currentSets = [];
  selectedCategory = null;
  draftPendingExerciseName = '';
  clearDraft();
  updateWorkoutTabLabel();

  renderHistory();
  showView('view-history');
  await persist();
}

// ---------- Settings view ----------
function openSettings() {
  document.getElementById('ghUser').value = settings.ghUser || '';
  document.getElementById('ghRepo').value = settings.ghRepo || '';
  document.getElementById('ghBranch').value = settings.ghBranch || 'main';
  document.getElementById('ghToken').value = settings.ghToken || '';
  document.getElementById('settingsStatus').textContent = '';
  renderCategoryManager();
  showView('view-settings');
}

function renderCategoryManager() {
  const box = document.getElementById('categoryManager');
  box.innerHTML = state.categories.map((c, i) => `
    <div class="current-ex-card">
      <div class="cx-info"><b>${escapeHtml(c)}</b></div>
      <button type="button" class="btn small danger" data-i="${i}">Remove</button>
    </div>
  `).join('');
  box.querySelectorAll('button[data-i]').forEach(btn => {
    btn.addEventListener('click', async () => {
      state.categories.splice(Number(btn.dataset.i), 1);
      renderCategoryManager();
      await persist();
    });
  });
}

async function addCategory() {
  const input = document.getElementById('newCategoryInput');
  const val = input.value.trim();
  if (!val) return;
  if (state.categories.some(c => c.toLowerCase() === val.toLowerCase())) { input.value = ''; return; }
  state.categories.push(val);
  input.value = '';
  renderCategoryManager();
  await persist();
}

async function saveSettingsFromForm() {
  settings.ghUser = document.getElementById('ghUser').value.trim();
  settings.ghRepo = document.getElementById('ghRepo').value.trim();
  settings.ghBranch = document.getElementById('ghBranch').value.trim() || 'main';
  settings.ghToken = document.getElementById('ghToken').value.trim();
  saveSettings();
  document.getElementById('settingsStatus').textContent = 'Saved. Syncing…';
  localStorage.removeItem(LS_SHA);
  await refreshFromGitHub(true);
  document.getElementById('settingsStatus').textContent = 'Saved.';
}

function exportData() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `workout-data-${todayISO()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ---------- View switching ----------
// All three are reachable via the tab row at any time — including view-new, so
// switching to History or Exercises to check past work never tears down whatever
// workout is currently being built. It's just sitting there, tab away and back.
const TOP_LEVEL_VIEWS = ['view-history', 'view-exercises', 'view-new'];
const VIEW_TO_TAB = { 'view-history': 'history', 'view-exercises': 'exercises', 'view-new': 'workout' };

function showView(id) {
  ['view-history', 'view-exercises', 'view-exercise-detail', 'view-detail', 'view-new', 'view-settings'].forEach(v => {
    document.getElementById(v).hidden = (v !== id);
  });
  const titles = {
    'view-history': 'Workout Log',
    'view-exercises': 'Exercises',
    'view-exercise-detail': 'Exercise History',
    'view-detail': 'Workout',
    'view-new': 'New Workout',
    'view-settings': 'Settings'
  };
  document.getElementById('pageTitle').textContent = titles[id];
  document.getElementById('mainTabs').hidden = !TOP_LEVEL_VIEWS.includes(id);
  if (TOP_LEVEL_VIEWS.includes(id)) setActiveTab(id);
  window.scrollTo(0, 0);
}

function setActiveTab(id) {
  const tab = VIEW_TO_TAB[id];
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
}

// Picking a suggestion from a <datalist> fills the value in one jump (unlike typing,
// which changes it one character at a time) but iOS still leaves the field focused and
// the keyboard up. Detect that jump and blur the field so the keyboard closes on its own.
function attachDatalistAutoBlur(inputId, datalistId) {
  const input = document.getElementById(inputId);
  const datalist = document.getElementById(datalistId);
  let lastLen = input.value.length;
  input.addEventListener('focus', () => { lastLen = input.value.length; });
  input.addEventListener('input', () => {
    const val = input.value;
    const jumped = val.length - lastLen > 1;
    lastLen = val.length;
    if (!jumped) return;
    const opts = Array.from(datalist.options).map(o => o.value);
    if (opts.includes(val)) {
      requestAnimationFrame(() => input.blur());
    }
  });
}

// ---------- Wire events ----------
function wireEvents() {
  document.getElementById('backFromDetail').addEventListener('click', () => showView('view-history'));
  document.getElementById('backFromSettings').addEventListener('click', () => { showView('view-history'); });
  document.getElementById('backFromExerciseDetail').addEventListener('click', () => showView('view-exercises'));
  document.getElementById('exerciseSearch').addEventListener('input', renderExerciseLibrary);
  document.getElementById('discardWorkoutBtn').addEventListener('click', discardWorkout);

  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.tab === 'history') { renderHistory(); showView('view-history'); }
      else if (btn.dataset.tab === 'exercises') { renderExerciseLibrary(); showView('view-exercises'); }
      else {
        // Workout tab: resume the in-progress draft if there is one, otherwise start fresh.
        // Either way nothing about a workout already being built gets reset here.
        if (!currentWorkout) startNewWorkout();
        else resumeWorkoutView();
        showView('view-new');
      }
    });
  });

  document.getElementById('settingsBtn').addEventListener('click', openSettings);

  document.getElementById('exercisePicker').addEventListener('change', onExercisePicked);
  document.getElementById('exercisePicker').addEventListener('blur', onExercisePicked);
  document.getElementById('exercisePicker').addEventListener('input', () => { updateExerciseSuggestions(); if (currentWorkout) saveDraft(); });
  document.getElementById('exercisePicker').addEventListener('focus', updateExerciseSuggestions);
  document.addEventListener('click', e => {
    const wrap = document.getElementById('exercisePickerWrap');
    if (wrap && !wrap.contains(e.target)) hideExerciseSuggestions();
  });
  attachDatalistAutoBlur('newWorkoutName', 'workoutNameList');
  document.getElementById('newWorkoutName').addEventListener('input', () => { if (currentWorkout) saveDraft(); });
  document.getElementById('newWorkoutDate').addEventListener('input', () => { if (currentWorkout) saveDraft(); });
  document.getElementById('addSetBtn').addEventListener('click', () => { currentSets.push({ reps: '', weight: '' }); renderSetsBuilder(); saveDraft(); });
  document.getElementById('addExerciseBtn').addEventListener('click', addExerciseToWorkout);
  document.getElementById('finishWorkoutBtn').addEventListener('click', finishWorkout);

  document.getElementById('deleteWorkoutBtn').addEventListener('click', async () => {
    if (!confirm('Delete this workout? This cannot be undone.')) return;
    state.workouts = state.workouts.filter(w => w.id !== openWorkoutId);
    saveLocalData();
    renderHistory();
    showView('view-history');
    await persist();
  });

  document.getElementById('saveSettingsBtn').addEventListener('click', saveSettingsFromForm);
  document.getElementById('syncNowBtn').addEventListener('click', () => refreshFromGitHub(false));
  document.getElementById('addCategoryBtn').addEventListener('click', addCategory);
  document.getElementById('exportBtn').addEventListener('click', exportData);

  window.addEventListener('online', () => { if (localStorage.getItem(LS_PENDING)) ghPushLocal(); });
}

// ---------- Rest timer ----------
// Elapsed time is always computed from a start timestamp (Date.now() - start), never by
// counting ticks, so it stays accurate when the browser throttles or suspends timers
// (background tab, app switch, locked phone). The interval only repaints the display.
let restTimerStart = null;
let restTimerInterval = null;

function initRestTimer() {
  const saved = Number(localStorage.getItem(LS_REST_TIMER));
  if (saved > 0 && saved <= Date.now()) restTimerStart = saved;
  document.getElementById('restTimerBtn').addEventListener('click', () => {
    if (restTimerStart === null) startRestTimer();
    else resetRestTimer();
  });
  // Repaint immediately on return, rather than waiting for the next tick.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderRestTimer(); });
  window.addEventListener('pageshow', renderRestTimer);
  if (restTimerStart !== null) startRestTimerTicking();
  renderRestTimer();
}

function startRestTimer() {
  restTimerStart = Date.now();
  try { localStorage.setItem(LS_REST_TIMER, String(restTimerStart)); } catch (e) {}
  startRestTimerTicking();
  renderRestTimer();
}

function resetRestTimer() {
  restTimerStart = null;
  try { localStorage.removeItem(LS_REST_TIMER); } catch (e) {}
  clearInterval(restTimerInterval);
  restTimerInterval = null;
  renderRestTimer();
}

function startRestTimerTicking() {
  clearInterval(restTimerInterval);
  restTimerInterval = setInterval(renderRestTimer, 250);
}

function renderRestTimer() {
  const elapsed = restTimerStart === null ? 0 : Math.max(0, Math.floor((Date.now() - restTimerStart) / 1000));
  const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
  const ss = String(elapsed % 60).padStart(2, '0');
  const display = document.getElementById('restTimerDisplay');
  const text = `${mm}:${ss}`;
  if (display.textContent !== text) display.textContent = text;
  const running = restTimerStart !== null;
  const btn = document.getElementById('restTimerBtn');
  btn.textContent = running ? 'Reset' : 'Start';
  btn.classList.toggle('primary', !running);
  document.getElementById('restTimer').classList.toggle('running', running);
  document.getElementById('restTimerLabel').textContent = running ? 'Resting' : 'Ready';
}

// ---------- Service worker ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
