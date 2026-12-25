// Demo clock: real time plus an offset the presenter can advance ("skip ahead N days").
import { get, run } from './db.js';
import { zonedParts, zonedToUtc, addDays } from './time.js';

export function createClock(db, { realNow = () => Date.now(), tz = 'America/New_York' } = {}) {
  const readOffset = () => Number(get(db, "SELECT value FROM settings WHERE key='clock_offset'")?.value || 0);
  const writeOffset = (v) => run(db, "INSERT INTO settings(key,value) VALUES('clock_offset',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", String(v));
  return {
    tz,
    now: () => realNow() + readOffset(),
    offset: readOffset,
    advance(ms) { writeOffset(readOffset() + ms); },
    // Jump to the next occurrence of HH:MM (in tz) — used to make a take start at a sane hour.
    setTimeOfDay(hhmm) {
      const [h, m] = hhmm.split(':').map(Number);
      const cur = realNow() + readOffset();
      const p = zonedParts(cur, tz);
      let target = zonedToUtc(p.year, p.month, p.day, h, m, tz);
      if (target <= cur) { const [y, mo, d] = addDays(p.date, 1).split('-').map(Number); target = zonedToUtc(y, mo, d, h, m, tz); }
      writeOffset(readOffset() + (target - cur));
    },
    reset() { writeOffset(0); },
  };
}
