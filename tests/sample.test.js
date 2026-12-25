import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, consentedConversation } from './helpers.js';

test('Sample day fills both dashboards, never confirms a table by itself, and does not load twice', async () => {
  const { j, close } = await startTestApp();
  try {
    assert.equal((await j('POST', '/api/admin/sample', {})).body.ok, true);
    const rest = (await j('GET', '/api/dashboard/casa-verde')).body, con = (await j('GET', '/api/dashboard/oakline')).body;
    const maria = rest.tasks.find((t) => t.name === 'María Torres');
    assert.equal(maria.status, 'open'); assert.equal(maria.party_size, 6);
    for (const t of rest.tasks.filter((x) => x.status === 'confirmed')) assert.ok(t.responded_by, 'a confirmed table names a person');
    assert.equal(con.drafts.filter((x) => x.status === 'pending').length, 1);
    for (const job of con.jobs) assert.match(job.slot_label, /^(Mon|Tue|Wed|Thu|Fri)/, 'visits are on open days');
    for (const x of [...rest.conversations, ...con.conversations]) assert.match(x.caller_phone || '3015550100', /^30155501\d\d$/, 'fictional numbers only');
    assert.deepEqual((await j('POST', '/api/admin/sample', {})).body.loaded, []);
    assert.equal((await j('GET', '/api/dashboard/casa-verde')).body.tasks.length, rest.tasks.length);
  } finally { await close(); }
});

test('Reset with sample removes test calls and puts the sample day back; plain reset leaves it empty', async () => {
  const { j, close } = await startTestApp();
  try {
    const id = await consentedConversation(j, 'casa-verde');
    await j('POST', '/api/admin/reset', { sample: true });
    const ids = (await j('GET', '/api/dashboard/casa-verde')).body.conversations.map((c) => c.id);
    assert.ok(ids.length > 0 && !ids.includes(id));
    await j('POST', '/api/admin/reset', {});
    assert.equal((await j('GET', '/api/dashboard/casa-verde')).body.conversations.length, 0);
  } finally { await close(); }
});

test('Phone list can be narrowed to one business, newest first', async () => {
  const { j, close } = await startTestApp();
  try {
    await j('POST', '/api/admin/sample', {});
    const r = (await j('GET', '/api/phone?biz=casa-verde')).body.map((p) => p.phone), c = (await j('GET', '/api/phone?biz=oakline')).body.map((p) => p.phone);
    assert.equal(r[0], '3015550106'); assert.ok(r.length && c.length && !r.some((p) => c.includes(p)));
  } finally { await close(); }
});
