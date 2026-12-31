// ADR-073. Render into an isolated release directory. Only non-secret metadata
// belongs here. Runtime secrets must be supplied through the provider.
import { stagingProject, stagingSite } from './profile.mjs';
export function renderPrivateConfig({
  kind,
  account,
  project,
  issuer,
  audience,
  digest,
  tenant,
  company,
  myProject,
}) {
  const origin = stagingSite(kind);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (
    !['MY', 'BD', 'ADMIN'].includes(kind) ||
    !origin ||
    !stagingProject(project) ||
    !stagingProject(myProject) ||
    !/^[0-9a-f]{32}$/.test(account) ||
    !/^[0-9a-f]{64}$/.test(digest) ||
    !/^[0-9a-f]{64}$/.test(audience) ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
    (kind === 'BD'
      ? project === myProject || !uuid.test(tenant) || !uuid.test(company) || company === tenant
      : project !== myProject || tenant !== undefined || company !== undefined)
  )
    throw Error('Invalid private target.');
  const name = 'seritrip-' + kind.toLowerCase() + '-private';
  const reference = 'registry.cloudflare.com/' + account + '/' + name + '@sha256:' + digest;
  const vars = {
    ACCESS_ISSUER: issuer,
    ACCESS_AUDIENCE: audience,
    STAGING_PROJECT: project,
    NATIVE_SITE: kind,
    RELEASE: digest,
    ...(kind === 'BD' ? { ERP_PRIVATE_TENANT_ID: tenant, ERP_PRIVATE_COMPANY_ID: company } : {}),
  };
  const bindings = Object.entries(vars)
    .map(([k, v]) => k + ': bindings.text(' + JSON.stringify(v) + ')')
    .join(',\n');
  // No domain or route is created by deploying this configuration. Verify Access first.
  return `import { bindings, defineConfig, defineContainer, exports } from 'cf/config';
import * as entrypoint from './worker.mjs' with { type: 'cf-worker' };
const service = defineContainer({
 name: '${name}', schedulingPolicy:'durable-object',
 images: {base:{reference:'${reference}'}}, observability: {enabled:false}
});
export default defineConfig({
 worker:{
   name:'${name}', entrypoint, compatibilityDate:'2026-12-15',
   workersDev:false, previewUrls:false, domains:[], triggers:[],
   observability:{enabled:false},
   env:{
     ${bindings},
     PRIVATE_APP:bindings.durableObject({worker:'${name}', exportName:'NativeStaging'})
   },
   exports:{NativeStaging:exports.durableObject({storage:'sqlite',container:service})}
 },
 containers:[service]
});
`;
}
