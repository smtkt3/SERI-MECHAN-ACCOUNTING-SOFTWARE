import path from 'node:path';
export default {
  transpilePackages: ['@erp/ui'],
  webpack(config) {
    // The walkthrough and company records use the same workspace components.
    config.resolve.alias['bd-record-switch$'] = path.resolve(process.cwd(), 'records/switch.tsx');
    config.resolve.alias['@/shared/api$'] = path.resolve(process.cwd(), 'ui-test/transport.ts');
    config.module.rules.push({
      test: /\.tsx?$/,
      include: path.resolve(process.cwd(), '../src'),
      enforce: 'pre',
      use: [path.resolve(process.cwd(), 'localize.cjs')],
    });
    return config;
  },
  poweredByHeader: false,
  outputFileTracingRoot: path.resolve(process.cwd(), '../../..'),
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Cache-Control', value: 'private, no-store' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          {
            key: 'Content-Security-Policy',
            value:
              "default-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
          },
        ],
      },
    ];
  },
};
