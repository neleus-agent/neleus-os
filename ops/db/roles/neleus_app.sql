-- Copyright (c) 2026 Omnitrex
-- SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
-- Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
-- neleus_app — the RUNTIME application DB principal.
--
-- WHY THIS EXISTS: the schema REVOKEs UPDATE/DELETE on the immutable evidence tables, but those
-- REVOKEs bite only for a NON-OWNER, NOSUPERUSER role — the owner `neleus` is both superuser and table
-- owner, and in Postgres either bypasses ALL column-level grants. `neleus_app` is that non-owner role.
--
-- The runtime DATABASE_URL points at this role. The hermetic clamp-completeness check named
-- below (a unit test, run by `npm run check` and by CI) holds the clamp complete. DDL/migrations continue
-- to run as the owner `neleus` via MIGRATION_DATABASE_URL.
--
-- Run as the owner/superuser AFTER review. Password out-of-band:
--   psql -d neleus_grc -v app_password="<secret>" -f ops/db/roles/neleus_app.sql   (bare: :'var' quotes it)
--
-- This file only PROVISIONS the role; pointing DATABASE_URL at it is a separate step.

-- NB: psql does NOT interpolate :'var' inside a DO $$…$$ block; create without a password inside the guard,
-- then set it via ALTER ROLE outside the block (where :'var' interpolates).
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'neleus_app') THEN
    -- Plain login role: NO superuser (so it cannot bypass grants), NO createdb/createrole/replication, NO DDL.
    CREATE ROLE neleus_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END $$;
ALTER ROLE neleus_app PASSWORD :'app_password';

-- ── Baseline runtime CRUD (everything the app legitimately does) ──────────────────────────────────────
GRANT CONNECT ON DATABASE neleus_grc TO neleus_app;
GRANT USAGE ON SCHEMA public TO neleus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO neleus_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO neleus_app;
-- Future tables/sequences (created by owner migrations) inherit the same baseline.
ALTER DEFAULT PRIVILEGES FOR ROLE neleus IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO neleus_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neleus IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO neleus_app;

-- Belt-and-suspenders: never any DDL/ownership.
REVOKE CREATE ON SCHEMA public FROM neleus_app;

-- ── The IMMUTABILITY CLAMP, re-asserted against neleus_app ─────────────────────────────────────────────
-- Mirrors the evidence-immutability grants of the migrations, resolved to neleus_app. After any DESTRUCTIVE
-- migration (drop/recreate a column loses its grants), re-run this whole file: it is idempotent.

-- NodeAttachment: append-only frozen record. NO row DELETE (a hard-delete orphans the ciphertext blob AND
-- destroys the record — strictly worse than the mutation the clamp defends; the app uses soft-delete via the
-- "deletedAt" pointer, which is UPDATE-allowed below). Freeze the CONTENT columns; keep UPDATE only on
-- lifecycle POINTERS.
-- Stricter than the migrations, which revoke UPDATE but NOT DELETE on
--   NodeAttachment. This role
--   file deliberately closes it here so the runtime principal can never hard-delete a frozen record.
REVOKE UPDATE, DELETE ON "NodeAttachment" FROM neleus_app;
GRANT UPDATE ("supersededById", "validTo", "deletedAt", "deletedById",
              "legalHold", "legalHoldReason", "legalHoldPlacedById", "legalHoldPlacedAt",
              "dispositionState", "disposedAt", "dispositionMethod", "erasureRequestedAt",
              "retentionMin", "retentionMax", "retentionUntil", "retentionBasis",
              "perRecordKeyId")
  ON "NodeAttachment" TO neleus_app;

