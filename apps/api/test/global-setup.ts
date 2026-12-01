import { Client } from "pg";

/**
 * Antes de todas las pruebas: el rol `erp_api` (migración ..0900) nace sin contraseña, y la API de las pruebas conecta
 * con él. En CI la base se crea sin el seed, así que aquí se le pone la contraseña local, solo si la base es la local.
 * Es un valor de desarrollo, no un secreto.
 */
export default async function globalSetup(): Promise<void> {
  const admin =
    process.env.TEST_ADMIN_DATABASE_URL ??
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  if (!/@(127\.0\.0\.1|localhost)[:/]/.test(admin)) return;
  const client = new Client({ connectionString: admin });
  try {
    await client.connect();
    await client.query("ALTER ROLE erp_api WITH PASSWORD 'erp_api_local_dev'");
  } catch (err) {
    // Sin la base o sin el rol (migración sin aplicar): las pruebas fallarán con un mensaje claro de conexión.
    console.warn(`global-setup: no se pudo preparar erp_api: ${(err as Error).message}`);
  } finally {
    await client.end().catch(() => undefined);
  }
}
