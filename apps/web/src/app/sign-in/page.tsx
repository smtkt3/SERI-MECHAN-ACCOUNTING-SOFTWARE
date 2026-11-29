import { safeReturn } from '@/shared/server/http';
import { SignIn } from '@/features/auth/sign-in';
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string; expired?: string }>;
}) {
  const { returnTo, expired } = await searchParams;
  return <SignIn returnTo={safeReturn(returnTo)} expired={expired === '1'} />;
}
