# Enterprise Frontend Design System Specification

> **Status:** Permanent Architectural Specification (Phase 01 / 01B Documentation).
> **IMPORTANT:** Do **NOT** initialise or implement the frontend (`apps/web`) until **Phase 07** (Enterprise Frontend Design System). All future frontend implementation MUST adhere strictly to this specification.

---

## 1. Design Direction — Financial Command Centre

The Enterprise Travel Accounting ERP user interface is engineered as a **professional financial command centre** combining:

- Institutional enterprise accounting rigor (clear debit/credit alignment, period status badges, control-account reconciliation status, immutable transaction trails).
- Modern executive visibility (crisp KPI strips, liquidity/BSP deadline radars, drill-down charts with explicit denominators and data freshness).
- Spreadsheet-level accounting productivity (keyboard-first navigation, high-density data grids, instant side-panel inspection, multi-tab workflows).

**Explicitly Prohibited UI Anti-Patterns:**

- Consumer-style rounded mega-cards, playful illustrations, or wasted whitespace.
- Decorative background gradients, glassmorphism, or gratuitous motion/animations.
- Unaligned proportional numerals in financial columns.
- Modals hiding context when an accountant needs side-by-side line comparison.

---

## 2. Approved Frontend Technology Stack (Phase 07+)

- **Framework:** Next.js (**App Router ONLY** — never Pages Router), React, TypeScript strict mode.
- **Styling & Primitives:** Tailwind CSS, `shadcn/ui`, Radix UI, Lucide Icons.
- **Data & High-Density Grids:** TanStack Query (server state), TanStack Table, TanStack Virtual (10k+ row virtualised ledgers/registers).
- **Visualisation:** Apache ECharts (financial charts, cash runway, margin bridges).
- **Forms & Client State:** React Hook Form + Zod (consuming shared `@erp/contracts` schemas), Zustand (workspace tabs, panel layout, filters).
- **Quality & Testing:** Vitest, Playwright (E2E accounting flows), Storybook (design-system tokens & complex financial grid components where justified).

---

## 3. Authoritative Design Tokens

### 3.1 Core Colour Palette (Light Mode Baseline)

| Token Name                | Hex Value | Semantic Usage                                                                  |
| ------------------------- | --------- | ------------------------------------------------------------------------------- |
| `--color-sidebar-bg`      | `#12253B` | Deep navy collapsible enterprise navigation sidebar                             |
| `--color-primary`         | `#245EAB` | Primary action buttons, active links, focus rings, active tab indicator         |
| `--color-canvas-bg`       | `#F4F6F9` | Main workspace background canvas                                                |
| `--color-surface`         | `#FFFFFF` | Working panels, data tables, drawers, cards                                     |
| `--color-text-primary`    | `#142033` | Primary headings, financial figures, table values                               |
| `--color-text-secondary`  | `#64748B` | Column headers, metadata labels, helper copy, timestamps                        |
| `--color-status-positive` | `#16845B` | Balanced journals, reconciled items, validated e-Invoices, positive cash        |
| `--color-status-risk`     | `#C53B3B` | Unbalanced/rejected items, overdue AR, BSP/credit breach, variance alerts       |
| `--color-status-pending`  | `#D69B2D` | Pending approvals, soft-locked periods, awaiting supplier/MyInvois confirmation |

- **Dark Mode Support:** Preserve identical semantic meaning and WCAG AA (>= 4.5:1 text contrast) across dark-slate surfaces while maintaining high legibility for tabular numerals and status indicators.

### 3.2 Typography

| Role                     | Font Family                                       | Specification                                                                                                                                           |
| ------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **UI & General Text**    | `Inter` (sans-serif fallback)                     | Crisp enterprise hierarchy (`12px` dense table metadata, `13px–14px` body/grid cells, `16px–20px` panel/page headers)                                   |
| **Financial Figures**    | `Inter` with `font-variant-numeric: tabular-nums` | **Mandatory right-alignment** for all monetary, debit, credit, balance, and quantity columns; negative amounts formatted consistently per locale/policy |
| **Technical References** | `IBM Plex Mono`                                   | Journal numbers, account codes, PNR/ticket numbers, BSPlink cycle IDs, MyInvois UUIDs, correlation IDs, SHA-256 hashes                                  |

