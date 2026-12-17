import { isBangladesh } from '../edition';
import 'server-only';
import { cookies } from 'next/headers';
import { webSettings } from './settings';

const name = isBangladesh ? 'erp-bd-ui-walkthrough' : 'erp-client-walkthrough';
export async function clientDemoActive() {
  return (await cookies()).get(name)?.value === 'sample';
}
export async function setClientDemo(active: boolean) {
  (await cookies()).set(name, active ? 'sample' : '', {
    path: '/client-demo',
    sameSite: 'strict',
    secure: webSettings().secure,
    httpOnly: true,
    maxAge: active ? 7200 : 0,
  });
}
