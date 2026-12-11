-- Copyright (c) 2026 Omnitrex
-- SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
-- Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
-- Reverse ops/db/roles/neleus_app.sql. Run as owner/superuser. Only safe once the app is NOT connecting as
-- neleus_app (i.e. DATABASE_URL reverted). REASSIGN first so owned objects (there should be none) survive.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'neleus_app') THEN
    REASSIGN OWNED BY neleus_app TO neleus;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM neleus_app;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM neleus_app;
    REVOKE ALL ON SCHEMA public FROM neleus_app;
    REVOKE ALL ON DATABASE neleus_grc FROM neleus_app;
    ALTER DEFAULT PRIVILEGES FOR ROLE neleus IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM neleus_app;
    ALTER DEFAULT PRIVILEGES FOR ROLE neleus IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM neleus_app;
    DROP ROLE neleus_app;
  END IF;
END $$;
