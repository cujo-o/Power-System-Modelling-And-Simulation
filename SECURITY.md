# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in this platform (such as authentication bypass, secret leakage, or unsafe file parsing), please **do not** open a public issue with exploit details.

Instead, use GitHub's **Security Advisories** feature (`Security -> Advisories -> Report a vulnerability`) on the repository so maintainers can verify and patch the issue responsibly before public disclosure.

## Production Deployment Checklist

When self-hosting this open-source platform, always configure the following environment variables rather than relying on defaults:

- `AUTH_SECRET`: Strong randomly generated secret (32+ bytes) used to sign backend HS256 bearer tokens.
- `ADMIN_EMAIL` and `ADMIN_PASSWORD`: Configured exclusively via host environment secrets (never committed to git).
- `SUPABASE_JWT_SECRET` (optional): Required if authenticating admin routes via Supabase Auth JWTs.
- `CORS_ORIGINS`: Restricted to your deployed frontend origin(s) rather than `*`.
