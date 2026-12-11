-- Copyright (c) 2026 Omnitrex
-- SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
-- Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
-- neleus_system — the CROSS-TENANT maintenance principal for row-level security.
--
-- WHY THIS EXISTS: once RLS is enabled, `neleus_app` sees only the rows its transaction-local context
-- (app.group_id / app.domains) admits. Seeders and maintenance scripts that legitimately span tenants need
-- a principal that is not filtered. Bypass is a ROLE ATTRIBUTE, never a session setting: a custom GUC like
-- `app.bypass` is settable by any role, so a bypass flag would be one set_config away for any injection.
-- This role is that attribute and nothing more.
--
-- ITS GRANTS ARE neleus_app'S, BY MEMBERSHIP — not a copy. `GRANT neleus_app TO neleus_system WITH INHERIT`
-- gives it exactly the runtime role's privileges, including the immutability clamp (the REVOKEs on the
-- audit trails, NodeAttachment, EvidenceEncryptionKey ...). A second copy of the clamp here would be the
-- copy that silently stops matching. SET FALSE: it cannot become neleus_app either. neleus_app is NOT a
-- member of this role, so `SET ROLE neleus_system` from the runtime principal is refused.
--
-- ⛔ CUSTODY: SYSTEM_DATABASE_URL must NEVER be in the API server's environment. Scripts and
--    seeders are separate processes that read it explicitly; crons run per tenant as neleus_app. The RLS
--    boot check refuses to start an API that can see it.
-- ⛔ BYPASSRLS: in the core it goes to this role ONLY, never to neleus_app. An installed extension that needs
--    it grants it in its own db/roles/ file, which is what the nightly posture check expects (and nothing more).
--
-- Run as the owner/superuser AFTER review — an owner-only step. Password out-of-band:
--   psql -d neleus_grc -v system_password="<secret>" -f ops/db/roles/neleus_system.sql   (bare: :'var' quotes it)
-- NB: psql does NOT interpolate :'var' inside a DO $$…$$ block; create without a password inside the guard,
-- then set it via ALTER ROLE outside the block (where :'var' interpolates).
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'neleus_app') THEN
    RAISE EXCEPTION 'neleus_app must exist first: neleus_system takes its grants by membership';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'neleus_system') THEN
    -- BYPASSRLS is the ONLY elevated attribute. No superuser, createdb, createrole or replication.
    CREATE ROLE neleus_system LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS;
  END IF;
END $$;
ALTER ROLE neleus_system LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS;
ALTER ROLE neleus_system PASSWORD :'system_password';
-- A small pool by design (at most 2 connections expected); the cap is a backstop for a runaway script.
ALTER ROLE neleus_system CONNECTION LIMIT 4;

GRANT neleus_app TO neleus_system WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
GRANT CONNECT ON DATABASE neleus_grc TO neleus_system;
-- Belt-and-suspenders: no privileges of its own beyond the membership.
REVOKE CREATE ON SCHEMA public FROM neleus_system;
