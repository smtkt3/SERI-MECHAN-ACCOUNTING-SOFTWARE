import 'server-only';
import { z } from 'zod';
import { webSettings } from './settings';

const handle = /^[a-z0-9][a-z0-9._+-]{0,63}$/;
function primaryDomain() {
  const domain = process.env.ERP_WEB_USERNAME_DOMAIN?.trim();
  if (domain) return domain.toLowerCase();
  return webSettings().synthetic ? 'workspace.example.invalid' : '';
}

function hqAdminEmail() {
  const email = process.env.ERP_WEB_HQ_ADMIN_EMAIL?.trim().toLowerCase();
  return email && z.email().safeParse(email).success ? email : undefined;
}

// External domains keep their domain in the username to disambiguate staff with the same name.
export function usernameFor(address: string | null) {
  if (!address) return null;
  const email = address.toLowerCase();
  const adminEmail = hqAdminEmail();
  if (email === adminEmail) return 'hq-admin';
  const [name, domain] = email.split('@');
  if (!name || !handle.test(name) || !domain) return email;
  if (name === 'hq-admin' && adminEmail) return name + '/' + domain;
  return domain === primaryDomain() ? name : name + '/' + domain;
}

export function resolveLogin(input: string) {
  const login = input.trim().toLowerCase();
  if (z.email().safeParse(login).success) return login;
  if (login === 'hq-admin' && process.env.ERP_WEB_HQ_ADMIN_EMAIL) return hqAdminEmail() ?? null;
  const [name, domain = primaryDomain(), ...extra] = login.split('/');
  if (!name || !handle.test(name) || !domain || extra.length) return null;
  const address = name + '@' + domain;
  return z.email().safeParse(address).success ? address : null;
}
