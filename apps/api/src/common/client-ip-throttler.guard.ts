import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { Inject, Injectable } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import { APP_CONFIG, type AppConfig } from "../config";

/** Comparación en tiempo constante de dos textos de cualquier largo (se comparan sus SHA-256). */
function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
}

type Req = { path?: string; ip?: string; ips?: string[]; headers: Record<string, unknown> };

/**
 * Límite por IP que cuenta por VISITANTE en las rutas públicas aunque la llame el servidor de la web.
 *
 * La página pública (Next) llama a la API desde su servidor, y sin ayuda todos los visitantes de una tienda compartirían
 * la IP del servidor y también su cupo. Entonces la web manda `x-client-ip` (la IP del visitante) junto con
 * `x-web-secret` (el secreto compartido `WEB_FORWARD_SECRET`). La cabecera solo se cree en `/v1/public/*`, solo si el
 * secreto coincide y solo si es una IP válida; en cualquier otro caso se cuenta la IP de la conexión, como siempre. Sin
 * el secreto configurado, la cabecera no sirve para nada (no se puede falsificar el cupo de otro).
 */
@Injectable()
export class ClientIpThrottlerGuard extends ThrottlerGuard {
  @Inject(APP_CONFIG) private readonly appConfig!: AppConfig;

  protected override getTracker(req: Record<string, unknown>): Promise<string> {
    const r = req as unknown as Req;
    const secret = this.appConfig.webForwardSecret;
    if (secret && r.path?.startsWith("/v1/public/")) {
      const sent = r.headers["x-web-secret"];
      const ip = r.headers["x-client-ip"];
      if (
        typeof sent === "string" &&
        typeof ip === "string" &&
        isIP(ip.trim()) !== 0 &&
        sameSecret(sent, secret)
      ) {
        return Promise.resolve(`web:${ip.trim()}`);
      }
    }
    return Promise.resolve(r.ips && r.ips.length > 0 ? r.ips[0]! : (r.ip ?? ""));
  }
}
