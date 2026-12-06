<div align="center">

# YH Work

**One Self-Hosted Workbench to Replace Scattered Spreadsheets, Online Docs & Chat Threads**  
A zero-dependency operations workbench for small service teams: Client Contracts · Delivery · Unidirectional Finance Ledger · Cycle Commissions · Staff Self-Service

[简体中文](./README.md) | English

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24%20LTS-339933.svg)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-0f172a.svg)](#2-technical-architecture-why-zero-dependencies)
[![SQLite](https://img.shields.io/badge/Database-Built--in%20SQLite%20%2B%20FTS5-003b57.svg)](#2-technical-architecture-why-zero-dependencies)

</div>

---

## Why This Project Exists

Most 5–30 person service and agency teams don't lack digitalization—their operations are just **shattered across too many tools**:

- **Data scattered everywhere**: Client lists live in spreadsheets, follow-ups in online docs, delivery schedules in shared sheets, and payments or commissions in yet another finance file;
- **Chaos kills adoption**: Asking employees to copy-paste updates across four apps makes everyone resist filling tables—so every spreadsheet goes stale fast;
- **Constant manual chasing**: Whenever a manager wants to know a client's progress, renewal status, or commission payout, they still have to message someone in chat for every single client;
- **Generic SaaS doesn't fit**: Per-seat subscriptions pile up while rigid SaaS workflows still break on real agency rules (mixed retainers and rebates, mid-contract pauses, rolling 30-day commission cycles).

So I built **YH Work** with AI assistance around one simple goal: **pull clients, delivery, finances, and commissions out of scattered spreadsheets, docs, and chat threads into one lightweight workbench**. Enter information once, sync it in real time by role—**no nagging people to fill duplicate sheets, and no chasing updates client by client**.

The system runs in daily production for a real ~10-person service team (hundreds of client records, thousands of financial ledger entries, 2,000+ content assets, and 53 native automated tests).

> **Note on the Built-in Template**: The core engine (orthogonal client lifecycle, service-break billing, unidirectional financial ledger, locked commission cycles, role-isolated portals, announcements/knowledge base) fits most retainer and agency service businesses. Out of the box, it ships with a complete **Content & Ad Operations Agency** template that is easy to adapt to design studios, consultancies, or dev agencies thanks to zero framework lock-in.

---

## Why Open Source & What AI Coding Really Taught Me

To be completely candid: **this project is not technically complex**, and there are plenty of more mature, feature-rich commercial CRM, delivery, reconciliation, and finance suites on the market.

I'm open-sourcing it not to show off technical sophistication, but simply to share a real working sample and **exchange ideas with fellow founders, operators, and builders using AI to ship internal software**.

The biggest lesson from building and running this with AI in a real business is simple:

> **Backend code is no longer the hard part. Real frontline user feedback, deep understanding of how your business actually runs, and putting it all together in your own head to make judgment calls and refine workflows—that is the real core.**

AI has made generating working code cheap. Without honest pushback from the people using the tool every day and hard-nosed business judgment, even the cleanest AI-generated software turns into a **self-indulgent toy** that never survives real company operations. Every removed field, tightened workflow, and guardrail in this repo came directly from daily team friction.

---

## Core Operational Loop (One System, Three Isolated Portals)

The workbench splits cleanly into three role-scoped portals sharing one navigation shell and a `Ctrl+K` command palette:

| Portal | Primary Roles | Responsibility |
| :--- | :--- | :--- |
| **`/workspace`** Operations Workspace | Management / Sales / Ops / Delivery | Executive overview, CRM contracts & pipeline, delivery scheduling, searchable content library (SQLite FTS5), announcements, feedback box, and internal knowledge base |
| **`/finance/`** Finance Center | Finance / Management | The **single source of truth for money**: payments, renewals, ad top-ups/spend, reimbursements, fixed-expense templates, flexible high-density ledger views, commission cycles, and monthly locks |
| **`/my/`** Staff Self-Service | All Team Members | Personal dashboard for monthly performance, pending/locked commission breakdowns, and piece-rate delivery logs—transparent to staff while physically isolating company bank accounts and internal expenses |

### 5 Practical Rules That Keep Daily Operations Clean

1. **Orthogonal Lifecycle & Cooperation Mode**: Commercial stage (`Lead → Signed → Paused/Churned`) is decoupled from service model (`Retainer` vs. `Pure Commission/Rebate`). Explicit **Service Breaks** suspend receivables and renewal alerts during pauses and start a clean anchor on resumption.
2. **Unidirectional Financial Source of Truth**: Money is entered and verified strictly inside `/finance/`. Client receivables, paid amounts, and balances in CRM are live read-only projections—eliminating conflicting spreadsheets by design.
3. **"Live Until Locked" Commission Engine**: Commission cycles auto-split every 30 days from each client's launch date. Before confirmation or monthly lock, cycles stay live with contract and ledger updates; once locked, they freeze into immutable snapshots so later edits never corrupt past payroll.
4. **End-to-End Role Write Guards**: Both UI and API enforce granular boundaries—delivery roles cannot touch commercial pricing or delete signed clients, and non-finance staff never see company bank accounts or overhead expenses.
5. **Operator-First Daily Ergonomics**: High-freedom finance ledger (10–500+, All, or custom rows per page, full-page expand, compact single-line mode, quick type filters), instant `FTS5 trigram` full-library search, `390px` mobile card views, and lightweight PWA support.

---

## Preview (100% Fictional Demo Data)

| Operations Workspace (Desktop) | Finance Center & Flexible Ledger (Desktop) |
| :---: | :---: |
| ![Workspace](./docs/screenshots/workspace-desktop.png) | ![Finance](./docs/screenshots/finance-desktop.png) |
| Staff Self-Service (Desktop) | Mobile Responsive View (Mobile) |
| ![My Performance](./docs/screenshots/my-desktop.png) | ![Mobile](./docs/screenshots/mobile-view.png) |

---

## AI-Assisted Engineering Methodology: Avoiding the "Demo Graveyard"

Many AI-built internal tools look exciting on day 3 and become unmaintainable by week 3. This repo keeps the lightweight guardrails that made continuous production iteration practical:

### 1. Four Living Contracts That Keep AI Grounded
- **[`GLOSSARY.md`](./GLOSSARY.md)**: Canonical business terms and explicit "Avoid" aliases so AI doesn't invent conflicting names or drift on billing math across modules.
- **[`docs/adr/`](./docs/adr/)**: Architecture Decision Records locking down non-negotiable invariants (orthogonal modes, unidirectional billing projections) across sessions.
- **[`DESIGN.md`](./DESIGN.md)**: Shared color tokens, typography scale, and density rules so UI updates stay visually coherent.
- **[`AGENTS.md`](./AGENTS.md)**: Verification commands, zero-dependency policy, CSP limits, and past pitfalls so every fresh session starts aligned.

### 2. Technical Architecture: Why Zero Dependencies?
For both small-team self-hosting and AI collaboration, **fewer layers and zero dependency churn mean higher reasoning accuracy and near-zero maintenance pain**:

- **Runtime**: Pure Node.js 24 LTS (`>=24.14.0 <25`), native ESM, built-in `node:sqlite`, and built-in `node:test` — **0 third-party npm runtime dependencies**.
- **Frontend**: Vanilla HTML / CSS / ES Modules + shared design tokens (`public/tokens.css`) + self-hosted PDF.js. No bundler, instant edit-and-verify loop.
- **Safety & Speed**: Atomic daily SQLite backups via `VACUUM INTO` + 30-day rotation + off-host pull/integrity verification; in-memory `ETag/304` + Nginx `gzip` + strict `CSP/HSTS`; `FTS5 trigram` search.
- **Regression Safety Net**: **18 native test suites (53 assertions)** covering concurrent merges, month boundaries, service breaks, commission locks, and permission guards—verified in seconds via `npm test`.

---

## Repository Structure

```text
.
├── server.mjs               # Native HTTP server, auth, CSP/ETag, routing & backup scheduler
├── database.mjs             # Node 24 built-in SQLite connection, WAL & FTS5 setup
├── schema.sql               # Finance, session, and full-text index schemas
├── lib/                     # 14 zero-dependency domain modules (lifecycle, billing, ledger, commissions, etc.)
├── public/                  # 3 vanilla web apps (/workspace, /finance/, /my/) + shared tokens & nav
├── scripts/seed-demo.mjs    # One-command fictional demo database & accounts generator
├── tests/                   # 18 native Node test suites (53 automated assertions)
├── deploy/                  # systemd, Nginx, and off-host backup templates
├── GLOSSARY.md              # Canonical domain glossary
├── DESIGN.md                # Design system contract
├── AGENTS.md                # AI collaboration rules & guardrails
└── docs/adr/                # Architecture Decision Records
```

---

## Quick Start

### Prerequisites
- Node.js **24.14.0+** (built-in `node:sqlite`)
- Zero `npm install` step; no external database required

### Run Locally in 3 Commands
```bash
git clone https://github.com/YH-ai-lab/YH-work.git
cd YH-work

# 1. Run all 53 native tests
npm test

# 2. Seed fictional demo data (writes data/workspace.db)
npm run seed:demo

# 3. Start the server (listens on http://127.0.0.1:8080)
npm start
```

Open in your browser:
- Operations Workspace: `http://127.0.0.1:8080/workspace`
- Finance Center: `http://127.0.0.1:8080/finance/`
- Staff Self-Service: `http://127.0.0.1:8080/my/`

### Demo Login Accounts (Default Password: `YHWorkDemo#2026`)

| Username | Role | Access & Scope |
| :--- | :--- | :--- |
| `admin` | Manager / Sales (`editor`) | Full access to `/workspace`, `/finance/`, `/my/` |
| `finance` | Finance (`editor`) | Ledger verification, fixed expenses, reimbursements & commission locks |
| `sales1` | Sales (`staff`) | CRM follow-up, signed deals & personal performance dashboard |
| `ops1` | Operations (`staff`) | Active client scheduling, script library & production review |
| `editor1` | Editor (`staff`) | Demonstrates delivery write guards & `/my/` piece-rate points view |

---

## Adapting YH Work to Your Own Team

1. Start by updating [`GLOSSARY.md`](./GLOSSARY.md) to reflect your own industry terms;
2. Adjust the domain modules in `lib/` and views in `public/workspace.js`;
3. Keep the unidirectional ledger and cycle-locking backbone (`client-lifecycle.mjs`, `client-billing.mjs`, `finance-ledger.mjs`, `commission-service.mjs`);
4. Run `npm test` after every iteration, then put it in front of your frontline team for two days and listen closely—**only daily users can tell you whether a workflow actually works**.

---

## Author, Discussion & License

- **Author**: **YH** (Part of the `YH-*` real-world operations & AI-assisted engineering series)
- **Let's Talk**: Feel free to open an Issue or Discussion to swap notes on small-team workflow pain points, business modeling, or lessons learned building internal tools with AI.
- **License**: [MIT License](./LICENSE)
