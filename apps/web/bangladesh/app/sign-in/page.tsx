import { SignIn } from '@/features/auth/sign-in';
import { checkLocal } from '../backend';
export default async function Login() {
  await checkLocal();
  return <SignIn returnTo="/workspace" expired={false} />;
}
