import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../config";
import { buildPoolConfig } from "./pool-config";

const URL_WITH_SSL = "postgresql://u:p%40ss@pooler.example.com:6543/postgres?sslmode=require";
const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";

describe("buildPoolConfig", () => {
  it("sin CA propia deja la cadena tal cual y usa el tamaño de pool configurado", () => {
    const cfg = buildPoolConfig(loadConfig({ DATABASE_URL: URL_WITH_SSL, DATABASE_POOL_MAX: "2" }));
    expect(cfg.connectionString).toBe(URL_WITH_SSL);
    expect(cfg.max).toBe(2);
    expect(cfg.ssl).toBeUndefined();
  });

  it("por defecto 10 conexiones, y un valor inválido cae a 10 (nunca a 0)", () => {
    expect(buildPoolConfig(loadConfig({})).max).toBe(10);
    expect(buildPoolConfig(loadConfig({ DATABASE_POOL_MAX: "0" })).max).toBe(10);
    expect(buildPoolConfig(loadConfig({ DATABASE_POOL_MAX: "abc" })).max).toBe(10);
  });

  it("con DATABASE_CA_FILE verifica contra esa CA y quita sslmode para que no pise el objeto ssl", () => {
    const dir = mkdtempSync(join(tmpdir(), "ca-"));
    writeFileSync(join(dir, "ca.crt"), PEM);
    const cfg = buildPoolConfig(
      loadConfig({ DATABASE_URL: URL_WITH_SSL, DATABASE_CA_FILE: "ca.crt" }),
      dir,
    );
    expect(cfg.ssl).toEqual({ ca: PEM, rejectUnauthorized: true });
    expect(cfg.connectionString).not.toContain("sslmode");
    // La contraseña con caracteres especiales sobrevive intacta.
    expect(new URL(cfg.connectionString as string).password).toBe("p%40ss");
  });

  it("una ruta relativa que no existe en el cwd se busca en la raíz del paquete (Vercel: cwd = raíz del monorepo)", () => {
    const empty = mkdtempSync(join(tmpdir(), "cwd-"));
    const cfg = buildPoolConfig(
      loadConfig({
        DATABASE_URL: URL_WITH_SSL,
        DATABASE_CA_FILE: "certs/supabase-root-2021-ca.crt",
      }),
      empty,
    );
    expect(String((cfg.ssl as { ca: string }).ca)).toContain("BEGIN CERTIFICATE");
  });

  it("una CA ausente o que no es PEM detiene el arranque con un mensaje claro", () => {
    const dir = mkdtempSync(join(tmpdir(), "ca-"));
    writeFileSync(join(dir, "mala.crt"), "no soy un certificado");
    const bad = (file: string) =>
      buildPoolConfig(loadConfig({ DATABASE_URL: URL_WITH_SSL, DATABASE_CA_FILE: file }), dir);
    expect(() => bad("no-existe.crt")).toThrow(/DATABASE_CA_FILE no se pudo leer/);
    expect(() => bad("mala.crt")).toThrow(/no es un certificado PEM/);
  });
});
