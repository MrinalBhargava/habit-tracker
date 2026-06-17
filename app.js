// ── Service worker ────────────────────────────────────────────
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(err => {
    console.warn('SW registration failed:', err);
  });
}

// ── Helpers ──────────────────────────────────────────────────
function formatDate(date) {
  return date.toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long'
  });
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2200);
}

// ── State ─────────────────────────────────────────────────────
const state = {
  view:              'today',
  today:             new Date(),
  habits:            [],
  todayLogs:         {},   // habitId → log object
  streaks:           {},   // habitId → number
  historyDate:       null, // initialised to yesterday on first open
  summaryWeekOffset: 0     // 0 = current week, 1 = last week, etc.
};

// ── Bootstrap ─────────────────────────────────────────────────
document.getElementById('header-date').textContent = formatDate(state.today);
document.body.insertAdjacentHTML('beforeend', '<div id="toast"></div>');

DB.init();

// ── Navigation ────────────────────────────────────────────────
document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.view = btn.dataset.view;
    renderView();
  });
});

document.getElementById('btn-manage').addEventListener('click', openManageSheet);

// ── View router ───────────────────────────────────────────────
function renderView() {
  switch (state.view) {
    case 'today':   renderTodayView(); break;
    case 'history': renderHistoryView(); break;
    case 'summary': renderSummaryView(); break;
  }
}

function renderPlaceholder(id, msg) {
  document.getElementById('view-container').innerHTML =
    `<div class="empty-state"><strong></strong>${msg}</div>`;
}

// ── Today view ────────────────────────────────────────────────
async function renderTodayView() {
  const c = document.getElementById('view-container');
  c.innerHTML = '<div class="spinner"></div>';

  const dateStr = DB.dateKey(state.today);
  const [habits, logsToday] = await Promise.all([
    DB.getHabits(),
    DB.getLogsForDate(dateStr)
  ]);

  state.habits = habits;
  state.todayLogs = {};
  logsToday.forEach(l => { state.todayLogs[l.habitId] = l; });
  state.streaks = await DB.getAllStreaks(habits);

  if (!habits.length) {
    c.innerHTML = `
      <div class="empty-state">
        <strong></strong>
        No habits yet.<br>
        <button class="btn btn-primary" id="btn-add-first"
          style="margin-top:20px;max-width:200px;flex:none">
          Add your first habit
        </button>
      </div>`;
    document.getElementById('btn-add-first').addEventListener('click', openManageSheet);
    return;
  }

  c.innerHTML = habits.map(h => habitCardHTML(h)).join('');
  attachTodayListeners(c);
}

// Build HTML for one habit card
function habitCardHTML(h) {
  const log    = state.todayLogs[h.id];
  const done   = !!(log && log.completed);
  const note   = log && log.note;
  const streak = state.streaks[h.id] || 0;

  return `
    <div class="habit-card${done ? ' is-done' : ''}" id="hcard-${h.id}">
      <button class="habit-check" data-id="${h.id}"
        aria-label="${done ? 'Unmark' : 'Mark'} ${esc(h.name)} as complete">
        ${done ? iconCheck() : iconCircle()}
      </button>
      <div class="habit-body">
        <span class="habit-name">${esc(h.name)}</span>
        ${note ? `<span class="habit-note">"${esc(note)}"</span>` : ''}
        ${!done
          ? `<button class="btn-add-note" data-id="${h.id}">${note ? 'Edit note' : '+ note'}</button>`
          : ''}
      </div>
      <div class="habit-streak${streak === 0 ? ' streak-zero' : ''}">
        <span class="streak-num">${streak > 0 ? streak : '—'}</span>
        ${streak > 0
          ? `<span class="streak-label">${streak === 1 ? 'day' : 'days'}</span>`
          : ''}
      </div>
    </div>`;
}

// Wire up all interactive elements in the today list
function attachTodayListeners(container) {
  container.querySelectorAll('.habit-check').forEach(btn =>
    btn.addEventListener('click', handleCheckToggle)
  );
  container.querySelectorAll('.btn-add-note').forEach(btn =>
    btn.addEventListener('click', handleNoteBtn)
  );
}

