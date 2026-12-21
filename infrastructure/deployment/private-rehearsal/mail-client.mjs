import { request } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
export const digest = (s) => createHash('sha256').update(s).digest('hex');
export function dispatchId() {
  const b = randomBytes(16);
  b.writeUIntBE(Date.now(), 0, 6);
  b[6] = (b[6] & 15) | 112;
  b[8] = (b[8] & 63) | 128;
  return b
    .toString('hex')
    .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}
export function callStore(country, payload) {
  if (!['MY', 'BD'].includes(country)) throw Error('Invalid archive');
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath:
          process.env.ARCHIVE_COUNTRY === country
            ? '/home/erp/mail.sock'
            : '/ipc/' + country + '/mail.sock',
        path: '/mail',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(5500),
      },
      (res) => {
        const parts = [];
        res.on('error', reject);
        res.on('data', (c) => parts.push(c));
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) throw Error('Unavailable');
            resolve(JSON.parse(Buffer.concat(parts).toString()));
          } catch {
            reject(Error('Mail archive unavailable'));
          }
        });
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(payload));
  });
}
export function receipt(status, id, details = {}) {
  return { status, key: digest(status + '/' + id), at: new Date().toISOString(), ...details };
}
export function mailHistory(call = callStore) {
  const sites = ['MY', 'BD'];
  const one = (site, input) => call(site === 'BD' ? 'BD' : 'MY', input);
  const both = (input) => Promise.all(sites.map((s) => call(s, input)));
  return {
    notification(site, payload) {
      if (!sites.includes(site) || !['notifications', 'settle'].includes(payload.op))
        throw Error('Country notification scope');
      return one(site, payload);
    },
    async startup() {
      await both({ op: 'recover' });
    },
    async begin(row, ref, provider) {
      const initial = [
        receipt(row.state, row.id, {
          at: row.at,
          ...(provider ? { provider } : {}),
          ...(row.imported ? { reason: 'Recovered snapshot' } : {}),
        }),
      ];
      if (row.action) initial.push(receipt(row.action, row.id, { at: row.at }));
      return one(row.site, {
        op: 'begin',
        id: row.id,
        site: row.site,
        ref: digest(ref),
        company: row.company,
        subject: row.subject,
        kind: row.kind,
        initial,
        at: row.at,
        parent: row.parent,
      });
    },
    change(row, state, details) {
      return one(row.site, { op: 'append', id: row.id, event: receipt(state, row.id, details) });
    },
    async webhook(provider, status, at, svixId, reason, sourceId) {
      const event = receipt(status, svixId, { at, reason });
      const result = await both({ op: 'provider', provider, event, sourceId });
      return result.some((x) => x.ok);
    },
    async list(query = {}) {
      const pages = await Promise.all(
        (query.site ? [query.site === 'BD' ? 'BD' : 'MY'] : sites).map((s) =>
          call(s, { op: 'list', query }),
        ),
      );
      const counts = {};
      for (const p of pages)
        for (const [state, n] of Object.entries(p.counts)) counts[state] = (counts[state] ?? 0) + n;
      const rows = pages
        .flatMap((p) => p.events)
        .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
      const limit = query.limit ?? 50;
      return {
        counts,
        events: rows.slice(0, limit),
        more: rows.length > limit,
        storage: pages.map((p) => p.storage),
      };
    },
  };
}
