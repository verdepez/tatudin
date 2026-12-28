import pg from 'pg';

const { Pool } = pg;

export function createPool() {
  const rawDbUrl =
    process.env.DATABASE_URL ||
    process.env.DATABASE_PUBLIC_URL ||
    process.env.DATABASE_PRIVATE_URL ||
    process.env.POSTGRES_URL;

  const pghost = process.env.PGHOST;
  const pguser = process.env.PGUSER;
  const pgpassword = process.env.PGPASSWORD;
  const pgdatabase = process.env.PGDATABASE;
  const pgport = process.env.PGPORT || 5432;

  if (pghost && pghost !== 'localhost' && pghost !== '127.0.0.1') {
    const isInternal = pghost.includes('railway.internal');
    return new Pool({
      host: pghost,
      port: Number(pgport),
      user: pguser,
      password: pgpassword,
      database: pgdatabase,
      ssl: isInternal ? false : { rejectUnauthorized: false }
    });
  }

  if (rawDbUrl) {
    const isInternal =
      rawDbUrl.includes('localhost') ||
      rawDbUrl.includes('127.0.0.1') ||
      rawDbUrl.includes('.railway.internal') ||
      rawDbUrl.includes('railway.internal') ||
      rawDbUrl.includes('@db:') ||
      rawDbUrl.includes('@postgres:');

    return new Pool({
      connectionString: rawDbUrl,
      ssl: isInternal ? false : { rejectUnauthorized: false }
    });
  }

  return null;
}
