-- Copyright (c) 2026 Omnitrex
-- SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
-- Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
-- Reverse ops/db/roles/neleus_system.sql. Run as owner/superuser. Safe at any time: nothing in the API
-- connects as neleus_system (custody rule); only scripts and seeders that read
-- SYSTEM_DATABASE_URL explicitly, which then fail loudly rather than silently.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'neleus_system') THEN
    REVOKE neleus_app FROM neleus_system;
    REVOKE ALL ON DATABASE neleus_grc FROM neleus_system;
    DROP ROLE neleus_system;
  END IF;
END $$;
