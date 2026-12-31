import 'server-only';
import { Client } from 'pg';
import { z } from 'zod';
import { deskResult, type DeskRequest } from '../../desk-contract';

// ADR-056. Only the Desktop launcher sets these two credentials. Neither a
// request header nor an operator can supply a connection string or actor ID.
export async function countrySupport(subject: string, request: DeskRequest) {
  const isBD = request.country === 'BD';
  const password = isBD ? process.env.SERI_SUPPORT_BD : process.env.SERI_SUPPORT_MY;
  if (
    process.env.PLATFORM_SUBSCRIBER_SITE !== 'http://127.0.0.1:54877' ||
    process.env.PLATFORM_TEST_PROFILE === '1' ||
    !password ||
    !/^[a-f0-9]{64}$/.test(password)
  )
    return { connected: false } as const;
  const operator = z.uuid().parse(subject);
  const client = new Client({
    host: '127.0.0.1',
    port: isBD ? 54886 : 54899,
    database: isBD ? 'seri_bd_development' : 'erp_phase07_browser',
    user: 'erp_local_support',
    password,
    ssl: false,
    connectionTimeoutMillis: 3500,
    statement_timeout: 4000,
    query_timeout: 5500,
    application_name: 'seri_local_support',
  });
  const connection = { lost: false };
  client.on('error', () => {
    connection.lost = true;
  });
  try {
    await client.connect();
    const { rows } = await client.query<{ result: unknown }>(
      'SELECT business.local_support($1::uuid,$2::jsonb) AS result',
      [operator, JSON.stringify(request.command)],
    );
    if (connection.lost) throw Error('Support connection closed');
    if (rows[0]?.result === false || rows[0]?.result === null) return null;
    return deskResult.parse(rows[0]?.result);
  } finally {
    await client.end().catch(() => undefined);
  }
}
