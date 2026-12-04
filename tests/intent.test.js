// Run: node tests/intent.test.js
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const ctx = { console, URL, Date, fetch: undefined };
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['lib/intent.js', 'lib/export.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
}
const L = ctx.LeadIntent;
const DataExporter = vm.runInContext('DataExporter', ctx);
const NOW = new Date('2026-12-01T00:00:00Z');
let pass = 0;
const t = (name, fn) => Promise.resolve().then(fn).then(() => { pass++; console.log('ok  ', name); })
  .catch(e => { console.error('FAIL', name, '\n  ', e.message); process.exitCode = 1; });

(async () => {
  await t('relative dates', () => {
    assert.strictEqual(L.isoDate(L.parseRelativeDate('3 months ago', NOW)), '2026-09-01');
    assert.strictEqual(L.isoDate(L.parseRelativeDate('a week ago', NOW)), '2026-11-24');
    assert.strictEqual(L.isoDate(L.parseRelativeDate('Edited 2 years ago', NOW)), '2024-12-01');
    assert.strictEqual(L.isoDate(L.parseRelativeDate('5 days ago', NOW)), '2026-11-26');
    assert.strictEqual(L.parseRelativeDate('', NOW), null);
  });

  const reviews = [
    { text: 'Great dentist, very gentle.', rating: 5, date: '2 weeks ago', author: 'A' },
    { text: 'I called them five times and nobody answered. Went straight to voicemail every time. Ended up going elsewhere.', rating: 1, date: '2 months ago', author: 'Bob K' },
    { text: 'They lost my booking and had no record of my appointment when I arrived.', rating: 2, date: '5 months ago', author: 'Cara' },
    { text: 'Nobody answered the phone, terrible.', rating: 1, date: '2 years ago', author: 'Old' },
    { text: 'They always answer the phone quickly, love it.', rating: 5, date: 'a month ago', author: 'Happy' }
  ];

  await t('recency window drops old reviews', () => {
    const recent = L.recentReviews(reviews, 12, NOW);
    assert.strictEqual(recent.length, 4);
    assert.ok(!recent.some(r => r.author === 'Old'));
  });

  let evidence;
  await t('local evidence finds only real pain (no 5-star false positive)', () => {
    const recent = L.recentReviews(reviews, 12, NOW);
    const ev = L.extractEvidenceLocal(L.prefilter(recent));
    evidence = L.hydrateEvidence(ev, recent, NOW);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(evidence.map(e => e.category).sort())), ['booking_scheduling', 'unanswered_calls']);
    assert.ok(evidence.every(e => e.date && e.author && e.quote.length > 10));
    assert.ok(!evidence.some(e => e.author === 'Happy'));
  });

  await t('AI evidence validation rejects invented quotes', () => {
    const recent = L.recentReviews(reviews, 12, NOW);
    const parsed = { evidence: [
      { review: 1, category: 'unanswered_calls', quote: 'I called them five times and nobody answered.', severity: 3 },
      { review: 2, category: 'booking_scheduling', quote: 'They never confirm anything ever', severity: 2 },
      { review: 4, category: 'not_a_category', quote: 'They always answer the phone quickly', severity: 1 }
    ] };
    const ok = L.validateAIEvidence(parsed, recent);
    assert.strictEqual(ok.length, 1);
    assert.strictEqual(ok[0].severity, 3);
  });

  await t('intent score', () => {
    const s1 = L.scoreIntent(evidence, { researched: true, hasChat: false, hasOnlineBooking: false });
    // 2 reviews (6) + recent<=90d (+1) + 2 categories (+1) + no chat/booking (+1) = 9
    assert.strictEqual(s1.score, 9, s1.breakdown.join(', '));
    const s2 = L.scoreIntent(evidence, { researched: true, hasChat: true, hasOnlineBooking: false });
    assert.strictEqual(s2.score, 8);
    assert.strictEqual(L.scoreIntent([]).score, 0);
  });

  await t('query parsing + variants', () => {
    const p = L.parseQuery('Gyms and fitness studios in Melbourne');
    assert.strictEqual(p.industry, 'Gyms and fitness studios');
    assert.strictEqual(p.location, 'Melbourne');
    assert.ok(L.fallbackVariants(p).every(v => v.startsWith('Gyms and fitness studios in ')));
  });

  await t('domains', () => {
    assert.strictEqual(L.websiteDomain('https://www.smiledental.com.au/contact'), 'smiledental.com.au');
    assert.strictEqual(L.rootDomain('mail.example.co.uk'), 'example.co.uk');
  });

  const fakeDns = (records) => async (url) => {
    const u = new URL(url);
    const name = u.searchParams.get('name'); const type = u.searchParams.get('type');
    const has = (records[name] || []).includes(type);
    return { ok: true, json: async () => has ? { Answer: [{ type: type === 'MX' ? 15 : 1 }] } : {} };
  };
  await t('email verification statuses (DNS mode)', async () => {
    const f = fakeDns({ 'smiledental.com.au': ['MX', 'A'], 'gmail.com': ['MX'], 'deadsite.com.au': [] });
    assert.strictEqual((await L.verifyEmail('info@smiledental.com.au', { fetch: f, websiteDomain: 'smiledental.com.au' })).status, 'valid');
    assert.strictEqual((await L.verifyEmail('smiledental@gmail.com', { fetch: f, websiteDomain: 'smiledental.com.au' })).status, 'risky');
    assert.strictEqual((await L.verifyEmail('info@deadsite.com.au', { fetch: f })).status, 'invalid');
    assert.strictEqual((await L.verifyEmail('not-an-email', { fetch: f })).status, 'invalid');
  });

  await t('email ranking prefers owner + company domain', () => {
    const order = L.rankEmails({ website: 'https://smiledental.com.au', ownerEmail: 'jane@smiledental.com.au',
      contactEmail: 'smile@gmail.com', allEmails: ['info@smiledental.com.au', 'smile@gmail.com'] });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(order)), ['jane@smiledental.com.au', 'info@smiledental.com.au', 'smile@gmail.com']);
  });

  await t('cost tracking', () => {
    const c = L.newCostTracker(0.0037);
    c.addAI('claude-haiku-5-5', 3000, 300);
    c.addVerification();
    assert.ok(Math.abs(c.total() - (0.00045 + 0.0037)) < 1e-9);
  });

  await t('task CSV has every required column', () => {
    const lead = { name: 'Smile Dental', ownerName: 'Dr Jane Lee', email: 'jane@smiledental.com.au', emailStatus: 'valid',
      phone: '(02) 9000 0000', website: 'https://smiledental.com.au', intentScore: 9, evidence,
      mapsUrl: 'https://www.google.com/maps/place/Smile+Dental', source: 'Google Maps (listing + reviews) + business website' };
    const csv = DataExporter.toTaskCSV([lead]);
    const header = csv.split('\n')[0];
    for (const col of ['business_name', 'contact_name', 'email', 'email_status', 'phone', 'website', 'intent_evidence', 'evidence_source_link', 'evidence_date', 'intent_score', 'source']) {
      assert.ok(header.includes(col), 'missing ' + col);
    }
    assert.ok(csv.includes('nobody answered'));
    assert.ok(csv.includes('2026-10-01'));
  });

  console.log(`\n${pass} tests passed`);
})();