-- ── The DECLARED APPEND-ONLY SET: INSERT + SELECT and nothing else, ever ─────────────────────────────
-- All three are hash-chained trails with a single production write path (a `create`). "AuditLog" is the
--   SYSTEM trail, where user creation, permission changes, terminations and API-key issue/revoke land, so it
--   is clamped like the evidence tables. The migrations carry the same set; keep the two sets identical.
-- This is still a DENY-LIST over the blanket GRANT above, so it protects what is named here and nothing
--   else. A new audit table inherits UPDATE/DELETE from the ALTER DEFAULT PRIVILEGES line and is silently
--   outside the clamp. The clamp-completeness check (apps/api/src/__tests__/unit/auditClampComplete.test.ts,
--   part of the unit tests CI runs) refuses a hash-chained model in the schema that no REVOKE line here names.
-- FK note: referential actions run with the constraint owner's privileges, so ON DELETE CASCADE into
--   an extension's audit trail and ON DELETE SET NULL into "AuditLog" keep working under these REVOKEs
--   (Postgres semantics: the action runs as the table owner, not as neleus_app).
-- An installed extension that owns tables carries its own clamp in <kind>/<name>/db/roles/neleus_app.sql;
--   setup applies it after this file, and the clamp-completeness check reads both.
REVOKE UPDATE, DELETE ON "NodeAuditLog" FROM neleus_app;
REVOKE UPDATE, DELETE ON "AuditLog" FROM neleus_app;
-- Also clamped:
--   "AgentSpecVersion" — the immutable agent spec history (superseded, never
--   overwritten). Hash-chained per agent, so the completeness check would refuse it unclamped;
--   its migration clamps it at birth and this line keeps that true after a grant-reassert.
REVOKE UPDATE, DELETE ON "AgentSpecVersion" FROM neleus_app;
--   "AgentLifecycleEvent": every agent lifecycle transition and the two locks that authorised it. The runtime
--   only creates these rows. Not hash-chained, so the completeness check names it in its declared list instead.
REVOKE UPDATE, DELETE ON "AgentLifecycleEvent" FROM neleus_app;

-- InstallLicence: the install identity row is never deleted by the runtime (a new inst would be minted), and the
-- runtime updates only what it moves: lastSeen (the monotonic clock), tokens (an import) and updatedAt.
-- Never id or inst. INSERT stays (the API creates the row on first boot); SELECT ... FOR UPDATE needs one UPDATE column.
REVOKE UPDATE, DELETE ON "InstallLicence" FROM neleus_app;
GRANT UPDATE ("lastSeen", "tokens", "updatedAt") ON "InstallLicence" TO neleus_app;
-- lastSeen never moves back for the runtime, with one exception, the forward-jump repair of an import
-- (apps/api/src/services/licenceService.ts importLicenceToken): the same UPDATE adds a token, and every token held
-- before keeps a floor at or above the old lastSeen, so the reset clock can revive nothing already held. The owner
-- (setup, the module CLI) and a superuser are not the runtime and pass: a customer with owner rights is a contractual
-- matter, not a technical one.
-- search_path is pinned and the catalogs are qualified: a caller's temp view named pg_roles must not
-- answer the owner check.
CREATE OR REPLACE FUNCTION install_licence_runtime_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  old_sec numeric := floor(extract(epoch FROM OLD."lastSeen"));
BEGIN
  IF (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user)
     OR current_user = (SELECT tableowner FROM pg_catalog.pg_tables WHERE schemaname = TG_TABLE_SCHEMA AND tablename = TG_TABLE_NAME) THEN
    RETURN NEW;
  END IF;
  -- Whole seconds: the import judges in seconds, so a sub-second difference is never a move back.
  IF date_trunc('second', NEW."lastSeen") < date_trunc('second', OLD."lastSeen") AND (
       jsonb_typeof(NEW."tokens") IS DISTINCT FROM 'array' OR jsonb_typeof(OLD."tokens") IS DISTINCT FROM 'array'
       OR jsonb_array_length(NEW."tokens") <= jsonb_array_length(OLD."tokens")
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(OLD."tokens") o
         WHERE jsonb_typeof(o->'token') = 'string'
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_array_elements(NEW."tokens") n
             WHERE n->'token' = o->'token' AND jsonb_typeof(n->'floor') = 'number' AND (n->>'floor')::numeric >= old_sec)))
  THEN
    RAISE EXCEPTION 'InstallLicence: lastSeen may move back only in an import that adds a licence and keeps every held licence''s clock'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS install_licence_runtime_guard ON "InstallLicence";
CREATE TRIGGER install_licence_runtime_guard BEFORE UPDATE ON "InstallLicence"
  FOR EACH ROW EXECUTE FUNCTION install_licence_runtime_guard();

-- EvidenceEncryptionKey: INSERT + the crypto-shred DESTROY path only.
REVOKE UPDATE, DELETE ON "EvidenceEncryptionKey" FROM neleus_app;
GRANT UPDATE ("wrappedDek", "dekIv", "dekAuthTag",
              "destroyedAt", "destroyedById", "shredReason", "copyDestructionAttestedAt")
  ON "EvidenceEncryptionKey" TO neleus_app;
