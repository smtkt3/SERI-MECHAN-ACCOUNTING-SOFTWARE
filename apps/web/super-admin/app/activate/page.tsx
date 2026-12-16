import { Auth } from '../auth';
import { connection as requestConnection } from 'next/server';
import { connection } from '../api/control/connection';
export default async function Activate() {
  await requestConnection();
  const profile = connection();
  return <Auth activate signIn={profile.signIn} rehearsal={profile.rehearsal} />;
}
