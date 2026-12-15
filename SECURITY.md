# Security Policy

## Supported Versions

Security fixes are maintained on the latest `1.x` release line running on Node.js 24 LTS (`>=24.14.0 <25`).

| Version | Supported |
| :--- | :--- |
| `1.0.x` (`main`) | Yes |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using GitHub Security Advisories:

- **Private Vulnerability Reporting**: https://github.com/YH-ai-lab/YH-work/security/advisories/new

Please include as much of the following as possible so the issue can be reproduced and triaged quickly:

- Affected portal or module (`/workspace`, `/finance/`, `/my/`, `server.mjs`, `lib/*`, or deployment templates)
- Clear reproduction steps or a minimal proof of concept
- Potential security impact (e.g., authentication bypass, cross-role data exposure, XSS/CSP bypass, SQL injection, backup disclosure)
- Any suggested mitigation or patch, if known

You can expect an initial acknowledgment within **72 hours**, followed by regular updates while a fix is verified and released.

## Security Design & Scope

YH Work is designed as a self-hosted, zero-dependency Node.js 24 + SQLite operations workbench. Key security boundaries include:

- **Zero Runtime Dependencies**: No third-party npm runtime packages, minimizing supply-chain attack surface.
- **Role & Portal Isolation**: Operations (`/workspace`), Finance (`/finance/`), and Staff Self-Service (`/my/`) enforce role-scoped access, with finance tables (`finance_accounts`, `finance_sessions`, `finance_imports`, `finance_entries`) isolated from CRM state.
- **Strict Content Security Policy (CSP)**: No inline `<script>`, inline `style=`, or inline `on*=` event handlers in `/finance/` and `/my/`. In-page PDF preview uses bundled `public/pdfjs/`.
- **Safe Persistence & Backups**: Uses Node.js built-in `node:sqlite` with parameterized queries and atomic daily `VACUUM INTO` backups.

## Self-Hosting Hardening Checklist

When deploying YH Work in production:

1. Always terminate TLS behind a reverse proxy (see `deploy/nginx.example.conf`) with HSTS enabled.
2. Replace all default credentials and session secrets from `deploy/environment.example` before exposing the service.
3. Never commit `.env`, `.db`/`.sqlite` files, private keys, or real client/financial records to version control.
4. Keep Node.js 24 LTS up to date with upstream security releases.
