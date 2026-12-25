// Deterministic life-safety, "talk to a person", and bilingual (EN/ES) detection.
// Runs on every caller turn, independent of the LLM.
export const LIFE_SAFETY_RE = /\b(smell(s|ing|ed)? (of |like )?gas|gas (smell|leak|odor)|(natural )?gas is leaking|carbon monoxide|co (alarm|detector)|flood(ing|ed|s)?|water (is )?(pouring|gushing|everywhere|coming through)|burst (pipe|water)|pipe (burst|exploded)|sparks?|sparking|arcing|electrical fire|house fire|on fire|a fire|fire in|caught fire|(see|smell|there's|there is) smoke|smoke (is )?(coming|everywhere|pouring)|burning smell|smells? (like )?burning|live wires?|exposed wires?|ceiling (is )?(collapsing|caving)|electrocut\w*|olor a gas|huele a gas|fuga de gas|incendio|fuego en|hay fuego|hay humo|sale humo|chispas|inundaci[oó]n|emergencia)\b/i;

export const PERSON_RE = /\b(real person|a human|human being|talk to (a |the )?(person|owner|someone|somebody|manager)|speak (to|with) (a |the )?(person|owner|someone|somebody|manager|human)|representative|operator|live agent|persona real|hablar con (una persona|alguien|el due[nñ]o|la due[nñ]a|el gerente|la gerente|encargado|un humano)|quiero un humano)\b/i;

// Unambiguously Spanish words (excluding English cognates like "menu" or "soy" as in "soy sauce")
const SPANISH_WORD_RE = /\b(hola|buenos d[ií]as|buenas tardes|buenas noches|espa[nñ]ol|hablas? espa[nñ]ol|mesa|reservar|reservaci[oó]n|reserva|ordenar|pedir|pedido|men[uú] del|el men[uú]|horario|horarios|abierto|abiertos|cierran|estacionamiento|parqueo|direcci[oó]n|ubicaci[oó]n|d[oó]nde est[aá]n|gracias|por favor|personas|para llevar|ma[nñ]ana|viernes|s[aá]bado|domingo|jueves|mi[eé]rcoles|martes|lunes|quiero|necesito|tienen|mi nombre|me llamo|n[uú]mero|tel[eé]fono|adi[oó]s|chao|hasta luego|hablar con|due[nñ]o|gerente|olor a gas|huele a gas|fuego|humo|emergencia|cuatro|cinco|seis|siete|ocho|nueve|diez|cu[aá]nto cuesta|precios)\b|[¿¡]/gi;
const ENGLISH_WORD_RE = /\b(english|hello|what|what's|where|when|hours|open|menu|parking|order|takeout|online|table|reservation|reserve|book|party|please|thanks|thank you|my name|number|phone|goodbye|how much|can i|would like|looking to)\b/gi;

export const SAFETY_SCRIPT = 'If anyone could be in danger, leave the building now and call 911. For a gas smell, call your gas utility\'s emergency line from outside. For flooding or sparks, stay away from water and electrical panels.';
export const SAFETY_SCRIPT_ES = 'Si alguien puede estar en peligro, salga del edificio ahora y llame al 911. Si huele a gas, llame a emergencias de gas desde afuera.';

export function isLifeSafety(text) { return LIFE_SAFETY_RE.test(text || ''); }
export function wantsPerson(text) { return PERSON_RE.test(text || ''); }

export function detectLanguage(text, prevLang = 'en') {
  const s = String(text || '');
  if (/\b(in english|speak english|english please)\b/i.test(s)) return 'en';
  if (/\b(en espa[nñ]ol|hablas? espa[nñ]ol|espa[nñ]ol por favor)\b/i.test(s)) return 'es';
  const esHits = (s.match(SPANISH_WORD_RE) || []).length;
  const enHits = (s.match(ENGLISH_WORD_RE) || []).length;
  if (esHits > enHits) return 'es';
  if (enHits > esHits) return 'en';
  return prevLang === 'es' ? 'es' : 'en';
}
