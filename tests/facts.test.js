import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { guardReply, factsBlock, loadBusinesses } from '../server/facts.js';
import { DEMO_ROOT } from '../server/config.js';
import { startTestApp, consentedConversation, say } from './helpers.js';

const dir = path.join(DEMO_ROOT, 'data', 'businesses');
const biz = loadBusinesses(dir);

test('facts files contain only names + TBD; no license numbers, owners, phones, logos', () => {
  for (const id of ['oakline', 'harborview']) {
    const raw = fs.readFileSync(path.join(dir, `${id}.json`), 'utf8');
    const b = JSON.parse(raw);
    for (const f of ['city', 'address', 'service_area', 'services', 'prices', 'hours']) assert.equal(b[f], 'TBD', `${id}.${f}`);
    assert.doesNotMatch(raw, /\d{3}[-. ]\d{3}[-. ]\d{4}/, 'no phone numbers');
    assert.doesNotMatch(raw, /"(license|license_number|mhic|owner|logo|phone)"/i);
    assert.equal(b.calendar.demo_placeholder, true);
  }
  assert.equal(biz.oakline.name, 'Oakline Demo Contracting');
  assert.equal(biz.harborview.name, 'Harborview Demo Maintenance');
});

test('prompt facts block lists TBD fields as unconfirmed and never includes candidate cities', () => {
  const block = factsBlock(biz.oakline);
  assert.match(block, /NOT CONFIRMED \(TBD\): city, address, service_area, services, prices, hours/);
  assert.doesNotMatch(block, /Germantown|Mount Airy|Ijamsville/);
});

test('guard rewrites invented prices, location, licenses, reviews, experience', () => {
  const bad = 'A deck repair usually costs about $2,000. We are located in Germantown. We are fully licensed and insured. We have great reviews. We have 20 years of experience. I can book Tuesday.';
  const g = guardReply(bad, biz.oakline, 'my deck is rotting');
  assert.doesNotMatch(g.text, /\$|Germantown|licensed|reviews|20 years/);
  assert.match(g.text, /team will confirm/i);
  assert.match(g.text, /I can book Tuesday\./);
  assert.deepEqual(g.violations.map((v) => v.rule).sort(), ['experience', 'license', 'location', 'price', 'reviews']);
});

test("guard lets the caller's own address be read back", () => {
  const g = guardReply('Booked at 12 Elm St, Germantown. You will get a text.', biz.oakline, 'my address is 12 Elm St, Germantown');
  assert.equal(g.violations.length, 0);
  const g2 = guardReply('Our office is in Mount Airy.', biz.oakline, 'my address is 12 Elm St, Germantown');
  assert.equal(g2.violations.length, 1);
});

let t;
before(async () => {
  // A deliberately "rogue" model that invents facts, to prove the server-side backstop.
  const rogue = { mode: 'mock', model: 'rogue', async chat() { return { choices: [{ message: { role: 'assistant', content: "Sure! A new roof runs about $9,500 and we're based in Ijamsville. We're licensed and insured." } }] }; } };
  t = await startTestApp({ llm: rogue });
});
after(() => t.close());

test('end to end: a rogue LLM reply is rewritten before the caller hears it, and audited', async () => {
  const id = await consentedConversation(t.j, 'oakline', 'voice');
  const r = await say(t.j, id, 'How much is a new roof and where are you located?');
  assert.doesNotMatch(r.reply, /\$|9,500|Ijamsville|licensed/);
  assert.match(r.reply, /team will confirm/i);
  const dash = await t.j('GET', '/api/dashboard/oakline');
  assert.ok(dash.body.audit.filter((a) => a.action === 'facts_guard_rewrite').length >= 2);
});

test('mock assistant answers price/location questions with "the team will confirm"', async () => {
  const m = await startTestApp();
  try {
    const id = await consentedConversation(m.j, 'harborview', 'chat');
    const r = await say(m.j, id, 'How much do you charge and where are you located?');
    assert.match(r.reply, /team will confirm/i);
    assert.doesNotMatch(r.reply, /\$\d|Germantown/);
  } finally { await m.close(); }
});
