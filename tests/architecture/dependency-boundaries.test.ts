import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../..');

interface PackageManifest {
  name: string;
  files?: string[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function readPackageManifest(filePath: string): PackageManifest {
  return JSON.parse(readFileSync(filePath, 'utf8')) as PackageManifest;
}

function collectFilesRecursive(dirPath: string, suffix: string): string[] {
  if (!existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath, suffix));
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      results.push(fullPath);
    }
  }
  return results;
}

// Each guard examines the same immutable test-run snapshot. Reuse the parsed trees
// so the module, SQL caller and ledger checks do not repeatedly read the API.
const sourceFiles = new Map<string, ts.SourceFile>();
function readSource(filePath: string): ts.SourceFile {
  const cached = sourceFiles.get(filePath);
  if (cached) return cached;
  const source = ts.createSourceFile(
    filePath,
    readFileSync(filePath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  sourceFiles.set(filePath, source);
  return source;
}

/**
 * Extracts every static import, re-export, dynamic import(), and require()
 * module specifier using the official TypeScript compiler AST (MED-04).
 */
function extractAstModuleSpecifiers(filePath: string): string[] {
  const sourceFile = readSource(filePath);
  const specifiers: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      if (firstArg && ts.isStringLiteral(firstArg)) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const isRequireCall =
          ts.isIdentifier(node.expression) && node.expression.text === 'require';
        if (isDynamicImport || isRequireCall) {
          specifiers.push(firstArg.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return specifiers;
}

function resolveRelativeTargetSegments(fromFile: string, specifier: string): string[] | null {
  if (!specifier.startsWith('.')) {
    return null;
  }
  const resolved = normalize(resolve(dirname(fromFile), specifier));
  const relToRoot = relative(REPO_ROOT, resolved).replace(/\\/g, '/');
  return relToRoot.split('/').filter((segment) => segment.length > 0);
}

function loadWorkspacePackages(): Map<string, { dir: string; manifest: PackageManifest }> {
  const packages = new Map<string, { dir: string; manifest: PackageManifest }>();
  for (const parent of ['apps', 'packages']) {
    const parentDir = join(REPO_ROOT, parent);
    if (!existsSync(parentDir)) {
      continue;
    }
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const manifestPath = join(parentDir, entry.name, 'package.json');
      if (!existsSync(manifestPath)) {
        continue;
      }
      const manifest = readPackageManifest(manifestPath);
      packages.set(manifest.name, {
        dir: join(parentDir, entry.name),
        manifest,
      });
    }
  }
  return packages;
}

function matchesPackagePrefix(specifier: string, forbidden: readonly string[]): boolean {
  return forbidden.some((pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`));
}

describe('Enterprise Architecture & Governance Guardrails (AST Enforced)', () => {
  it('enforces an acyclic workspace dependency graph with strict layer direction', () => {
    const packages = loadWorkspacePackages();
    expect(packages.size).toBeGreaterThanOrEqual(6);

    const allowedInternalDeps: Record<string, readonly string[]> = {
      '@erp/config': [],
      '@erp/contracts': [],
      '@erp/financial-math': [],
      '@erp/ui': [],
      '@erp/web': ['@erp/contracts', '@erp/financial-math', '@erp/ui'],
      '@erp/accounting-engine': ['@erp/financial-math'],
      '@erp/permissions': ['@erp/contracts'],
      '@erp/database': ['@erp/config', '@erp/contracts'],
      '@erp/observability': ['@erp/config', '@erp/contracts'],
      '@erp/api': [
        '@erp/accounting-engine',
        '@erp/config',
        '@erp/contracts',
        '@erp/database',
        '@erp/financial-math',
        '@erp/observability',
        '@erp/permissions',
      ],
      '@erp/worker': [
        '@erp/config',
        '@erp/contracts',
        '@erp/database',
        '@erp/financial-math',
        '@erp/observability',
        '@erp/permissions',
      ],
    };

    for (const [pkgName, { manifest }] of packages) {
      const internalDeps = Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
      }).filter((dep) => dep.startsWith('@erp/'));

      const allowed = allowedInternalDeps[pkgName];
      expect(
        allowed,
        `Unexpected workspace package without architecture rule: ${pkgName}`,
      ).toBeDefined();
      for (const dep of internalDeps) {
        expect(allowed, `Forbidden dependency direction: ${pkgName} -> ${dep}`).toContain(dep);
      }
    }

    // Cycle detection via DFS
    const visiting = new Set<string>();
    const visited = new Set<string>();

    const visit = (pkgName: string): void => {
      if (visited.has(pkgName)) {
        return;
      }
      expect(visiting.has(pkgName), `Circular dependency detected involving ${pkgName}`).toBe(
        false,
      );
      visiting.add(pkgName);
      const pkg = packages.get(pkgName);
      if (pkg) {
        const deps = Object.keys({
          ...pkg.manifest.dependencies,
          ...pkg.manifest.devDependencies,
          ...pkg.manifest.optionalDependencies,
        }).filter((dep) => dep.startsWith('@erp/'));
        for (const dep of deps) {
          visit(dep);
        }
      }
      visiting.delete(pkgName);
      visited.add(pkgName);
    };

    for (const pkgName of packages.keys()) {
      visit(pkgName);
    }
  });

  it('enforces Clean Architecture / DDD layer boundaries inside apps/api/src/modules via TypeScript AST', () => {
    const modulesRoot = join(REPO_ROOT, 'apps', 'api', 'src', 'modules');
    const moduleDirs = readdirSync(modulesRoot, { withFileTypes: true }).filter((d) =>
      d.isDirectory(),
    );
    expect(moduleDirs.length).toBeGreaterThan(0);

    const forbiddenDomainPackages = [
      '@nestjs',
      'fastify',
      '@fastify',
      '@prisma',
      'pg',
      '@supabase',
      'ioredis',
      'bullmq',
    ];
    const forbiddenApplicationPackages = ['fastify', '@fastify', '@prisma', 'pg'];
    const forbiddenPresentationPackages = ['@prisma', 'pg', 'ioredis', 'bullmq'];

    for (const mod of moduleDirs) {
      const moduleName = mod.name;
      const modRoot = join(modulesRoot, moduleName);
      const allModuleFiles = collectFilesRecursive(modRoot, '.ts');

      for (const file of allModuleFiles) {
        const relInsideMod = relative(modRoot, file).replace(/\\/g, '/');
        const relSegments = relInsideMod.split('/');
        // Supports both flat module layout (`<module>/<layer>/...`) and vertical slices (`<module>/<slice>/<layer>/...`)
        const layer =
          relSegments.find((seg) =>
            ['domain', 'application', 'infrastructure', 'presentation'].includes(seg),
          ) ?? relSegments[0];
        const specifiers = extractAstModuleSpecifiers(file);

        for (const specifier of specifiers) {
          const targetSegments = resolveRelativeTargetSegments(file, specifier);

          // Cross-module internal encapsulation: modules/A cannot reach into modules/B/<layer>
          if (targetSegments) {
            const modulesIdx = targetSegments.indexOf('modules');
            if (modulesIdx >= 0) {
              const targetModule = targetSegments[modulesIdx + 1];
              const targetLayer = targetSegments[modulesIdx + 2];
              if (targetModule && targetModule !== moduleName) {
                expect(
                  ['domain', 'application', 'infrastructure', 'presentation'].includes(
                    targetLayer ?? '',
                  ),
                  `Cross-module encapsulation violation in ${file}: cannot import internal layer "${specifier}" of module "${targetModule}"`,
                ).toBe(false);
              }
            }
          }

          if (layer === 'domain') {
            expect(
              matchesPackagePrefix(specifier, forbiddenDomainPackages),
              `Domain purity violation in ${file}: forbidden package import "${specifier}"`,
            ).toBe(false);

            if (targetSegments) {
              const forbiddenLayers = ['application', 'infrastructure', 'presentation'];
              const hitsOuterLayer = targetSegments.some((seg) => forbiddenLayers.includes(seg));
              expect(
                hitsOuterLayer,
                `Domain layer violation in ${file}: cannot depend on outer layer via "${specifier}"`,
              ).toBe(false);
            }
          }

          if (layer === 'application') {
            expect(
              matchesPackagePrefix(specifier, forbiddenApplicationPackages),
              `Application boundary violation in ${file}: forbidden package import "${specifier}"`,
            ).toBe(false);

            if (targetSegments) {
              expect(
                targetSegments.includes('presentation'),
                `Application layer violation in ${file}: cannot import presentation layer via "${specifier}"`,
              ).toBe(false);
            }
          }

          if (layer === 'infrastructure' && targetSegments) {
            expect(
              targetSegments.includes('presentation'),
              `Infrastructure layer violation in ${file}: cannot import presentation layer via "${specifier}"`,
            ).toBe(false);
          }

          if (layer === 'presentation') {
            expect(
              matchesPackagePrefix(specifier, forbiddenPresentationPackages),
              `Presentation boundary violation in ${file}: forbidden persistence/queue import "${specifier}"`,
            ).toBe(false);

            if (targetSegments) {
              expect(
                targetSegments.includes('infrastructure'),
                `Presentation layer violation in ${file}: cannot bypass application layer to import infrastructure via "${specifier}"`,
              ).toBe(false);
            }
          }
        }
      }
    }
  });

  it('enforces Fastify HTTP adapter and prohibits Express across the monorepo', () => {
    const packages = loadWorkspacePackages();
    const apiManifest = packages.get('@erp/api')?.manifest;
    expect(apiManifest?.dependencies?.['@nestjs/platform-fastify']).toBeDefined();
    expect(apiManifest?.dependencies?.fastify).toBeDefined();

    for (const [pkgName, { manifest }] of packages) {
      const allDeps = {
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
      };
      expect(
        allDeps['@nestjs/platform-express'],
        `Forbidden Express adapter found in ${pkgName}`,
      ).toBeUndefined();
      expect(allDeps.express, `Forbidden express dependency found in ${pkgName}`).toBeUndefined();
    }
  });

  it('prohibits pre-release (alpha/beta/rc) or floating "latest" dependency versions', () => {
    const manifests: { label: string; manifest: PackageManifest }[] = [
      { label: 'root', manifest: readPackageManifest(join(REPO_ROOT, 'package.json')) },
    ];
    for (const [pkgName, { manifest }] of loadWorkspacePackages()) {
      manifests.push({ label: pkgName, manifest });
    }

    const prohibitedPattern = /(alpha|beta|rc|canary|next|latest|\*)/i;

    for (const { label, manifest } of manifests) {
      const allDeps = {
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
      };
      for (const [depName, version] of Object.entries(allDeps)) {
        if (version === 'workspace:*') {
          continue;
        }
        expect(
          prohibitedPattern.test(version),
          `Prohibited unpinned or pre-release dependency in ${label}: ${depName}@${version}`,
        ).toBe(false);
      }
    }
  });

  it('declares explicit "files" allowlists on every workspace package for clean production deployments (HIGH-02)', () => {
    for (const [pkgName, { manifest }] of loadWorkspacePackages()) {
      if (pkgName === '@erp/web') {
        expect(manifest.files).toEqual(['.next/standalone', '.next/static']);
        const dockerfile = readFileSync(
          join(REPO_ROOT, 'infrastructure/docker/web.Dockerfile'),
          'utf8',
        );
        const runtime = dockerfile.split(/\bAS runtime\r?\n/)[1] ?? '';
        expect(runtime.split(/\r?\n/).filter((line) => line.startsWith('COPY '))).toEqual([
          'COPY --from=build --chown=erp:erp /repo/apps/web/.next/standalone ./',
          'COPY --from=build --chown=erp:erp /repo/apps/web/.next/static ./apps/web/.next/static',
        ]);
        expect(runtime).toContain('USER erp');
        continue;
      }
      expect(
        Array.isArray(manifest.files) && manifest.files.includes('dist'),
        `Workspace package ${pkgName} must declare "files": ["dist", ...] so pnpm deploy excludes src/ and tests/`,
      ).toBe(true);
    }
  });

  it('declares all 12 approved logical PostgreSQL schemas in Prisma schema.prisma (HIGH-05)', () => {
    const prismaSchemaPath = join(REPO_ROOT, 'packages', 'database', 'prisma', 'schema.prisma');
    expect(existsSync(prismaSchemaPath)).toBe(true);
    const schemaContent = readFileSync(prismaSchemaPath, 'utf8');

    const approvedSchemas = [
      'platform',
      'accounting',
      'travel',
      'airlines',
      'finance',
      'business',
      'assets',
      'compliance',
      'audit',
      'integration',
      'reporting',
      'config',
    ];

    for (const schemaName of approvedSchemas) {
      expect(
        schemaContent.includes(`"${schemaName}"`),
        `Approved logical PostgreSQL schema "${schemaName}" missing from schema.prisma`,
      ).toBe(true);
    }
  });

  it('keeps AGENTS.md and .agents/rules/*.md present and under Antigravity 24,000-byte per-file cap', () => {
    const agentsPath = join(REPO_ROOT, 'AGENTS.md');
    expect(existsSync(agentsPath)).toBe(true);
    expect(statSync(agentsPath).size).toBeLessThan(24_000);

    const rulesDir = join(REPO_ROOT, '.agents', 'rules');
    const ruleFiles = collectFilesRecursive(rulesDir, '.md');
    expect(ruleFiles.length).toBeGreaterThanOrEqual(4);

    for (const ruleFile of ruleFiles) {
      expect(statSync(ruleFile).size, `Rule file exceeds 24KB cap: ${ruleFile}`).toBeLessThan(
        24_000,
      );
    }
  });

  it('restricts SECURITY DEFINER identity lookup and lifecycle SQL procs strictly to authorised core/identity infrastructure adapters (Phase 03A Section 7)', () => {
    const apiSrcRoot = join(REPO_ROOT, 'apps', 'api', 'src');
    const allApiFiles = collectFilesRecursive(apiSrcRoot, '.ts');

    const allowedResolveCallers = new Set([
      'apps/api/src/core/tenancy/tenant-scope-resolution.service.ts',
      'apps/api/src/modules/identity/infrastructure/prisma-identity.repository.ts',
    ]);
    const allowedAcceptCallers = new Set([
      'apps/api/src/modules/identity/infrastructure/prisma-identity.repository.ts',
    ]);
    const allowedGlobalStatusCallers = new Set([
      'apps/api/src/modules/identity/infrastructure/prisma-identity.repository.ts',
    ]);

    for (const file of allApiFiles) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, '/');
      const content = readSource(file).text;

      if (content.includes('resolve_user_memberships')) {
        expect(
          allowedResolveCallers.has(rel),
          `Unauthorised caller of platform.resolve_user_memberships: ${rel}`,
        ).toBe(true);
      }
      if (content.includes('accept_user_invitation')) {
        expect(
          allowedAcceptCallers.has(rel),
          `Unauthorised caller of platform.accept_user_invitation: ${rel}`,
        ).toBe(true);
      }
      if (content.includes('set_global_user_status')) {
        expect(
          allowedGlobalStatusCallers.has(rel),
          `Unauthorised caller of platform.set_global_user_status: ${rel}`,
        ).toBe(true);
      }
    }
  });

  it('keeps the posted ledger write path inside the accounting gateway', () => {
    const adapter =
      'apps/api/src/modules/accounting/journal-posting/infrastructure/prisma-journal-posting.repository.ts';
    const sensitiveSql = /\b(?:post_journal|reconcile_journal)\s*\(/i;
    const rawLedgerMutation =
      /\b(?:insert\s+into|update|delete\s+from|truncate(?:\s+table)?)\s+"?(?:accounting|audit|integration)"?\s*\.\s+"?(?:journal_entries|journal_lines|posting_authorizations|document_number_counters|financial_posting_events|outbox_events)\b/i;
    const delegates = new Set([
      'journalEntry',
      'journalLine',
      'postingAuthorization',
      'documentNumberCounter',
      'financialPostingEvent',
      'outboxEvent',
    ]);
    const mutations =
      /^(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)$/;
    for (const file of collectFilesRecursive(join(REPO_ROOT, 'apps'), '.ts').filter(
      (path) => /[/\\]src[/\\]/.test(path) && !/[/\\]node_modules[/\\]/.test(path),
    )) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, '/');
      const source = readSource(file);
      const violations: string[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
          const sql = node.getText(source);
          if (rawLedgerMutation.test(sql)) violations.push(`ledger SQL at offset ${node.pos}`);
          if (sensitiveSql.test(sql) && rel !== adapter)
            violations.push(`gateway call at offset ${node.pos}`);
        }
        if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          if (delegates.has(node.expression.name.text) && mutations.test(node.name.text)) {
            violations.push(`ledger mutation at offset ${node.pos}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      expect(violations, rel).toEqual([]);
    }
  });
});
