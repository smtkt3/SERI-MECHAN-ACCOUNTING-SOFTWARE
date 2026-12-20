// Compile these visual and link changes in the three rehearsal images only.
import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const portal = process.argv[2];
assert.ok(['web', 'super-admin', 'bangladesh'].includes(portal));
const root = 'apps/web/' + (portal === 'web' ? 'src' : portal) + '/app/';
function replace(file, text, replacement) {
  const src = readFileSync(root + file, 'utf8');
  assert.ok(src.includes(text), 'Missing staging marker in ' + file);
  writeFileSync(root + file, src.replaceAll(text, replacement));
}
replace(
  'layout.tsx',
  '<body>',
  `<body><div role="note" style={{position:'fixed',bottom:0,left:'50%',transform:'translateX(-50%)',pointerEvents:'none',background:'#703c00',color:'white',font:'600 11px system-ui',borderRadius:'5px 5px 0 0',padding:'2px 10px',zIndex:9999}}>Private test · ${portal === 'web' ? 'MY' : portal === 'bangladesh' ? 'BD' : 'Super Admin'} · Synthetic data only</div>`,
);
if (portal !== 'super-admin') {
  mkdirSync(root + 'api/private-mail', { recursive: true });
  copyFileSync('private-hook.ts', root + 'api/private-mail/route.ts');
}
if (portal === 'super-admin') {
  const url = 'https://my-staging.seritrip.com/sign-in';
  replace('utils.ts', 'https://localhost:54877/sign-in', url);
  replace('api/control/connection.ts', 'https://localhost:54877/sign-in', url);
  replace('editor.tsx', '(data.delivery?.signIn ?? accountingSignIn)', 'accountingSignIn');
  replace('page.tsx', 'setSignIn(d.delivery?.signIn);', "setSignIn('" + url + "');");
  replace('auth.tsx', 'Private local installation', 'Private test installation');
}
