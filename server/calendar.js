// Business calendar (demo placeholder hours from the facts file) + availability + booking validation.
import { all, get, run } from './db.js';
import { zonedParts, zonedToUtc, addDays, formatSlot, hhmmToMinutes } from './time.js';

const LEAD_MS = 60 * 60 * 1000; // no slot that starts within the next hour
const HORIZON_DAYS = 21;

export function cal(biz) { return biz.calendar; }

export function daySlots(biz, dateStr) {
  const c = cal(biz);
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (!c.open_days.includes(dow)) return [];
  const open = hhmmToMinutes(c.open_time), close = hhmmToMinutes(c.close_time), len = c.estimate_visit_minutes;
  const slots = [];
  for (let t = open; t + len <= close; t += len) {
    const start = zonedToUtc(y, m, d, Math.floor(t / 60), t % 60, c.timezone);
    slots.push({ start, end: start + len * 60000 });
  }
  return slots;
}

function overlaps(db, bizId, start, end, ignoreJobId = null) {
  const job = get(db, "SELECT id FROM jobs WHERE business_id=? AND status!='cancelled' AND slot_start<? AND slot_end>? AND id IS NOT ?", bizId, end, start, ignoreJobId);
  if (job) return 'already booked';
  const busy = get(db, 'SELECT id FROM busy_blocks WHERE business_id=? AND start<? AND end>?', bizId, end, start);
  if (busy) return 'calendar is busy';
  return null;
}

export function findAvailable(db, biz, nowMs, { preferred_date, part_of_day = 'any', limit = 3 } = {}) {
  const c = cal(biz);
  const today = zonedParts(nowMs, c.timezone).date;
  let startDate = today;
  if (preferred_date && /^\d{4}-\d{2}-\d{2}$/.test(preferred_date) && preferred_date > today) startDate = preferred_date;
  const out = [];
  for (let i = 0; i < HORIZON_DAYS && out.length < limit; i++) {
    const date = addDays(startDate, i);
    for (const s of daySlots(biz, date)) {
      if (s.start < nowMs + LEAD_MS) continue;
      const hour = zonedParts(s.start, c.timezone).hour;
      if (part_of_day === 'morning' && hour >= 12) continue;
      if (part_of_day === 'afternoon' && hour < 12) continue;
      if (overlaps(db, biz.id, s.start, s.end)) continue;
      out.push({ slot_id: new Date(s.start).toISOString(), label: formatSlot(s.start, c.timezone) });
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function validateSlot(db, biz, nowMs, slotIso) {
  const start = Date.parse(slotIso);
  if (!slotIso || Number.isNaN(start)) return { ok: false, error: 'slot_start must be a slot_id returned by check_availability' };
  const c = cal(biz);
  const p = zonedParts(start, c.timezone);
  const slot = daySlots(biz, p.date).find((s) => s.start === start);
  if (!slot) return { ok: false, error: 'That time is outside the business calendar hours or not on a slot boundary. Call check_availability and offer one of its slots.' };
  if (start < nowMs + LEAD_MS) return { ok: false, error: 'That time is in the past or too soon.' };
  const clash = overlaps(db, biz.id, slot.start, slot.end);
  if (clash) return { ok: false, error: `That time is not available (${clash}). Call check_availability again.` };
  return { ok: true, start: slot.start, end: slot.end };
}

export function seedBusyBlocks(db, biz, nowMs) {
  if (get(db, 'SELECT id FROM busy_blocks WHERE business_id=? LIMIT 1', biz.id)) return;
  const today = zonedParts(nowMs, cal(biz).timezone).date;
  for (let i = 0; i < 30; i++) {
    const slots = daySlots(biz, addDays(today, i));
    if (!slots.length) continue;
    // Deterministic synthetic pattern so availability visibly depends on the calendar.
    const picks = i % 2 === 0 ? [0, 5] : [2, 6];
    for (const k of picks) {
      const s = slots[k]; if (!s) continue;
      run(db, 'INSERT INTO busy_blocks(business_id,start,end,label) VALUES(?,?,?,?)', biz.id, s.start, s.end, 'Synthetic busy block (demo)');
    }
  }
}

export function weekView(db, biz, nowMs, days = 7) {
  const c = cal(biz);
  const today = zonedParts(nowMs, c.timezone).date;
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today, i);
    const slots = daySlots(biz, date).map((s) => {
      const job = get(db, "SELECT id,name,job_type,status FROM jobs WHERE business_id=? AND status!='cancelled' AND slot_start<? AND slot_end>?", biz.id, s.end, s.start);
      const busy = job ? null : get(db, 'SELECT label FROM busy_blocks WHERE business_id=? AND start<? AND end>?', biz.id, s.end, s.start);
      return {
        start: s.start,
        time: new Intl.DateTimeFormat('en-US', { timeZone: c.timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(s.start)),
        state: job ? 'booked' : busy ? 'busy' : s.start < nowMs ? 'past' : 'open',
        job, label: busy?.label || null,
      };
    });
    const [y, m, d] = date.split('-').map(Number);
    out.push({ date, label: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d))), slots });
  }
  return out;
}

export function listJobs(db, bizId) {
  return all(db, 'SELECT * FROM jobs WHERE business_id=? ORDER BY created_at DESC', bizId);
}
