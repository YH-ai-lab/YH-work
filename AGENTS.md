# AGENTS.md — YH Work Engineering Guardrails

## Architecture & Hard Constraints
- **Runtime**: Node.js 24 LTS (`>=24.14.0 <25`) + built-in `node:sqlite` + Nginx HTTPS (for production).
- **Zero Runtime Dependencies**: Keep zero third-party npm runtime dependencies; all frontend assets (including local `public/pdfjs/`) are bundled directly with the source. Do not add npm dependencies without explicit agreement.
- **Module Map**:
  - `server.mjs` / `database.mjs` / `schema.sql` / `seed.mjs` / `finance-admin.mjs`: HTTP entry point, SQLite persistence layer, schema, seed utility, and finance admin CLI.
  - `lib/`: State sync (`state-service.mjs`, `shared-core.mjs`), client contract lifecycle & billing projection (`client-lifecycle.mjs`, `client-billing.mjs`), image/document handling (`image-service.mjs`, `document-service.mjs`), finance ledger & commission calculation (`finance-ledger.mjs`, `commission-service.mjs`), production & search (`production-service.mjs`), notifications (`notification-service.mjs`).
  - `public/`: Three role-scoped vanilla web apps (`workspace.*`, `finance.*`, `my.*`), shared `tokens.css` and `shell-nav.*`, and bundled `pdfjs/`.
  - `scripts/seed-demo.mjs`: Fictional demo data generator for local evaluation (`npm run seed:demo`).
  - `tests/`: Native Node test suite (`node --test tests/*.test.mjs`).
  - `deploy/`: Self-hosting templates (`environment.example`, `nginx.example.conf`, `yh-work.service`, `pull-offhost-backup.mjs`).

## Core Product Rules & Pitfalls
1. **CRM Filter Preservation**: Saving edits to an existing client must preserve `crmTab`, `filter`, `query`, and `crmFilters`; show a toast if the updated client moves out of the active filter or tab (creating a new client still clears filters).
2. **Service Breaks (Pause / Resume)**: Managed inline within the client edit form with explicit dates; detail drawer remains read-only history. During a `serviceBreaks` pause interval, no monthly receivables or renewal reminders accrue (`chargeCount = 0`); resuming starts a new billing anchor.
3. **Three-Column Reading Cards**: Announcements, feedback, and team knowledge base share `.reading-grid` (up to 3 columns desktop, 1 column mobile) + detail drawer.
4. **PDF Preview & Finance Isolation**: In-page PDF preview uses bundled `public/pdfjs/` (never raw `<iframe>`). Finance tables (`finance_accounts`, `finance_sessions`, `finance_imports`, `finance_entries`) are isolated from CRM state with strict CSP (no inline `<script>`, `style=`, or `on*=` in `/finance/` and `/my/`).

## Verification
After any change, run the full native test suite from the repository root and ensure all tests pass:

```bash
npm test
```

## Security Redlines
- Never commit private keys, passwords, `.db`/`.sqlite` databases, `.env` files, or real customer/financial data.
- Keep `GLOSSARY.md`, `DESIGN.md`, and `docs/adr/` synchronized whenever domain rules or UI tokens evolve.

## Domain Docs
- Canonical domain dictionary: `GLOSSARY.md`
- Architecture Decision Records: `docs/adr/`
- Design system contract: `DESIGN.md`
