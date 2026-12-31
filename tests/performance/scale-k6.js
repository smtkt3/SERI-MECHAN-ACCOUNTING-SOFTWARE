import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';
import { sleep } from 'k6';
const starts = new Trend('starts'),
  ends = new Trend('ends');
const count = parseInt(__ENV.N, 10),
  stage = parseInt(__ENV.STAGE, 10);
const ok = new Counter('balanced_response'),
  denied = new Counter('scope_denied'),
  post = new Trend('post_ms', true),
  lookup = new Trend('read_ms', true),
  bad = new Counter('bad_lookup');
const stats = [200, 400, 401, 403, 409, 422, 429, 500, 503, 0].map((s) => [
  s,
  new Counter('status_' + s),
]);
// Use up to 25 k6 workers per country. Each burst fans out separate signed
// users concurrently. Count responses, not planned VUs. No cookie sharing.
const group = Math.max(1, Math.ceil(count / 25));
const paced = stage === 6;
const primed = new Counter('primed'),
  primeErrors = new Counter('prime_errors');
const attempts = new Counter('submissions'),
  readAttempts = new Counter('reads'),
  isolation = new Counter('denial_status');
export const options = {
  batch: 20,
  batchPerHost: 20,
  scenarios: {
    burst: {
      executor: 'per-vu-iterations',
      vus: Math.ceil(count / group),
      iterations: 1,
      maxDuration: '6m',
    },
  },
  summaryTrendStats: ['p(95)', 'min', 'max'],
  systemTags: ['status', 'method'],
};
export function setup() {
  return parseInt(__ENV.START, 10);
}
function prepare(n, firm) {
  const addr =
    'http://127.0.0.1:' +
    (3100 + (Math.floor(firm.i / 2) % parseInt(__ENV.REPLICAS, 10))) +
    '/api/v1';
  const headers = {
    Authorization: 'Bearer ' + firm.token,
    'x-tenant-id': firm.t,
    'x-company-id': firm.c,
    'content-type': 'application/json',
  };
  const paying = n % 2 === 0,
    counter = paying ? '5111' : '4111';
  const body = {
    operationId:
      '019b4a00-2e34-7000-a002-' + String(stage * 1000000 + n * 1000 + 1).padStart(12, '0'),
    draft: {
      description: 'Synthetic voucher volume test',
      voucherKind: paying ? 'payment' : 'receive',
      businessDate: firm.day,
      accountingDate: firm.day,
      lines: ['1011', '1111', counter].map((code) => ({
        accountId: firm.accounts[code].id,
        classification: firm.accounts[code].classification,
        currency: firm.currency,
        amount:
          code === counter
            ? firm.gross
            : code === '1011'
              ? firm.cash
              : paying
                ? '54.8900'
                : '64.8900',
        direction: (code === counter) === paying ? 'debit' : 'credit',
        ...(code !== counter
          ? { description: 'Synthetic funding' }
          : paying
            ? { payee: 'Synthetic payee' }
            : { payer: 'Synthetic payer' }),
      })),
    },
  };

  return { addr, firm, headers, n, body: JSON.stringify(body) };
}

