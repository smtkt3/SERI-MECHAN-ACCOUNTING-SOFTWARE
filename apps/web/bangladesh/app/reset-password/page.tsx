import { ResetPassword } from '@/features/auth/reset-password';
import { passwordMinimumLength } from '@/shared/server/settings';
import { checkLocal } from '../backend';
export default async function PasswordScreen() {
  await checkLocal();
  return <ResetPassword minimumLength={passwordMinimumLength()} />;
}
