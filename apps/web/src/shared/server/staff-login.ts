import 'server-only';
import { z } from 'zod';
import { webSettings } from './settings';

const handle = /^[a-z0-9][a-z0-9._+-]{0,63}$/;
function primaryDomain() {
  const domain = process.env.ERP_WEB_USERNAME_DOMAIN?.trim();
  if (domain) return domain.toLowerCase();
  return webSettings().synthetic ? 'workspace.example.invalid' : '';
}

// External domains keep their domain in the username to disambiguate staff with the same name.
export function usernameFor(address: string | null) {
  if (!address) return null;
  const email = address.toLowerCase();
  const [name, domain] = email.split('@');
  if (!name || !handle.test(name) || !domain) return email;
  return domain === primaryDomain() ? name : name + '/' + domain;
}

export function resolveLogin(input: string) {
  const login = input.trim().toLowerCase();
  if (z.email().safeParse(login).success) return login;
  const [name, domain = primaryDomain(), ...extra] = login.split('/');
  if (!name || !handle.test(name) || !domain || extra.length) return null;
  const address = name + '@' + domain;
  return z.email().safeParse(address).success ? address : null;
}