// Re-attach listeners to a single freshly-rendered card
function reattachCard(habitId) {
  const card = document.getElementById(`hcard-${habitId}`);
  if (!card) return;
  card.querySelector('.habit-check')?.addEventListener('click', handleCheckToggle);
  card.querySelector('.btn-add-note')?.addEventListener('click', handleNoteBtn);
}

function handleNoteBtn(e) {
  const id  = parseInt(e.currentTarget.dataset.id);
  const log = state.todayLogs[id];
  openNoteModal(id, DB.dateKey(state.today), log ? log.note : '');
}

async function handleCheckToggle(e) {
  const id        = parseInt(e.currentTarget.dataset.id);
  const log       = state.todayLogs[id];
  const wasDone   = !!(log && log.completed);
  const nowDone   = !wasDone;
  const dateStr   = DB.dateKey(state.today);
  const keepNote  = wasDone ? '' : (log ? log.note : '');

  await DB.setLog(id, dateStr, nowDone, keepNote);

  state.todayLogs[id] = {
    ...(log || { habitId: id, date: dateStr }),
    completed: nowDone,
    note: keepNote
  };
  state.streaks[id] = await DB.getStreakForHabit(id);

  const habit = state.habits.find(h => h.id === id);
  document.getElementById(`hcard-${id}`).outerHTML = habitCardHTML(habit);
  reattachCard(id);
}

// ── Note modal ────────────────────────────────────────────────
function openNoteModal(habitId, dateStr, existingNote) {
  const habit   = state.habits.find(h => h.id === habitId);
  const overlay = buildOverlay(`
    <div class="modal-sheet" role="dialog" aria-modal="true">
      <h2>Why did you miss <em>${esc(habit.name)}</em>?</h2>
      <textarea id="note-input" placeholder="e.g. Too tired after training…"
        rows="3" maxlength="200">${esc(existingNote || '')}</textarea>
      <div class="modal-actions">
        <button class="btn btn-primary" id="btn-save-note">Save</button>
        <button class="btn btn-ghost"   id="btn-cancel-note">Cancel</button>
      </div>
    </div>`);

  const input = overlay.querySelector('#note-input');
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);

  overlay.querySelector('#btn-save-note').addEventListener('click', async () => {
    const note = input.value.trim();
    const log  = state.todayLogs[habitId];
    await DB.setLog(habitId, dateStr, log ? log.completed : false, note);
    state.todayLogs[habitId] = {
      ...(log || { habitId, date: dateStr, completed: false }),
      note
    };
    overlay.remove();
    const habit2 = state.habits.find(h => h.id === habitId);
    document.getElementById(`hcard-${habitId}`).outerHTML = habitCardHTML(habit2);
    reattachCard(habitId);
    if (note) showToast('Note saved');
  });

  overlay.querySelector('#btn-cancel-note').addEventListener('click', () => overlay.remove());
}

// ── Manage habits sheet ───────────────────────────────────────
async function openManageSheet() {
  state.habits = await DB.getHabits();

  const overlay = buildOverlay(`
    <div class="modal-sheet" id="manage-sheet" role="dialog" aria-modal="true">
      <h2>My Habits</h2>
      <ul class="manage-list" id="manage-list">
        ${renderManageItems(state.habits)}
      </ul>
      <div class="add-habit-row">
        <input id="new-habit-input" type="text"
          placeholder="New habit name…" maxlength="50" autocomplete="off">
        <button class="btn btn-primary btn-add-habit" id="btn-add-habit">Add</button>
      </div>
      <button class="btn btn-ghost" id="btn-close-manage" style="margin-top:10px">Done</button>
    </div>`, 'manage-overlay');

  const input = overlay.querySelector('#new-habit-input');

  async function addHabit() {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    await DB.addHabit(name);
    input.value = '';
    input.focus();
    await refreshManageList();
    showToast(`"${name}" added`);
    if (state.view === 'today') renderTodayView();
  }

  overlay.querySelector('#btn-add-habit').addEventListener('click', addHabit);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') addHabit(); });
  overlay.querySelector('#btn-close-manage').addEventListener('click', () => overlay.remove());

  attachManageListeners(overlay);
}

