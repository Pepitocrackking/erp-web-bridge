import { createHash, timingSafeEqual } from "node:crypto";
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config";

export const TICK_SECRET_HEADER = "x-internal-secret";

/**
 * Protege los endpoints internos con un secreto compartido (cabecera `x-internal-secret`), que solo
 * conocen la API y el planificador (`pg_cron` + `pg_net` en Supabase).
 *
 * - Sin secreto configurado, los endpoints no existen (404): un despliegue olvidado no queda abierto.
 * - Cabecera ausente o incorrecta: también 404 (y no 401), para no revelar que la ruta existe.
 * - La comparación es en tiempo constante: se comparan los SHA-256 de ambos (siempre 32 bytes), así
 *   que ni la longitud ni el contenido del secreto se filtran por el tiempo de respuesta.
 */
@Injectable()
export class InternalTickGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.internal.tickSecret;
    const header = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
      .headers[TICK_SECRET_HEADER];
    const given = typeof header === "string" ? header : "";
    const a = createHash("sha256").update(given).digest();
    const b = createHash("sha256")
      .update(expected ?? "")
      .digest();
    const equal = timingSafeEqual(a, b);
    if (!expected || !given || !equal) throw new NotFoundException();
    return true;
  }
}
