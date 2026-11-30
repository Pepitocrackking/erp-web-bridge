import { expect, test, type Page } from "@playwright/test";

/** Variables que son secretos: su valor no puede aparecer jamás en lo que el navegador descarga. */
const SECRET_NAMES = [
  "DATABASE_URL",
  "SUPABASE_JWT_SECRET",
  "WHATSAPP_ACCESS_TOKEN",
  "SUPABASE_ACCESS_TOKEN",
  "SUPABASE_DB_PASSWORD",
  "VERCEL_TOKEN",
  "INTERNAL_TICK_SECRET",
  "AGENT_API_KEY",
  "ADMIN_PASSWORD",
  "BUYER_PASSWORD",
];

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test("ningún secreto llega al navegador (JavaScript ni HTML), y las variables públicas sí están incrustadas", async ({
  page,
}) => {
  const bodies: string[] = [];
  let scripts = 0;
  page.on("response", async (res) => {
    const type = res.headers()["content-type"] ?? "";
    if (!/javascript|html|json/.test(type)) return;
    try {
      const text = await res.text();
      bodies.push(text);
      if (/javascript/.test(type)) scripts++;
    } catch {
      /* redirecciones y respuestas sin cuerpo */
    }
  });

  // Páginas públicas, catálogo y carrito del comprador, y panel del administrador: todos los trozos de JS.
  await page.goto("/login");
  await page.goto("/registro");
  await login(page, process.env.BUYER_EMAIL!, process.env.BUYER_PASSWORD!);
  await page.goto("/catalogo");
  await page.goto("/carrito");
  await page.context().clearCookies();
  await login(page, process.env.ADMIN_EMAIL!, process.env.ADMIN_PASSWORD!);
  for (const p of ["/admin", "/admin/solicitudes", "/admin/precios", "/admin/notificaciones"]) {
    await page.goto(p);
  }
  await page.waitForLoadState("networkidle");

  const all = bodies.join("\n");
  expect(scripts, "trozos de JavaScript analizados").toBeGreaterThan(5);

  const leaked = SECRET_NAMES.filter((n) => {
    const v = process.env[n];
    return v && v.length >= 8 && all.includes(v);
  });
  expect(leaked, "secretos hallados en lo que descarga el navegador").toEqual([]);

  // Contraprueba: lo público SÍ está (si no, el análisis no estaría mirando el código correcto).
  expect(all, "URL pública de Supabase incrustada").toContain(
    process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/^https?:\/\//, ""),
  );
  expect(all, "clave anon incrustada").toContain(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  console.log(
    `analizados ${bodies.length} cuerpos (${scripts} de JavaScript, ${(all.length / 1024).toFixed(0)} KiB)`,
  );
});
