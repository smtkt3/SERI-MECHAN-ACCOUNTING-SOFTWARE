import { transactionAssured } from '@erp/contracts';
import { workspaceAssuranceSatisfied, type WorkspaceScope } from '../../entities/workspace';

// Private records still require step-up unless their server has explicitly
// bound the local test installation to the password-only policy.
export function commandAssured(
  { generation, caps }: Pick<WorkspaceScope, 'generation' | 'caps'>,
  protectedAction = false,
) {
  if (generation.startsWith('records.'))
    return transactionAssured(caps.mfaLevel, caps.authenticator);
  return !protectedAction || workspaceAssuranceSatisfied(caps);
}
