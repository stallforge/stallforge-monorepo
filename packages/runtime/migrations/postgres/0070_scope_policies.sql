-- Forced row-level security as a backup for the scoped data layer. The function covers every table of the current schema
-- that has tenant_id and store_id as NOT NULL and no scope policy yet, so later core tables are covered by calling it again.
CREATE OR REPLACE FUNCTION apply_scope_policies() RETURNS integer
LANGUAGE plpgsql
AS $fn$
DECLARE
  item record;
  applied integer := 0;
BEGIN
  FOR item IN
    SELECT t.table_name AS name
    FROM information_schema.tables t
    WHERE t.table_schema = current_schema()
      AND t.table_type = 'BASE TABLE'
      AND EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = t.table_schema AND c.table_name = t.table_name AND c.column_name = 'tenant_id' AND c.is_nullable = 'NO')
      AND EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = t.table_schema AND c.column_name = 'store_id' AND c.is_nullable = 'NO' AND c.table_name = t.table_name)
      AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = t.table_schema AND p.tablename = t.table_name AND p.policyname = 'scope_isolation')
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', item.name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', item.name);
    EXECUTE format(
      'CREATE POLICY scope_isolation ON %I USING (tenant_id = current_setting(''app.tenant'', true) AND (store_id = current_setting(''app.store'', true) OR store_id = ''-'')) WITH CHECK (tenant_id = current_setting(''app.tenant'', true) AND (store_id = current_setting(''app.store'', true) OR store_id = ''-''))',
      item.name);
    applied := applied + 1;
  END LOOP;
  RETURN applied;
END
$fn$;

-- Gives the runtime role data rights and no DDL, except on the migration ledger, which only the owner touches.
CREATE OR REPLACE FUNCTION grant_runtime_role(role_name text) RETURNS integer
LANGUAGE plpgsql
AS $fn$
DECLARE
  item record;
  granted integer := 0;
BEGIN
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', current_schema(), role_name);
  FOR item IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = current_schema() AND tablename NOT IN ('schema_migrations', 'migration_lock')
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', item.tablename, role_name);
    granted := granted + 1;
  END LOOP;
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', current_schema(), role_name);
  RETURN granted;
END
$fn$;

SELECT apply_scope_policies();
