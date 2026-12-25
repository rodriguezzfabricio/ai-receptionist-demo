// Business facts: the ONLY source of business claims. "TBD" fields are never spoken as fact.
import fs from 'node:fs';
import path from 'node:path';

export const FACT_FIELDS = ['city', 'address', 'service_area', 'services', 'prices', 'hours'];
export const RESTAURANT_EXTRA_FIELDS = ['menu_highlights', 'specials', 'good_to_know', 'parking', 'order_url'];
export const TBD_LINE = 'the team will confirm';

export function fieldsForBiz(biz) {
  return biz?.kind === 'restaurant' ? [...FACT_FIELDS, ...RESTAURANT_EXTRA_FIELDS] : FACT_FIELDS;
}

export function loadBusinesses(dir, customDir = null) {
  const out = {};
  for (const d of [dir, customDir].filter((x) => x && fs.existsSync(x))) {
    for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.json'))) {
      try {
        const b = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
        if (b && b.id) out[b.id] = b;
      } catch { /* ignore malformed custom file */ }
    }
  }
  return out;
}

export const isTbd = (v) => typeof v === 'string' && v.trim().toUpperCase() === 'TBD';

export function factsSummary(biz) {
  const known = { name: biz.name };
  const tbd = [];
  for (const f of fieldsForBiz(biz)) {
    if (biz[f] === undefined || isTbd(biz[f])) tbd.push(f); else known[f] = biz[f];
  }
  return { known, tbd };
}

export function factsBlock(biz) {
  const { known, tbd } = factsSummary(biz);
  const isRest = biz?.kind === 'restaurant';
  return [
    'BUSINESS FACTS (the only facts you may state):',
    ...Object.entries(known).map(([k, v]) => `- ${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`),
    `NOT CONFIRMED (TBD): ${tbd.join(', ') || 'none'}.`,
    'For any TBD item, or anything not listed above (prices, address, location, service area, services offered, hours,',
    'licenses, insurance, years in business, reviews, warranties, crew size), say the team will confirm it. Never guess.',
    isRest
      ? 'For restaurants: you may share confirmed hours, address, parking, menu_highlights, and text the confirmed order_url when asked to order. NEVER invent prices or auto-confirm paper table reservations; always queue a host-stand reservation request.'
      : 'Appointment availability comes ONLY from the check_availability tool. The calendar hours are a demo placeholder: never describe them as the business\'s opening hours; just offer the specific open times the tool returns.',
  ].join('\n');
}

