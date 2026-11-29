-- Better Auth 1.7 JWKS columns.
--
-- better-auth 1.7 records each signing key's algorithm and curve on the
-- `jwks` model (`alg`, `crv`, both optional) and checks the database schema
-- on every request: with these columns missing, EVERY auth route (sign-in,
-- session, /api/auth/jwks, /api/auth/token) fails with "Database schema
-- mismatch". Apply to each database BEFORE deploying a build on 1.7.
--
-- Additive and idempotent. Existing keys keep NULL in both columns, which
-- better-auth reads as the configured default (ES256, lib/auth.ts), so the
-- key Supabase third-party auth already trusts keeps signing unchanged.
-- Rollback (only after reverting to better-auth 1.6):
--   ALTER TABLE better_auth.jwks DROP COLUMN IF EXISTS alg, DROP COLUMN IF EXISTS crv;

ALTER TABLE better_auth.jwks ADD COLUMN IF NOT EXISTS alg text;
ALTER TABLE better_auth.jwks ADD COLUMN IF NOT EXISTS crv text;
