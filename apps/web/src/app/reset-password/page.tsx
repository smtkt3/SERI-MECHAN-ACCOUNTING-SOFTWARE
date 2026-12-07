import { ResetPassword } from '@/features/auth/reset-password';
import { passwordMinimumLength } from '@/shared/server/settings';

export const dynamic = 'force-dynamic';

export default function Page() {
  return <ResetPassword minimumLength={passwordMinimumLength()} />;
}