const writeRequest = (u) => ({
  method: 'POST',
  url: u.addr + '/accounting/journal-workflows/direct',
  body: u.body,
  params: { headers: u.headers, timeout: '40s', redirects: 0 },
});
const readRequest = (u) => ({
  method: 'GET',
  url: u.addr + '/me/permissions',
  params: { headers: u.headers, timeout: '20s', redirects: 0 },
});
function recordRead(r, firm) {
  readAttempts.add(1);
  lookup.add(r.timings.duration);
  bad.add(
    r.status === 200 &&
      r.json('activeScope.companyId') === firm.c &&
      r.json('activeScope.tenantId') === firm.t
      ? 0
      : 1,
  );
}
function wave(users) {
  // Each of 25 workers sends one write and 19 simultaneous reads in the
  // mixed scenario. The main stress test still submits all 500 vouchers.
  const mix = stage === 7;
  const requests = users.map((u) => {
    const request = mix && u.n >= 25 ? readRequest(u) : writeRequest(u);
    request.params.headers = { ...u.headers, 'x-demo-wave': String(stage) };
    return request;
  });
  const dispatch = Date.now();
  starts.add(dispatch);
  const responses = http.batch(requests);
  responses.forEach((res, j) => {
    // HTTP Date has only whole seconds. Batch dispatch plus the measured
    // duration gives a conservative lower bound on response completion.
    ends.add(dispatch + res.timings.duration);
    if (mix && users[j].n >= 25) {
      recordRead(res, users[j].firm);
      return;
    }
    attempts.add(1);

    const success = res.status === 200 && !!res.json('journalId');
    ok.add(success ? 1 : 0);
    post.add(res.timings.duration);
    for (const [s, metric] of stats) if (s === res.status) metric.add(1);
  });
  if (!mix) http.batch(users.map(readRequest)).forEach((r, j) => recordRead(r, users[j].firm));
}
export default function (start) {
  const ids = Array.from(
    { length: group },
    (_, i) => __VU - 1 + i * Math.ceil(count / group),
  ).filter((i) => i < count);
  const sessions = http
    .get('http://127.0.0.1:3120/profiles/' + ids.join(','), { redirects: 0 })
    .json();
  const users = sessions.map((r, i) => prepare(ids[i], r));
  const wait = (when) => {
    const ms = when - Date.now();
    if (ms > 0) sleep(ms / 1000);
  };
  if (paced) {
    for (const u of users) {
      wait(start + u.n * 300);
      wave([u]);
    }
  } else {
    if (__ENV.PRIME_HTTP === 'yes') {
      const launch = http.get('http://127.0.0.1:3120/wait/' + stage + '/' + __VU, {
        redirects: 0,
        timeout: '105s',
      });
      start = parseInt(launch.body, 10);
      if (launch.status !== 200 || !Number.isSafeInteger(start) || start <= Date.now())
        throw Error('No valid launch signal');
      // Only establish keep-alive connections. No tokens, policies or financial work.
      // A signed-in user normally has a live socket before clicking Post.
      // Stagger only the preflight, keeping the 4 s limit, full request
      // count and deadline. All business requests still start together.
      const prepareAt =
        __ENV.PREPARE_CONNECTIONS === 'yes' ? start - 15000 + (__VU - 1) * 375 : start - 4500;
      wait(prepareAt);
      const checks = http.batch(
        users.map((u) => ({
          method: 'GET',
          url: u.addr + '/health/live',
          params: { redirects: 0, timeout: '4s' },
        })),
      );
      for (const res of checks) {
        primed.add(1);
        primeErrors.add(res.status !== 200 || Date.now() >= start ? 1 : 0);
      }
    }
    wait(start);
    wave(users);
  }
  const { n, addr, firm, headers } = users[0];
  if (n === 0) {
    const no = http.get(addr + '/accounting/journal-workflows/direct', {
      headers: { ...headers, 'x-tenant-id': firm.other, 'x-company-id': firm.otherCompany },
      redirects: 0,
    });
    denied.add(no.status === 403 ? 1 : 0);
    isolation.add(no.status);
  }
}
export function handleSummary(data) {
  const m = data.metrics;
  const value = (name, k = 'count') => (m[name] ? m[name].values[k] : 0);
  const statuses = {};
  for (const [s] of stats) if (value('status_' + s)) statuses[s] = value('status_' + s);
  return {
    stdout: JSON.stringify({
      primed: value('primed'),
      primeErrors: value('prime_errors'),
      success: value('balanced_response'),
      denied: value('scope_denied'),
      readErrors: value('bad_lookup'),
      attempts: value('submissions'),
      reads: value('reads'),
      scopeStatus: value('denial_status'),
      statuses,
      firstStart: value('starts', 'min'),
      lastStart: value('starts', 'max'),
      firstEnd: value('ends', 'min'),
      lastEnd: value('ends', 'max'),
      postP95: Math.ceil(value('post_ms', 'p(95)')),
      readP95: Math.ceil(value('read_ms', 'p(95)')),
      postMax: Math.ceil(value('post_ms', 'max')),
      duration: Math.ceil(data.state.testRunDurationMs),
    }),
  };
}
