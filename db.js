const DB_NAME    = 'habit-tracker';
const DB_VERSION = 1;

const DB = (() => {
  let _db = null;

  // ── Open / upgrade ───────────────────────────────────────────────────────

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = ({ target: { result: db } }) => {
        // Habit definitions: { id, name, createdAt }
        if (!db.objectStoreNames.contains('habits')) {
          db.createObjectStore('habits', { keyPath: 'id', autoIncrement: true });
        }

        // Daily completion logs: { id, habitId, date (YYYY-MM-DD), completed, note }
        if (!db.objectStoreNames.contains('logs')) {
          const store = db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
          store.createIndex('by_habit',      'habitId',           { unique: false });
          store.createIndex('by_date',       'date',              { unique: false });
          // Compound index enforces one log per habit per day and enables fast point lookups
          store.createIndex('by_habit_date', ['habitId', 'date'], { unique: true  });
        }
      };

      req.onsuccess = ({ target: { result: db } }) => { _db = db; resolve(db); };
      req.onerror   = ({ target: { error    } }) => reject(error);
    });
  }

  // Wrap a single IDBRequest in a Promise
  function wrap(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = ({ target: { result } }) => resolve(result);
      request.onerror   = ({ target: { error  } }) => reject(error);
    });
  }

  // Resolve when a transaction fully commits (safe after all puts/deletes)
  function done(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror    = ({ target: { error } }) => reject(error);
      tx.onabort    = () => reject(new Error('Transaction aborted'));
    });
  }

  // ── Public API ───────────────────────────────────────────────────────────

  return {

    // Eagerly open the database so the first user action is not slow
    init: () => open(),

    // YYYY-MM-DD string for a Date object
    dateKey: d => d.toISOString().slice(0, 10),

    // ── Habits ──────────────────────────────────────────────────────────────

    async getHabits() {
      const db = await open();
      return wrap(db.transaction('habits').objectStore('habits').getAll());
    },

    async getHabit(id) {
      const db = await open();
      return wrap(db.transaction('habits').objectStore('habits').get(id));
    },

    async addHabit(name) {
      const db = await open();
      const tx = db.transaction('habits', 'readwrite');
      const record = { name: name.trim(), createdAt: new Date().toISOString() };
      record.id = await wrap(tx.objectStore('habits').add(record));
      return record;
    },

    async updateHabit(id, name) {
      // Read in its own transaction first, then write in a fresh one
      // (avoids the await-across-transaction-boundary pitfall in IDB)
      const habit = await this.getHabit(id);
      const db = await open();
      const tx  = db.transaction('habits', 'readwrite');
      tx.objectStore('habits').put({ ...habit, name: name.trim() });
      return done(tx);
    },

    async deleteHabit(id) {
      const db = await open();

      const tx1 = db.transaction('habits', 'readwrite');
      tx1.objectStore('habits').delete(id);
      await done(tx1);

      // Get primary keys of all logs belonging to this habit, then batch-delete
      const tx2  = db.transaction('logs', 'readonly');
      const keys = await wrap(tx2.objectStore('logs').index('by_habit').getAllKeys(id));
      if (!keys.length) return;

      const tx3   = db.transaction('logs', 'readwrite');
      const store = tx3.objectStore('logs');
      keys.forEach(k => store.delete(k));
      return done(tx3);
    },

    // ── Logs ────────────────────────────────────────────────────────────────

    // Single log for one habit on one date (or undefined)
    async getLog(habitId, date) {
      const db = await open();
      return wrap(
        db.transaction('logs').objectStore('logs')
          .index('by_habit_date').get([habitId, date])
      );
    },

    // Create or update the log for a habit on a specific date
    async setLog(habitId, date, completed, note = '') {
      const existing = await this.getLog(habitId, date);
      const db  = await open();
      const tx  = db.transaction('logs', 'readwrite');
      const store = tx.objectStore('logs');
      if (existing) {
        store.put({ ...existing, completed, note });
      } else {
        store.add({ habitId, date, completed, note });
      }
      return done(tx);
    },

    // All logs for every habit on a given date
    async getLogsForDate(date) {
      const db = await open();
      return wrap(
        db.transaction('logs').objectStore('logs').index('by_date').getAll(date)
      );
    },

    // All logs ever recorded for one habit (used by streak + summary)
    async getLogsForHabit(habitId) {
      const db = await open();
      return wrap(
        db.transaction('logs').objectStore('logs').index('by_habit').getAll(habitId)
      );
    },

    // All logs across all habits within a date range (used by weekly summary)
    async getLogsForDateRange(fromDate, toDate) {
      const db = await open();
      return wrap(
        db.transaction('logs').objectStore('logs')
          .index('by_date').getAll(IDBKeyRange.bound(fromDate, toDate))
      );
    },

    // ── Streak ──────────────────────────────────────────────────────────────

    async getStreakForHabit(habitId) {
      const logs = await this.getLogsForHabit(habitId);

      // Build a date-keyed map for O(1) lookups
      const map = {};
      logs.forEach(l => { map[l.date] = l.completed; });

      const cursor = new Date();
      let streak = 0;

      // If today hasn't been ticked yet, start the streak check from yesterday
      // so an in-progress streak is not wiped mid-day
      if (!map[this.dateKey(cursor)]) {
        cursor.setDate(cursor.getDate() - 1);
      }

      for (let i = 0; i < 3650; i++) {
        if (map[this.dateKey(cursor)]) {
          streak++;
          cursor.setDate(cursor.getDate() - 1);
        } else {
          break;
        }
      }

      return streak;
    },

    // Streaks for every habit in one parallel pass (avoids N serial DB reads)
    async getAllStreaks(habits) {
      const streaks = {};
      await Promise.all(habits.map(async h => {
        streaks[h.id] = await this.getStreakForHabit(h.id);
      }));
      return streaks;
    }
  };
})();
