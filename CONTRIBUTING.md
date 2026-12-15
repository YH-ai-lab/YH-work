# Contributing to YH Work

Thank you for your interest in contributing to **YH Work**! Bug reports, workflow feedback, documentation improvements, and pull requests are all welcome.

## Prerequisites

- **Node.js 24 LTS** (`>=24.14.0 <25`) with built-in `node:sqlite` and `node:test`
- No `npm install` step or external database is required — YH Work maintains **zero third-party runtime dependencies**.

## Local Development Setup

```bash
git clone https://github.com/YH-ai-lab/YH-work.git
cd YH-work

# Run the native test suite (18 suites, 53 assertions)
npm test

# Generate fictional demo data (data/workspace.db)
npm run seed:demo

# Start the local server at http://127.0.0.1:8080
npm start
```

## Engineering Guidelines

Before opening a pull request, please review [`AGENTS.md`](./AGENTS.md) and keep the following repository invariants intact:

1. **Zero Runtime Dependencies**: Do not introduce third-party npm runtime dependencies without prior discussion in an issue.
2. **Domain & UI Documentation Sync**: Keep [`GLOSSARY.md`](./GLOSSARY.md), [`DESIGN.md`](./DESIGN.md), and [`docs/adr/`](./docs/adr/) updated whenever business rules, invariants, or shared design tokens change.
3. **Strict CSP & Role Isolation**: Do not add inline `<script>`, `style=`, or `on*=` handlers in `/finance/` or `/my/`, and preserve table/session isolation between CRM and finance portals.
4. **Tests Required**: Add or update native tests under `tests/*.test.mjs` for behavior changes or bug fixes, and confirm `npm test` passes locally.
5. **No Sensitive Data**: Never commit `.env` files, `.db`/`.sqlite` databases, credentials, or real business data. Use `npm run seed:demo` for reproducible fictional data.

## Pull Request Process

1. Fork the repository and create a focused branch from `main`.
2. Use clear [Conventional Commits](https://www.conventionalcommits.org/) prefixes (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
3. Ensure `npm test` passes with zero failures (CI runs `npm test` on Node 24 automatically on every PR).
4. In your PR description, briefly explain **what changed**, **why it is needed**, and **how it was verified**.

## Reporting Bugs & Suggesting Features

- For bugs and feature proposals, open a [GitHub Issue](https://github.com/YH-ai-lab/YH-work/issues) with reproduction steps and your Node.js version.
- For security vulnerabilities, please follow [`SECURITY.md`](./SECURITY.md) instead of opening a public issue.
