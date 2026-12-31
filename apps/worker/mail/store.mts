import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { z } from 'zod';
import type { MailCommand, MailParty } from '@erp/contracts';
export interface Owner {
  subject: string;
  tenant: string;
  company: string;
}
export type Request = Owner & { branch?: string; time: number; command: MailCommand };
export const config = z.object({
  portal: z.enum(['MY', 'BD']),
  key: z.string().regex(/^[0-9a-f]{64}$/),
  storage: z.string().regex(/^[0-9a-f]{64}$/),
  password: z.string().min(32),
});
export type Config = z.infer<typeof config>;
export interface Access {
  id: string;
  zone: string;
  currency: string;
  company: string;
  admin: boolean;
  master: boolean;
  ticket: boolean;
  cost: boolean;
  ledger: boolean;
  payroll: boolean;
}
export interface Alert {
  id: string;
  party: string;
  days: number;
  open: boolean;
  paid: boolean;
  amount: string;
  number: string;
  date: string;
}
export class Store {
  client: Client;
  cfg: Config;
  constructor(cfg: Config) {
    this.cfg = cfg;
    const b = cfg.portal === 'BD';
    this.client = new Client({
      user: 'erp_mail_box',
      password: cfg.password,
      host: '127.0.0.1',
      port: b ? 54886 : 54899,
      ssl: false,
      database: b ? 'seri_bd_development' : 'erp_phase07_browser',
      connectionTimeoutMillis: 4000,
      query_timeout: 16000,
      statement_timeout: 13000,
      application_name: 'local-mail-worker',
    });
  }
  key(lane: string) {
    return Buffer.from(['input', 'reply'].includes(lane) ? this.cfg.key : this.cfg.storage, 'hex');
  }
  seal(lane: string, id: string, value: unknown) {
    const iv = randomBytes(12),
      c = createCipheriv('aes-256-gcm', this.key(lane), iv);
    c.setAAD(Buffer.from(this.cfg.portal + ':' + lane + ':' + id));
    return Buffer.concat([iv, c.update(JSON.stringify(value)), c.final(), c.getAuthTag()]).toString(
      'base64',
    );
  }
  open(lane: string, id: string, value: string): unknown {
    const b = Buffer.from(value, 'base64'),
      d = createDecipheriv('aes-256-gcm', this.key(lane), b.subarray(0, 12));
    d.setAAD(Buffer.from(this.cfg.portal + ':' + lane + ':' + id));
    d.setAuthTag(b.subarray(-16));
    return JSON.parse(
      Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8'),
    ) as unknown;
  }
  async bus<T>(op: string, id?: string, value?: unknown): Promise<T> {
    if (value !== undefined && !id) throw Error('Missing message key');
    const res = await this.client.query<{ v: T }>(
      'SELECT integration.mail_bus($1,$2::uuid,$3) AS v',
      [op, id ?? null, value === undefined || !id ? null : this.seal(op, id, value)],
    );
    if (!res.rows[0]) throw Error('Mail operation returned no result');
    return res.rows[0].v;
  }
  async get<T>(op: string, id: string) {
    const str = await this.bus<string | null>(op, id);
    return str ? (this.open(op, id, str) as T) : undefined;
  }
  async read<T>(owner: Owner, mode: string, to = '2000-01-01', ref?: string, from = to) {
    const res = await this.client.query<{ v: T }>(
      'SELECT integration.mail_report($1::uuid,$2::uuid,$3,$4,$5::uuid,$6::date,$7::date) AS v',
      [owner.tenant, owner.company, owner.subject, mode, ref ?? null, from, to],
    );
    if (!res.rows[0]) throw Error('Mail operation returned no result');
    return res.rows[0].v;
  }
  access(o: Owner) {
    return this.read<Access>(o, 'access');
  }
  parties(o: Owner, date: string) {
    return this.read<MailParty[]>(o, 'parties', date);
  }
  alerts(o: Owner, date: string) {
    return this.read<Alert[]>(o, 'alerts', date);
  }
  async transaction<T>(fn: () => Promise<T>) {
    await this.client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    try {
      const res = await fn();
      await this.client.query('COMMIT');
      return res;
    } catch (error) {
      await this.client.query('ROLLBACK');
      throw error;
    }
  }
}
