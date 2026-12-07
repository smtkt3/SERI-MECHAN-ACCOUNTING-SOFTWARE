import { parseSabreConnection, parseSabreEnsBinding, type AppEnvConfig } from '@erp/config';
import { iurFeedSchema } from '@erp/contracts';

export function exceptionProviderScope(raw: AppEnvConfig) {
  const parsed = parseSabreConnection(raw);
  const ens = parseSabreEnsBinding(raw);
  const connection = parsed.state === 'configured' ? parsed.connection : undefined;
  const feed = raw.SABRE_IUR_FEED
    ? iurFeedSchema.parse(JSON.parse(raw.SABRE_IUR_FEED) as unknown)
    : undefined;

  return {
    sabre: connection
      ? {
          connectionId: connection.SABRE_CONNECTION_ID,
          companyId: connection.SABRE_COMPANY_ID,
          branchId: connection.SABRE_BRANCH_ID ?? null,
          pcc: connection.SABRE_AUTH_PCC,
          ensAssignedSubject: ens?.actor ?? null,
          environment: connection.SABRE_ENVIRONMENT,
          ensSubscriptionId:
            connection.SABRE_REST_AUTH_MODE === 'DISABLED' ? null : (ens?.subscriptionId ?? null),
        }
      : null,
    iur: feed
      ? {
          tenantId: feed.tenantId,
          actorSubject: feed.actorSubject,
          companyId: feed.companyId,
          environment: feed.environment,
          pcc: feed.pcc,
        }
      : null,
  };
}
