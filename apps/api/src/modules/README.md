# Business Modules Directory (`apps/api/src/modules`)

Only the **`health`** system module (part of Module 31 — System Administration) is active during **Phase 01**.

All remaining 30 enterprise business modules documented in `docs/architecture/module-boundaries.md` will be introduced incrementally across Phases 02–07 following the mandatory four-layer internal structure:

```text
<module>/
├── domain/          # Pure TypeScript entities, value objects, invariants (NO NestJS/Prisma/HTTP imports)
├── application/     # Use cases, commands/queries, scope checks, transaction boundaries
├── infrastructure/  # Prisma/native SQL repositories, Supabase, outbox, external adapters
├── presentation/    # Thin NestJS controllers, OpenAPI annotations, Zod validation pipes
└── <module>.module.ts
```

Automated architecture tests in `tests/architecture/dependency-boundaries.test.ts` enforce these layer boundaries on every test run.
