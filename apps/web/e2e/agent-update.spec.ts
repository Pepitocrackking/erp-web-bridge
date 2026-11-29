import { expect, test } from "@playwright/test";
import { ANON_KEY, API_URL, PASSWORD, SUPABASE_URL, login, psql } from "./helpers";

/**
 * Tarea 11.4: versión del agente, aviso de «desactualizado» y estado de la actualización
 * automática en el panel. Organización propia (e2e-agent-update). El panel mira las releases de
 * windows-amd64, así que las de la prueba (8.x) se borran al terminar y la prueba no debe correr
 * a la vez que otra que publique releases (p. ej. test-agent-update.ps1).
 */

const ORG_SLUG = "e2e-agent-update";
const AGENT_KEY = "erp_e2e_agent_update_key";
const ADMIN = "admin-agent-update@example.test";
const SHA = "a".repeat(64);
const SIG = "A".repeat(86) + "==";

function cleanup() {
  psql(`delete from public.agent_releases where version in ('8.0.0', '8.1.0')`);
  psql(`delete from public.organizations where slug = '${ORG_SLUG}'`);
  psql(`delete from auth.users where email = '${ADMIN}'`);
}

const release = (version: string, active = true) =>
  psql(
    `delete from public.agent_releases where version = '${version}' and platform = 'windows-amd64';
     insert into public.agent_releases (version, platform, url, sha256, size_bytes, signature, is_active)
     values ('${version}', 'windows-amd64', 'https://descargas.example.com/erp-agent-${version}.exe', '${SHA}', 1000, '${SIG}', ${active})`,
  );

test.describe("versión del agente y actualización en el panel", () => {
  test.beforeAll(async ({ request }) => {
    cleanup();
    psql(
      `insert into public.organizations (name, slug, erp_type, api_key_hash)
       values ('E2E Actualización', '${ORG_SLUG}', 'mock', encode(extensions.digest('${AGENT_KEY}', 'sha256'), 'hex'))`,
    );
    const res = await request.post(`${SUPABASE_URL}/auth/v1/signup`, {
      headers: { apikey: ANON_KEY },
      data: { email: ADMIN, password: PASSWORD },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    const adminId = (body.user?.id ?? body.id) as string;
    psql(
      `insert into public.org_members (org_id, user_id, role)
       select id, '${adminId}', 'admin' from public.organizations where slug = '${ORG_SLUG}'`,
    );
  });

  test.afterAll(() => cleanup());

  const beat = (
    request: import("@playwright/test").APIRequestContext,
    version: string,
    note?: string | null,
  ) =>
    request.post(`${API_URL}/v1/agent/heartbeat`, {
      headers: { "x-api-key": AGENT_KEY },
      data: {
        agent_version: version,
        queue_depth: 0,
        ...(note === undefined ? {} : { update_note: note }),
      },
    });

  async function openPanel(page: import("@playwright/test").Page) {
    await login(page, ADMIN);
    await expect(page).toHaveURL(/\/catalogo$/);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Panel de administración" })).toBeVisible();
    await expect(page.getByTestId("live-status")).toHaveText("En vivo");
  }

  test("agente al día: muestra su versión y ninguna alerta de versión", async ({
    page,
    request,
  }) => {
    release("8.0.0");
    expect((await beat(request, "8.0.0", null)).status()).toBe(200);
    await openPanel(page);
    await expect(page.getByTestId("agent-version")).toHaveText("v8.0.0");
    await expect(page.getByTestId("agent-outdated")).toHaveCount(0);
    await expect(
      page.locator('[data-testid="panel-alert"][data-alert-id="agent-outdated"]'),
    ).toHaveCount(0);
  });

  test("al publicarse una versión mayor, el panel avisa que el agente está desactualizado", async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000); // dos sondeos de 30 s del panel
    psql(`delete from public.agent_releases where version = '8.1.0'`);
    release("8.0.0");
    expect((await beat(request, "8.0.0", null)).status()).toBe(200);
    await openPanel(page);
    await expect(page.getByTestId("agent-outdated")).toHaveCount(0);

    // Se publica la 8.1.0: el panel relee la organización cada 30 s (y las releases con ella).
    release("8.1.0");
    await expect(page.getByTestId("agent-outdated")).toHaveText("(disponible v8.1.0)", {
      timeout: 60_000,
    });
    const alert = page.locator('[data-testid="panel-alert"][data-alert-id="agent-outdated"]');
    await expect(alert).toContainText("El agente local está desactualizado");
    await expect(alert).toContainText("8.0.0");
    await expect(alert).toContainText("8.1.0");
    await expect(page.getByTestId("alert-counter")).toHaveText("1 alerta");

    // El agente se actualiza: el aviso desaparece sin recargar.
    expect((await beat(request, "8.1.0", "Actualizada de 8.0.0 a 8.1.0")).status()).toBe(200);
    await expect(page.getByTestId("agent-outdated")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId("agent-version")).toHaveText("v8.1.0");
    await expect(alert).toHaveCount(0);
    await expect(page.getByTestId("agent-update-note")).toHaveText("Actualizada de 8.0.0 a 8.1.0");
  });

  test("una actualización revertida o rechazada se ve como alerta con el motivo", async ({
    page,
    request,
  }) => {
    psql(`delete from public.agent_releases where version in ('8.0.0', '8.1.0')`);
    release("8.0.0");
    const note = "Revertida a 8.0.0: la versión 8.0.1 no arrancó (2 intentos)";
    expect((await beat(request, "8.0.0", note)).status()).toBe(200);
    await openPanel(page);
    const alert = page.locator('[data-testid="panel-alert"][data-alert-id="agent-update-problem"]');
    await expect(alert).toContainText("Problema con la actualización del agente");
    await expect(alert).toContainText(note);
    await expect(page.getByTestId("agent-update-note")).toHaveText(note);

    // Un latido sin la clave no la borra; null sí.
    expect((await beat(request, "8.0.0")).status()).toBe(200);
    expect(
      psql(`select agent_update_note from public.organizations where slug = '${ORG_SLUG}'`),
    ).toBe(note);
    expect((await beat(request, "8.0.0", null)).status()).toBe(200);
    expect(
      psql(
        `select coalesce(agent_update_note, 'NULO') from public.organizations where slug = '${ORG_SLUG}'`,
      ),
    ).toBe("NULO");
  });

  test("el comprador no puede leer URL, hash ni firma de las releases por PostgREST", async ({
    request,
  }) => {
    release("8.0.0");
    const auth = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      headers: { apikey: ANON_KEY },
      data: { email: "cliente@demo-saint.test", password: PASSWORD },
    });
    const token = (await auth.json()).access_token as string;
    const headers = { authorization: `Bearer ${token}`, apikey: ANON_KEY };
    const ok = await request.get(
      `${SUPABASE_URL}/rest/v1/agent_releases?select=version&version=eq.8.0.0`,
      { headers },
    );
    expect(await ok.json()).toEqual([{ version: "8.0.0" }]);
    const secret = await request.get(
      `${SUPABASE_URL}/rest/v1/agent_releases?select=url,sha256,signature`,
      { headers },
    );
    expect(secret.ok()).toBeFalsy();
    const anon = await request.get(`${SUPABASE_URL}/rest/v1/agent_releases?select=version`, {
      headers: { apikey: ANON_KEY },
    });
    expect(anon.ok()).toBeFalsy();
  });
});