// Deterministic backstop: rewrite sentences that state un-confirmed facts.
// `userText` = everything the caller said, so the caller's own address can be read back.
const PLACES = /\b(germantown|mount airy|mt\.? airy|ijamsville|frederick|gaithersburg|rockville|montgomery county|maryland)\b/gi;
const TABLE_CLAIM = /\b((table|reservation) (is|has been) (now )?(all set|booked|confirmed|reserved)|(i|we)('ve| have)? (just )?(booked|reserved|confirmed) (you|your|a|the) |(mesa|reserva|reservaci[oó]n) (ya )?(est[aá]|ha sido|queda) (confirmada|reservada|lista)|(?<!\S)(le|te|les) (confirmo|confirm[eé]|apart[eé]|aparto|reserv[eé]) (su|tu|la|una) (mesa|reserva)|(he reservado|reserv[eé]|queda reservada|le reservo|te reservo|reservo) )/i;
const RULES = [
  // Host books are on paper: the assistant may only ever send a REQUEST.
  { id: 'table_confirmed', tbdField: null, kind: 'restaurant',
    test: (s) => {
      const m = s.match(TABLE_CLAIM);
      if (!m || /¿|\?/.test(s)) return false;
      const before = s.slice(0, m.index + m[0].length); const after = s.slice(m.index + m[0].length);
      // Honest wording has the condition before the claim ("once your table is confirmed") or right after it ("confirmed once the host texts").
      return !/\b(not|isn't|hasn't|until|once|when|if|hasta|cuando|si|a[uú]n no|todav[ií]a no|no (est[aá]|ha sido|queda))\b/i.test(before)
        && !/^\W*(only |solo )?(until|once|when|after|if|hasta que|cuando|si) (the|our|a|el|la|nuestro) (host|team|staff|manager|anfitri|equipo|gerente)/i.test(after);
    },
    replace: 'That is only a request. The host will confirm the table by text.' },
  { id: 'price', tbdField: 'prices',
    test: (s) => /(?<!\b(in|en|de|of|the|los|with|con))\s(dollars?|bucks|d[oó]lar(es)?)(?!\p{L})/iu.test(s) || /(\$\s?\d)|(\b\d[\d,]*\s?(dollars|bucks|usd|d[oó]lares)\b)|(\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|ninety[- ]nine|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|veinte|treinta|cuarenta|cincuenta) (dollars|bucks|d[oó]lares)\b)|(\b(costs?|price[sd]?|charges?|runs?|cuesta[n]?|precio[s]?)\s+(about|around|roughly|approximately|between|from|unos?|como)\b)|(\bfree (estimates?|quotes?)\b)/i.test(s),
    replace: 'Pricing is something the team will confirm with you directly.' },
  { id: 'location', tbdField: 'address',
    test: (s, userText) => /\b(we('| a)re|we are|our (office|shop|company|business)( is)?|is) (located|based) (in|at|on|near|out of)\b|\bour address is\b/i.test(s)
      || (s.match(PLACES) || []).some((pl) => !userText.toLowerCase().includes(pl.toLowerCase())),
    replace: 'The team will confirm our address and service area.' },
  { id: 'service_area', tbdField: 'service_area',
    test: (s) => /\bwe (serve|cover|service|work (in|throughout)) (all of |the )?[A-Z][a-z]+/.test(s) || /\b(you're|you are|that's|that is) (in|within|inside) our (service )?area\b/i.test(s),
    replace: 'The team will confirm whether your area is covered.' },
  { id: 'license', tbdField: null,
    test: (s) => /\b(we('| a)re|we are|fully|is) (licensed|bonded|insured)\b|\bmhic\b|\blicen[cs]e (number|no\.?|#)/i.test(s),
    replace: 'The team can confirm licensing and insurance details.' },
  { id: 'reviews', tbdField: null,
    test: (s) => /\b(\d(\.\d)? ?stars?|five[- ]star|(our|great|excellent|customer|online|google|yelp) reviews?|testimonials?|award[- ]winning|top[- ]rated|highly rated|best in)\b/i.test(s),
    replace: 'The team is happy to share references directly.' },
  { id: 'experience', tbdField: null,
    test: (s) => /\b(\d+|ten|twenty|thirty|forty|fifty)\+?\s+years?\s+(of experience|in business|experience|serving)\b|\bsince (19|20)\d\d\b/i.test(s),
    replace: 'The team can tell you more about the company directly.' },
  { id: 'guarantee', tbdField: null,
    test: (s) => /\b(we guarantee|guaranteed|warrant(y|ies))\b/i.test(s),
    replace: 'The team will confirm any warranty terms.' },
];

export function guardReply(text, biz, userText = '') {
  if (!text) return { text: text || '', violations: [] };
  const violations = [];
  const sentences = text.match(/[^.!?]+[.!?]*\s*/g) || [text];
  const out = [];
  const used = new Set();
  for (const s of sentences) {
    const rule = RULES.find((r) => (!r.kind || r.kind === biz.kind) && (r.tbdField === null || isTbd(biz[r.tbdField] ?? 'TBD')) && r.test(s, userText));
    if (!rule) { out.push(s.trim()); continue; }
    violations.push({ rule: rule.id, sentence: s.trim(), replace: rule.replace });
    if (!used.has(rule.id)) { out.push(rule.replace); used.add(rule.id); }
  }
  return { text: out.filter(Boolean).join(' '), violations };
}
