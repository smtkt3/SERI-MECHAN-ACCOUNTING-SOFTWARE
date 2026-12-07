import { z } from 'zod';
import type { AppEnvConfig } from './env.schema';

const aliases = z.record(
  z.string().regex(/^[0-9A-Z]{6}(?:[1-9A-Z*]|[0-9A-Z]{4})?$/),
  z.string().regex(/^[A-Z0-9][A-Z0-9._-]{0,39}$/),
);

export function parseSabreEnsBinding(env: AppEnvConfig) {
  const actor = env.SABRE_ENS_ACTOR_SUBJECT?.toLowerCase();
  const subscriberPcc = env.SABRE_ENS_SUBSCRIBER_PCC;
  const subscriptionId = env.SABRE_ENS_SUBSCRIPTION_ID?.toLowerCase();
  const rawAliases = env.SABRE_ENS_PARTY_CODE_MAP;
  if (!actor && !subscriberPcc && !subscriptionId && !rawAliases) return null;
  if (!actor || !subscriberPcc || !subscriptionId)
    throw new Error('Sabre ENS requires the relay actor, subscriber PCC and subscription ID.');
  try {
    return {
      actor,
      subscriberPcc,
      subscriptionId,
      aliases: aliases.parse(rawAliases ? JSON.parse(rawAliases) : {}),
    };
  } catch {
    throw new Error('Invalid SABRE_ENS_PARTY_CODE_MAP');
  }
}