function renderManageItems(habits) {
  if (!habits.length) return '<li class="manage-empty">No habits yet — add one below.</li>';
  return habits.map(h => `
    <li class="manage-item" data-id="${h.id}">
      <span class="manage-name">${esc(h.name)}</span>
      <div class="manage-actions">
        <button class="btn-edit"   data-id="${h.id}" aria-label="Edit ${esc(h.name)}">${iconEdit()}</button>
        <button class="btn-delete" data-id="${h.id}" aria-label="Delete ${esc(h.name)}">${iconTrash()}</button>
      </div>
    </li>`).join('');
}

function attachManageListeners(overlay) {
  overlay.querySelectorAll('.btn-edit').forEach(btn =>
    btn.addEventListener('click', e => {
      const id    = parseInt(e.currentTarget.dataset.id);
      const habit = state.habits.find(h => h.id === id);
      openEditSheet(habit);
    })
  );
  overlay.querySelectorAll('.btn-delete').forEach(btn =>
    btn.addEventListener('click', e => {
      const id    = parseInt(e.currentTarget.dataset.id);
      const habit = state.habits.find(h => h.id === id);
      openDeleteConfirm(habit);
    })
  );
}

async function refreshManageList() {
  state.habits = await DB.getHabits();
  const list = document.getElementById('manage-list');
  if (!list) return;
  list.innerHTML = renderManageItems(state.habits);
  const overlay = document.getElementById('manage-overlay');
  if (overlay) attachManageListeners(overlay);
}

// ── Edit habit sheet ──────────────────────────────────────────
function openEditSheet(habit) {
  const overlay = buildOverlay(`
    <div class="modal-sheet" role="dialog" aria-modal="true">
      <h2>Rename habit</h2>
      <input id="edit-input" type="text" value="${esc(habit.name)}" maxlength="50">
      <div class="modal-actions">
        <button class="btn btn-primary" id="btn-save-edit">Save</button>
        <button class="btn btn-ghost"   id="btn-cancel-edit">Cancel</button>
      </div>
    </div>`);

  const input = overlay.querySelector('#edit-input');
  input.focus();
  input.select();

  async function save() {
    const name = input.value.trim();
    if (!name || name === habit.name) { overlay.remove(); return; }
    await DB.updateHabit(habit.id, name);
    overlay.remove();
    await refreshManageList();
    showToast('Habit renamed');
    if (state.view === 'today') renderTodayView();
  }

  overlay.querySelector('#btn-save-edit').addEventListener('click', save);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
  overlay.querySelector('#btn-cancel-edit').addEventListener('click', () => overlay.remove());
}

// ── Delete confirmation sheet ─────────────────────────────────
function openDeleteConfirm(habit) {
  const overlay = buildOverlay(`
    <div class="modal-sheet" role="dialog" aria-modal="true">
      <h2>Delete "${esc(habit.name)}"?</h2>
      <p class="delete-warning">This permanently deletes the habit and all its history. It cannot be undone.</p>
      <div class="modal-actions">
        <button class="btn btn-danger" id="btn-confirm-delete">Delete forever</button>
        <button class="btn btn-ghost"  id="btn-cancel-delete">Cancel</button>
      </div>
    </div>`);

  overlay.querySelector('#btn-confirm-delete').addEventListener('click', async () => {
    await DB.deleteHabit(habit.id);
    overlay.remove();
    await refreshManageList();
    showToast(`"${habit.name}" deleted`);
    if (state.view === 'today') renderTodayView();
  });
  overlay.querySelector('#btn-cancel-delete').addEventListener('click', () => overlay.remove());
}

