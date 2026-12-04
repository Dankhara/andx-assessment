-- Read-only access for the API role, when the deployment created it (docker/db-init/01-roles.sql).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'andx_reader') THEN
    GRANT USAGE ON SCHEMA public TO andx_reader;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO andx_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO andx_reader;
  END IF;
END $$;
