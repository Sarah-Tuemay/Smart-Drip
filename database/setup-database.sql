-- Creates the SmartDrip database user and database. Run ONCE as the postgres superuser.
-- The values match DATABASE_URL in backend/.env.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'smartdrip') THEN
    CREATE ROLE smartdrip LOGIN PASSWORD 'smartdrip';
  END IF;
END $$;

SELECT 'CREATE DATABASE smartdrip OWNER smartdrip'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'smartdrip')\gexec
