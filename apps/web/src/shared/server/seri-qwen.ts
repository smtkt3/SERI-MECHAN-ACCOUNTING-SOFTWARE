import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { platform } from 'node:os';
import { z } from 'zod';
import {
  actionTopics,
  options,
  topicPrompt,
  turnSchema,
  type Suggestion,
} from '../seri-conversation';
let active: { key: string; task: Promise<Suggestion | null> } | undefined;
export async function infer(
  raw: unknown,
  portal: 'MY' | 'BD' | 'ADMIN',
  signal?: AbortSignal,
): Promise<Suggestion | null> {
  const turn = turnSchema.safeParse(raw);
  if (!turn.success || signal?.aborted) return null;
  const key = JSON.stringify([portal, turn.data]);
  if (active && active.key !== key) return null;
  if (!active) {
    const task: Promise<Suggestion | null> = requestTopic(turn.data, portal).finally(() => {
      if (active?.task === task) active = undefined;
    });
    active = { key, task };
  }
  const result = await active.task;
  return signal?.aborted ? null : result;
}
// Windows-built bundles also run in the MY Linux container. Keep each private
// key paired with its fixed local endpoint before entering the request path.
function localModel(portal: 'MY' | 'BD' | 'ADMIN') {
  const routes = new Map<string, { keyFile: string; endpoint: string }>([
    [
      'linux/MY',
      {
        keyFile: '/run/secrets/seri-qwen.key',
        endpoint: 'http://host.docker.internal:4891/completion',
      },
    ],
  ]);
  const home = process.env.LOCALAPPDATA;
  if (home) {
    const desktop = {
      keyFile: join(home, 'Seri Mechan Accounting', 'Qwen-local', 'inference.key'),
      endpoint: 'http://127.0.0.1:4891/completion',
    };
    for (const edition of ['MY', 'BD', 'ADMIN']) routes.set('win32/' + edition, desktop);
  }
  return routes.get([platform(), portal].join('/'));
}

async function requestTopic(
  input: Parameters<typeof topicPrompt>[0],
  portal: 'MY' | 'BD' | 'ADMIN',
): Promise<Suggestion | null> {
  const location = localModel(portal);
  if (!location) return null;

  const start = Date.now();
  try {
    // Credentials are mounted externally and must never enter the build trace.
    const key = await readFile(/* turbopackIgnore: true */ location.keyFile, 'utf8');
    if (!/^[A-F0-9]{64}$/.test(key)) return null;
    const timeout = AbortSignal.timeout(2400);
    const response = await fetch(location.endpoint, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: timeout,
      headers: { authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(topicPrompt(input, portal === 'ADMIN')),
    });
    if (!response.ok) return null;
    const { content: topic } = z
      .object({ content: z.string().max(30), stopped_limit: z.literal(false).optional() })
      .parse(await response.json());
    const allowed: readonly string[] =
      portal !== 'ADMIN' && input.previous === 'actionCentre'
        ? actionTopics
        : options(portal === 'ADMIN');
    return allowed.includes(topic) ? { topic, ms: Date.now() - start } : null;
  } catch {
    return null;
  }
}