// ── History view ─────────────────────────────────────────────
async function renderHistoryView() {
  // Start at yesterday on first open; remember position on tab switches
  if (!state.historyDate) {
    state.historyDate = new Date();
    state.historyDate.setDate(state.historyDate.getDate() - 1);
  }

  const c = document.getElementById('view-container');
  c.innerHTML = '<div class="spinner"></div>';

  const dateStr  = DB.dateKey(state.historyDate);
  const todayStr = DB.dateKey(new Date());
  const isToday  = dateStr === todayStr;

  const [habits, logs] = await Promise.all([
    DB.getHabits(),
    DB.getLogsForDate(dateStr)
  ]);

  // Only show habits that existed on this date
  const active = habits.filter(h => h.createdAt.slice(0, 10) <= dateStr);

  const logMap = {};
  logs.forEach(l => { logMap[l.habitId] = l; });

  const doneCount  = active.filter(h => logMap[h.id] && logMap[h.id].completed).length;
  const totalCount = active.length;
  const summaryClass = totalCount === 0   ? ''
                     : doneCount === totalCount ? 'hist-all'
                     : doneCount === 0          ? 'hist-none'
                     :                            'hist-some';

  c.innerHTML = `
    <div class="history-nav">
      <button class="hist-arrow" id="hist-prev" aria-label="Previous day">
        ${iconChevronLeft()}
      </button>
      <div class="hist-date-wrap">
        <span class="hist-date-label">${formatHistoryDate(state.historyDate)}</span>
        ${!isToday
          ? `<button class="hist-today-link" id="hist-jump-today">Jump to today</button>`
          : ''}
      </div>
      <button class="hist-arrow" id="hist-next"
        ${isToday ? 'disabled' : ''} aria-label="Next day">
        ${iconChevronRight()}
      </button>
    </div>

    ${totalCount === 0
      ? `<div class="empty-state"><strong></strong>No habits were tracked on this day.</div>`
      : `<div class="hist-summary ${summaryClass}">
           ${doneCount} of ${totalCount} habit${totalCount !== 1 ? 's' : ''} completed
         </div>
         <div class="history-list">
           ${active.map(h => historyCardHTML(h, logMap[h.id])).join('')}
         </div>`
    }`;

  document.getElementById('hist-prev').addEventListener('click', () => {
    state.historyDate = new Date(state.historyDate);
    state.historyDate.setDate(state.historyDate.getDate() - 1);
    renderHistoryView();
  });

  if (!isToday) {
    document.getElementById('hist-next')?.addEventListener('click', () => {
      state.historyDate = new Date(state.historyDate);
      state.historyDate.setDate(state.historyDate.getDate() + 1);
      renderHistoryView();
    });
    document.getElementById('hist-jump-today')?.addEventListener('click', () => {
      state.historyDate = new Date();
      renderHistoryView();
    });
  }
}

function historyCardHTML(habit, log) {
  const done = !!(log && log.completed);
  const note = log && log.note;
  return `
    <div class="history-card ${done ? 'h-done' : 'h-missed'}">
      <div class="h-status-icon">
        ${done ? iconCheckSm() : iconCircleSm()}
      </div>
      <div class="habit-body">
        <span class="habit-name">${esc(habit.name)}</span>
        ${note ? `<span class="habit-note">"${esc(note)}"</span>` : ''}
      </div>
    </div>`;
}

function formatHistoryDate(date) {
  const todayStr     = DB.dateKey(new Date());
  const yesterdayStr = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return DB.dateKey(d); })();
  const dStr = DB.dateKey(date);
  if (dStr === todayStr)     return 'Today';
  if (dStr === yesterdayStr) return 'Yesterday';
  return date.toLocaleDateString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'
  });
}

