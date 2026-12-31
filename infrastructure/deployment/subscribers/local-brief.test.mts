import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowAt, allowed, salesRows, letter } from './local-brief.mts';
test('country schedules, rollover and grace windows', () => {
  const day = new Date('2027-01-01T01:00:00Z');
  assert.equal(windowAt('MY', day).report, '2026-12-31');
  assert.equal(windowAt('MY', day).due, true);
  assert.equal(windowAt('Admin', day).due, true);
  assert.equal(windowAt('BD', day).due, false);
  assert.equal(windowAt('BD', new Date('2027-01-01T03:30:00Z')).due, false);
  assert.equal(windowAt('BD', new Date('2027-01-01T12:00:00Z')).report, '2027-01-01');
});
test('rejects unapproved mail and unsafe figures', () => {
  for (const v of [
    '',
    'someone@example.test',
    'anyone@gmail.com',
    'a@gmail.com,b@gmail.com',
    'a@gmail.com\n',
  ])
    assert.equal(allowed(v), false);
  const s = windowAt('BD', new Date());
  const data = {
    day: s.report,
    sales: '132450.0001',
    currency: 'BDT',
    tickets: 3,
    agents: 1,
    customers: 1,
  };
  const mail = letter('BD', s, salesRows('BD', s.report, data));
  assert.match(mail.subject, /^\[TEST\]/);
  assert.match(mail.html, /BDT 132450\.0001/);
  assert.throws(() => salesRows('MY', s.report, data));
  assert.throws(() => salesRows('BD', s.report, { ...data, sales: '<img>' }));
  assert.throws(() => salesRows('BD', '2000-01-01', data));
});
