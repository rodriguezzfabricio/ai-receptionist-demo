// Synthetic-only phone numbers: the demo accepts ONLY fictional 555-01XX numbers
// (the North American range reserved for fiction), so no real person can be texted or stored.
export function normalizePhone(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  if (d.length !== 10 && d.length !== 7) return null;
  return d;
}
export function isFictional(digits) {
  return Boolean(digits) && digits.slice(-7, -4) === '555' && digits.slice(-4, -2) === '01';
}
export function checkPhone(input) {
  const d = normalizePhone(input);
  if (!d) return { ok: false, error: 'Callback number must be a 7 or 10 digit number.' };
  if (!isFictional(d)) return { ok: false, error: 'Demo uses synthetic data only: callback number must be a fictional 555-01XX number (e.g. 301-555-0142).' };
  return { ok: true, phone: d };
}
export function formatPhone(d) {
  if (!d) return '';
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3)}`;
}