---

## 4. Desktop Workspace Architecture & Viewport Optimisation

Optimised primarily for desktop accounting workstations across **`1366px`**, **`1440px`**, **`1920px`**, and **ultrawide (`>=2560px`)** monitors:

1. **Collapsible Enterprise Sidebar (`#12253B`):** Expanded `240px`, collapsed icon rail `64px`; expandable department/domain navigation (Travel Sales, Airline & BSP, Treasury, Operations, Payroll, Accounting, Tax & MyInvois, Audit Centre, Admin).
2. **Sticky Top Navigation Bar (`52px`):**
   - Active **Legal Company Selector** (clearly displaying entity name + base currency e.g. `Seri Mechan Travel Sdn. Bhd. (MYR)` to prevent cross-company posting errors).
   - Active **Financial Year & Period Selector** (showing Open / Soft-Locked / Hard-Locked badge).
   - **Global Financial Search (`Ctrl+K` / `Cmd+K`):** Instant search by ticket number, PNR, journal ID, invoice number, agent code, or supplier bill.
   - Approval inbox counter, notification bell, theme switcher, and authenticated user role badge.
3. **Multi-Tab Workspace Bar:** Allows accountants to keep multiple working views open simultaneously without losing unsaved draft filters.
4. **High-Density Financial Tables:** Sticky headers, pinned summary/totals footers, server-side pagination + virtualised scrolling, saved filter/column views, CSV/Excel async export button.
5. **Right-Side Transaction Detail & Passport Drawer:** Clicking any row opens a non-destructive `440px–560px` right slide-over displaying the **Financial Transaction Passport** (source document/PNR/ticket + signed evidence preview, 9-dimension independent status strip, linked balanced GL journal lines, approval chain, and audit history timeline).

---

## 5. Keyboard-First Accounting & Accessibility Standards

- **Keyboard Navigation:** Full grid arrow-key navigation, `Enter` to edit/inspect, `Tab` across journal lines (Account -> Description -> Dimension -> Debit -> Credit), `Ctrl+Enter` to save draft, `Esc` to close drawers, `Ctrl+K` global search.
- **Required Component States:** Every view MUST implement explicit **Loading**, **Empty**, **Error** (RFC 9457 Problem Details with copyable `correlationId`), and **Read-Only / Locked Period** states.
- **Role-Specific Dashboards:** Distinct workspaces for Director/Executive, Finance Controller, Operations/Ticketing, and External Auditor.

---

## 6. Feature-Sliced Frontend Architecture (Adapted to Next.js App Router)

When `apps/web` is initialised in **Phase 07+**, structure `apps/web/src/` using pragmatic **Feature-Sliced Architecture (FSD)** adapted specifically for **Next.js App Router**—explicitly avoiding Next.js Pages Router `pages/` directory conflicts:

```text
apps/web/src/
├── app/          # Next.js App Router route segments, layouts, providers, error/loading boundaries (thin route composition only)
├── widgets/      # Large composite UI blocks (CommandSidebar, TopCompanyBar, TransactionPassportDrawer, BspMatchWorkbench)
├── features/     # User interactions & business workflows (post-journal, approve-voucher, allocate-receipt, switch-company)
├── entities/     # Domain display models & typed API hooks (journal, account, ticket, b2b-agent, bsp-cycle, audit-event)
└── shared/       # Design-system primitives (shadcn/ui, MoneyCell, DataGrid), API client, Zod wrappers (@erp/contracts), lib
```

### FSD Dependency Direction Rules

- Strict unidirectional imports: `app -> widgets -> features -> entities -> shared`.
- `shared/` MUST NOT import from any upper layer; `entities/` MUST NOT import from `features/` or `widgets/`.
- `app/` route files perform thin server/client composition only—never embed financial formatting or business rules inside `app/**/page.tsx`.
- Never create a root `pages/` directory or import `next/router` (Pages Router is prohibited).
- All monetary formatting reads canonical decimal strings from `@erp/contracts` and formats without converting authoritative balances to floating-point JS `number` math.
