import { createHash } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config";
import { DatabaseService } from "../database/database.module";

/** Demasiados pedidos por esta cédula, este teléfono o esta tienda: 429 con `Retry-After`. */
export class PublicOrderRateLimited extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    // El mismo texto para los tres límites: no dice cuál saltó (ni, por tanto, si un documento ya se usó mucho).
    super(
      {
        statusCode: 429,
        message: "Demasiados pedidos. Intenta más tarde.",
        error: "Too Many Requests",
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/** Clave de conteo: la cédula y el teléfono NO se guardan en claro; el hash lleva la tienda para no mezclar tiendas. */
export function limiterKey(kind: "doc" | "phone" | "org", orgId: string, value = ""): string {
  const hash = createHash("sha256").update(`${orgId}|${kind}|${value}`).digest("hex").slice(0, 32);
  return `pub:${kind}:${hash}`;
}

/**
 * Límites de los pedidos públicos por cédula, teléfono y tienda, contados en `private.rate_limit_hits` (la misma tabla
 * del rate limiting por IP: compartida entre instancias y limpiada por `pg_cron`).
 *
 * Primero se cuentan cédula y teléfono; solo si los dos pasan se cuenta la tienda. Así quien insiste con la misma
 * cédula o teléfono se frena a sí mismo sin gastar el tope de la tienda (que, si no, se podría agotar a propósito para
 * que nadie más pida).
 */
@Injectable()
export class PublicOrderLimiter {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: DatabaseService,
  ) {}

  async consume(orgId: string, document: string, phone: string): Promise<void> {
    const c = this.config.publicOrders;
    const docKey = limiterKey("doc", orgId, document);
    const phoneKey = limiterKey("phone", orgId, phone);
    const first = await this.hit([docKey, phoneKey], c.windowSeconds);
    const over = [
      first.get(docKey)!.hits > c.docLimit ? first.get(docKey)!.ttl : 0,
      first.get(phoneKey)!.hits > c.phoneLimit ? first.get(phoneKey)!.ttl : 0,
    ].filter((n) => n > 0);
    if (over.length > 0) throw new PublicOrderRateLimited(Math.max(...over));

    const orgKey = limiterKey("org", orgId);
    const second = await this.hit([orgKey], c.windowSeconds);
    if (second.get(orgKey)!.hits > c.orgLimit) {
      throw new PublicOrderRateLimited(second.get(orgKey)!.ttl);
    }
  }

  /** Suma un golpe a cada clave (ventana fija, un solo UPSERT atómico) y devuelve el total y los segundos que faltan. */
  private async hit(
    keys: string[],
    windowSeconds: number,
  ): Promise<Map<string, { hits: number; ttl: number }>> {
    const { rows } = await this.db.pool.query<{ key: string; hits: number; ttl: number }>(
      `INSERT INTO private.rate_limit_hits AS r (key, hits, expires_at)
       SELECT k, 1, now() + $2 * interval '1 second' FROM unnest($1::text[]) AS k
       ON CONFLICT (key) DO UPDATE
          SET hits       = CASE WHEN r.expires_at <= now() THEN 1 ELSE r.hits + 1 END,
              expires_at = CASE WHEN r.expires_at <= now()
                                THEN now() + $2 * interval '1 second' ELSE r.expires_at END
       RETURNING r.key, r.hits, GREATEST(1, ceil(extract(epoch FROM (r.expires_at - now()))))::int AS ttl`,
      [keys, windowSeconds],
    );
    return new Map(rows.map((r) => [r.key, { hits: r.hits, ttl: r.ttl }]));
  }
}
