import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { PoolConfig } from "pg";
import type { AppConfig } from "../config";

/**
 * Configuración del pool de `pg` a partir de la configuración de la API.
 *
 * Con `DATABASE_CA_FILE` el servidor se verifica contra ESA raíz (la CA privada de Supabase para su
 * pooler), sin tocar `NODE_EXTRA_CA_CERTS`: esa variable solo se lee al arrancar el proceso y exige
 * una ruta absoluta, lo que en una función sin servidor no se controla. La verificación nunca se
 * desactiva (`rejectUnauthorized` queda en `true`).
 *
 * `pg` deja que `sslmode=` de la cadena de conexión pise el objeto `ssl`, así que con una CA propia
 * se quita ese parámetro de la URL: el cifrado y la verificación los fija el objeto `ssl`.
 */
/** Raíz del paquete de la API (este archivo vive en `src/database` o en `dist/database`). */
const PACKAGE_ROOT = resolve(__dirname, "..", "..");

/**
 * Una ruta relativa se busca primero desde el directorio de trabajo y después desde la raíz del paquete:
 * en Vercel el directorio de trabajo es la raíz del monorepo (`/var/task`) y los archivos de la API
 * quedan en `apps/api`.
 */
function resolveCaPath(caFile: string, cwd: string): string {
  if (isAbsolute(caFile)) return caFile;
  const fromCwd = resolve(cwd, caFile);
  return existsSync(fromCwd) ? fromCwd : resolve(PACKAGE_ROOT, caFile);
}

export function buildPoolConfig(
  config: Pick<AppConfig, "databaseUrl" | "database">,
  cwd: string = process.cwd(),
): PoolConfig {
  const base: PoolConfig = {
    connectionString: config.databaseUrl,
    max: config.database.max,
    // Una función sin servidor se congela entre peticiones: no conservar conexiones ociosas mucho tiempo.
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  };
  const { caFile } = config.database;
  if (!caFile) return base;

  const path = resolveCaPath(caFile, cwd);
  let ca: string;
  try {
    ca = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`DATABASE_CA_FILE no se pudo leer (${path}): ${(err as Error).message}`, {
      cause: err,
    });
  }
  if (!ca.includes("BEGIN CERTIFICATE")) {
    throw new Error(`DATABASE_CA_FILE no es un certificado PEM (${path})`);
  }

  const url = new URL(config.databaseUrl);
  url.searchParams.delete("sslmode");
  return { ...base, connectionString: url.toString(), ssl: { ca, rejectUnauthorized: true } };
}
