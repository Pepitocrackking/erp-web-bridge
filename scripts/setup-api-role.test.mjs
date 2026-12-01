import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { apiUrlFrom, upsertEnvLine } from "./setup-api-role.mjs";

describe("setup-api-role", () => {
  it("cambia el usuario del pooler de Supabase conservando el id del proyecto, el host, el puerto y las opciones", () => {
    const url = apiUrlFrom(
      "postgresql://postgres.abcdefgh:ClaveAdmin@aws-0-us-east-2.pooler.supabase.com:6543/postgres?sslmode=require",
      "nueva123",
    );
    const u = new URL(url);
    assert.equal(u.username, "erp_api.abcdefgh");
    assert.equal(u.password, "nueva123");
    assert.equal(u.host, "aws-0-us-east-2.pooler.supabase.com:6543");
    assert.equal(u.pathname, "/postgres");
    assert.equal(u.searchParams.get("sslmode"), "require");
    assert.ok(!url.includes("ClaveAdmin"), "no arrastra la contraseña de administrador");
  });

  it("en una conexión directa (sin id de proyecto) el usuario es solo erp_api", () => {
    assert.equal(new URL(apiUrlFrom("postgresql://postgres:x@127.0.0.1:54322/postgres", "p")).username, "erp_api");
  });

  it("upsertEnvLine reemplaza o añade una línea sin tocar las demás", () => {
    const base = "A=1\nAPI_DATABASE_URL=vieja\nB=2\n";
    assert.equal(upsertEnvLine(base, "API_DATABASE_URL", "nueva"), "A=1\nAPI_DATABASE_URL=nueva\nB=2\n");
    assert.equal(upsertEnvLine("A=1\n", "API_DATABASE_URL", "x"), "A=1\nAPI_DATABASE_URL=x\n");
    assert.equal(upsertEnvLine("A=1", "K", "v$&"), "A=1\nK=v$&\n"); // `$&` no se interpreta como patrón
    assert.equal(upsertEnvLine("# nota\nK=old\n", "K", "a$1b"), "# nota\nK=a$1b\n");
  });
});