// ── Summary view (Stage 6) ────────────────────────────────────
async function renderSummaryView() {
  const c = document.getElementById('view-container');
  c.innerHTML = '<div class="spinner"></div>';

  const { start: weekStart } = getWeekRange(state.summaryWeekOffset);
  const fromStr   = DB.dateKey(weekStart);
  const toStr     = DB.dateKey((() => { const d = new Date(weekStart); d.setDate(d.getDate() + 6); return d; })());
  const todayStr  = DB.dateKey(new Date());
  const isCurrentWeek = state.summaryWeekOffset === 0;

  const [habits, logs] = await Promise.all([
    DB.getHabits(),
    DB.getLogsForDateRange(fromStr, toStr)
  ]);

  if (!habits.length) {
    c.innerHTML = `<div class="empty-state"><strong></strong>Add some habits first to see your weekly summary.</div>`;
    return;
  }

  // 7 date strings Mon–Sun for this week
  const weekDays = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    weekDays.push(DB.dateKey(d));
  }

  // log lookup: "habitId_date" → completed bool
  const logMap = {};
  logs.forEach(l => { logMap[`${l.habitId}_${l.date}`] = l.completed; });

  // Per-habit stats
  const stats = habits.map(h => {
    const startStr = h.createdAt.slice(0, 10);
    const dayStatuses = weekDays.map(d => {
      if (d > todayStr)  return 'future';
      if (d < startStr)  return 'before';
      return logMap[`${h.id}_${d}`] ? 'done' : 'missed';
    });
    const activeDays    = dayStatuses.filter(s => s === 'done' || s === 'missed').length;
    const completedDays = dayStatuses.filter(s => s === 'done').length;
    return { habit: h, dayStatuses, activeDays, completedDays,
             rate: activeDays > 0 ? completedDays / activeDays : 0 };
  });

  const totalCompleted = stats.reduce((sum, s) => sum + s.completedDays, 0);
  const totalActive    = stats.reduce((sum, s) => sum + s.activeDays,    0);

  const weekLabel = (() => {
    const opt  = { day: 'numeric', month: 'short' };
    const end  = new Date(weekStart); end.setDate(weekStart.getDate() + 6);
    return `${weekStart.toLocaleDateString('en-GB', opt)} – ${end.toLocaleDateString('en-GB', opt)}`;
  })();

  const callouts = generateCallouts(stats);
  const nudge    = generateNudge(stats);

  const notifSupported = 'Notification' in window && 'serviceWorker' in navigator;
  const notifGranted   = notifSupported && Notification.permission === 'granted';

  c.innerHTML = `
    <div class="summary-view">
      <div class="summary-week-nav">
        <button class="hist-arrow" id="summ-prev" aria-label="Previous week">
          ${iconChevronLeft()}
        </button>
        <div class="hist-date-wrap">
          <span class="summary-week-label">${isCurrentWeek ? 'This week' : `Week of ${weekLabel}`}</span>
          ${!isCurrentWeek
            ? `<button class="hist-today-link" id="summ-jump-current">Current week</button>`
            : ''}
        </div>
        <button class="hist-arrow" id="summ-next"
          ${isCurrentWeek ? 'disabled' : ''} aria-label="Next week">
          ${iconChevronRight()}
        </button>
      </div>

      ${totalActive > 0 ? `
        <div class="summary-score-block">
          <div>
            <span class="score-num">${totalCompleted}</span>
            <span class="score-total"> / ${totalActive}</span>
          </div>
          <span class="score-label">completions this week</span>
        </div>` : ''}

      <div class="summary-habit-list">
        ${stats.map(s => summaryHabitRowHTML(s)).join('')}
      </div>

      ${callouts.length ? `
        <div class="summary-callouts">
          ${callouts.map(t => `<p class="callout-item">${t}</p>`).join('')}
        </div>` : ''}

      ${nudge ? `
        <div class="summary-nudge">
          <div class="nudge-label">Focus for next week</div>
          <div class="nudge-heading">${esc(nudge.heading)}</div>
          <div class="nudge-body">${nudge.body}</div>
        </div>` : ''}

      <div class="notif-section">
        ${notifGranted
          ? `<p class="notif-status" id="notif-status">Checking Sunday reminder…</p>`
          : notifSupported
            ? `<button class="btn btn-ghost notif-enable-btn" id="btn-enable-notif">
                 Enable Sunday reminders
               </button>
               <p class="notif-hint">A nudge every Sunday at 8pm to review your week.</p>`
            : `<p class="notif-hint">Push notifications are not supported on this browser.</p>`
        }
      </div>
    </div>`;

  document.getElementById('summ-prev').addEventListener('click', () => {
    state.summaryWeekOffset += 1;
    renderSummaryView();
  });

  if (!isCurrentWeek) {
    document.getElementById('summ-next')?.addEventListener('click', () => {
      state.summaryWeekOffset = Math.max(0, state.summaryWeekOffset - 1);
      renderSummaryView();
    });
    document.getElementById('summ-jump-current')?.addEventListener('click', () => {
      state.summaryWeekOffset = 0;
      renderSummaryView();
    });
  }

  if (!notifGranted && notifSupported) {
    document.getElementById('btn-enable-notif')?.addEventListener('click', async () => {
      const ok = await requestAndScheduleNotification();
      if (ok) renderSummaryView();
    });
  } else if (notifGranted) {
    updateNotifStatus();
  }
}

