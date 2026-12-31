import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Native staging uses the shared Auth and ERP transport. The local BD
// walkthrough has a separate Next build and never sets this marker.
const privateBangladesh = process.env.ERP_PRIVATE_STAGING === 'BD';
export default {
  env: {
    NEXT_PUBLIC_WORKSPACE_EDITION: privateBangladesh ? 'BD' : 'MY',
    NEXT_PUBLIC_PRIVATE_BD: privateBangladesh ? '1' : '0',
  },
  output: 'standalone',
  agentRules: false,
  outputFileTracingRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'),
  transpilePackages: ['@erp/ui'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Cache-Control', value: 'private, no-store' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};
