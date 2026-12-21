import { callStore } from './mail-client.mjs';
try {
  const result = await callStore(process.env.ARCHIVE_COUNTRY, { op: 'ready' });
  if (!result.ok) process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