function summaryHabitRowHTML(s) {
  const pct  = s.activeDays > 0 ? Math.round(s.completedDays / s.activeDays * 100) : null;
  const [badgeClass, badgeText] =
    pct === null    ? ['badge-ok',      'Pending']
    : pct === 100   ? ['badge-perfect', 'Nailed']
    : pct >= 70     ? ['badge-good',    'Good']
    : pct >= 40     ? ['badge-ok',      'Patchy']
    :                 ['badge-low',     'Missed'];

  const dots = s.dayStatuses.map(
    st => `<span class="sh-dot dot-${st}"></span>`
  ).join('');

  const countLabel = s.activeDays > 0 ? `${s.completedDays}/${s.activeDays}` : '–';

  return `
    <div class="summary-habit-row">
      <div class="sh-row-top">
        <span class="sh-name">${esc(s.habit.name)}</span>
        <span class="sh-badge ${badgeClass}">${badgeText}</span>
      </div>
      <div class="sh-row-bottom">
        <div class="sh-dots">${dots}</div>
        <span class="sh-count">${countLabel}</span>
      </div>
    </div>`;
}

function getWeekRange(weekOffset = 0) {
  const today = new Date();
  const day   = today.getDay(); // 0 = Sunday
  const monday = new Date(today);
  monday.setDate(today.getDate() - (day === 0 ? 6 : day - 1) - weekOffset * 7);
  monday.setHours(0, 0, 0, 0);
  return { start: monday };
}

function generateCallouts(stats) {
  const out = [];
  const perfect    = stats.filter(s => s.activeDays >= 3 && s.completedDays === s.activeDays && s.activeDays > 0);
  const struggling = stats.filter(s => s.activeDays >= 4 && s.rate < 0.5);

  if (perfect.length === 1) {
    out.push(`You nailed <strong>${esc(perfect[0].habit.name)}</strong> every day so far this week.`);
  } else if (perfect.length > 1) {
    out.push(`Perfect run on ${perfect.map(s => `<strong>${esc(s.habit.name)}</strong>`).join(' and ')} this week.`);
  }

  struggling.forEach(s => {
    const missed = s.activeDays - s.completedDays;
    out.push(`You missed <strong>${esc(s.habit.name)}</strong> ${missed} out of ${s.activeDays} days this week.`);
  });

  return out;
}

function generateNudge(stats) {
  const q = stats.filter(s => s.activeDays >= 3);
  if (!q.length) return null;

  if (q.every(s => s.completedDays === s.activeDays)) {
    return { heading: 'Perfect week',
             body: 'Every habit, every day. Don\'t let up — consistency compounds over weeks, not days.' };
  }

  const worst  = q.reduce((a, b) => a.rate < b.rate ? a : b);
  const missed = worst.activeDays - worst.completedDays;

  if (worst.rate >= 0.7) {
    return { heading: `Keep going with ${worst.habit.name}`,
             body: `${missed} missed day${missed !== 1 ? 's' : ''} this week. Set a fixed time for it — vague intentions are the enemy of execution.` };
  }
  if (worst.rate >= 0.4) {
    return { heading: `Build consistency with ${worst.habit.name}`,
             body: `${worst.completedDays} of ${worst.activeDays} days. Try habit stacking: do it immediately after something you already do every day without thinking.` };
  }
  return { heading: `Restart ${worst.habit.name}`,
           body: `${worst.completedDays} of ${worst.activeDays} days — that pattern needs to break. Tomorrow: commit to just two minutes of it. Lower the bar until showing up isn't the obstacle.` };
}

// ── Sunday notifications (Stage 7) ────────────────────────────

function getNextSundayAt8pm() {
  const now  = new Date();
  const daysUntil = now.getDay() === 0 ? 7 : 7 - now.getDay();
  const next = new Date(now);
  next.setDate(now.getDate() + daysUntil);
  next.setHours(20, 0, 0, 0);
  return next;
}

async function scheduleWeeklyNotification() {
  if (Notification.permission !== 'granted')  return;
  if (!('serviceWorker' in navigator))         return;
  if (!('TimestampTrigger' in window))         return;

  try {
    const reg = await navigator.serviceWorker.ready;

    // Cancel any previously scheduled notification with this tag
    const pending = await reg.getNotifications({ tag: 'weekly-summary', includeTriggered: true });
    pending.forEach(n => n.close());

    const nextSunday = getNextSundayAt8pm();
    await reg.showNotification('Weekly habit review', {
      body:        'How did this week go? Tap to see your summary.',
      tag:         'weekly-summary',
      icon:        'icon.svg',
      badge:       'icon.svg',
      showTrigger: new TimestampTrigger(nextSunday.getTime()),
      renotify:    false
    });
  } catch (err) {
    console.warn('Notification scheduling failed:', err);
  }
}

async function requestAndScheduleNotification() {
  if (!('Notification' in window)) return false;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return false;
  await scheduleWeeklyNotification();
  return true;
}

async function updateNotifStatus() {
  const el = document.getElementById('notif-status');
  if (!el) return;

  if (!('TimestampTrigger' in window)) {
    el.textContent = 'Scheduled notifications are not supported on this browser.';
    return;
  }

  await scheduleWeeklyNotification();

  const next  = getNextSundayAt8pm();
  const label = next.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  el.textContent = `Sunday reminder set for ${label} at 8pm.`;
  el.classList.add('notif-active');
}

// ── Overlay factory ───────────────────────────────────────────
function buildOverlay(innerHTML, id) {
  const el = document.createElement('div');
  el.className = 'modal-overlay';
  if (id) el.id = id;
  el.innerHTML = innerHTML;
  el.addEventListener('click', e => { if (e.target === el) el.remove(); });
  document.body.appendChild(el);
  return el;
}

// ── SVG icons ─────────────────────────────────────────────────
function iconCheck() {
  return `<svg width="28" height="28" viewBox="0 0 28 28" fill="none">
    <circle cx="14" cy="14" r="13" fill="var(--green)"/>
    <polyline points="8,14 12,18 20,10" stroke="#000"
      stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}
function iconCircle() {
  return `<svg width="28" height="28" viewBox="0 0 28 28" fill="none">
    <circle cx="14" cy="14" r="13" stroke="var(--border)" stroke-width="2"/>
  </svg>`;
}
function iconEdit() {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
  </svg>`;
}
function iconCheckSm() {
  return `<svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="11" fill="var(--green)"/>
    <polyline points="7,12 10,15.5 17,8.5" stroke="#000"
      stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}
function iconCircleSm() {
  return `<svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="11" stroke="var(--border)" stroke-width="2"/>
  </svg>`;
}
function iconChevronLeft() {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <polyline points="15 18 9 12 15 6"/>
  </svg>`;
}
function iconChevronRight() {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <polyline points="9 18 15 12 9 6"/>
  </svg>`;
}
function iconTrash() {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <polyline points="3 6 5 6 21 6"/>
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
    <path d="M10 11v6M14 11v6"/>
    <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
  </svg>`;
}

// ── Init ──────────────────────────────────────────────────────
renderView();

// Keep Sunday notification fresh each time the app opens
if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
  navigator.serviceWorker.ready.then(() => scheduleWeeklyNotification());
}
