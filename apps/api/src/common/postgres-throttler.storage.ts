import { Logger } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import type { Pool } from "pg";

type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage["increment"]>>;

/**
 * Almacén de contadores del rate limiting en PostgreSQL, compartido por todas las instancias de la API
 * (el de `@nestjs/throttler` es en memoria y por proceso: no sirve en funciones sin servidor).
 *
 * Ventana fija por clave con un único UPSERT atómico: si la fila venció, la ventana se reinicia con este golpe;
 * si no, se suma. Así dos instancias concurrentes nunca pisan el contador del otro. Una clave pasa a «bloqueada»
 * cuando supera el límite y lo sigue hasta que termina la ventana (equivale al bloqueo por defecto de Throttler).
 *
 * Si la base falla, se deja pasar la petición (y se avisa en el registro): esta capa frena abusos, y la petición
 * que sigue necesita la misma base de todos modos; cerrarla aquí solo convertiría una caída en un corte total.
 */
export class PostgresThrottlerStorage implements ThrottlerStorage {
  private readonly log = new Logger(PostgresThrottlerStorage.name);
  private lastWarnAt = 0;

  constructor(private readonly pool: Pick<Pool, "query">) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    _blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    try {
      const { rows } = await this.pool.query<{ hits: number; ttl_ms: number }>(
        `INSERT INTO private.rate_limit_hits AS r (key, hits, expires_at)
         VALUES ($1, 1, now() + $2 * interval '1 millisecond')
         ON CONFLICT (key) DO UPDATE
            SET hits       = CASE WHEN r.expires_at <= now() THEN 1 ELSE r.hits + 1 END,
                expires_at = CASE WHEN r.expires_at <= now()
                                  THEN now() + $2 * interval '1 millisecond'
                                  ELSE r.expires_at END
         RETURNING r.hits, (extract(epoch FROM (r.expires_at - now())) * 1000)::int AS ttl_ms`,
        [`${throttlerName}:${key}`, ttl],
      );
      const hits = rows[0].hits;
      const secondsLeft = Math.max(1, Math.ceil(rows[0].ttl_ms / 1000));
      const isBlocked = hits > limit;
      return {
        totalHits: hits,
        timeToExpire: secondsLeft,
        isBlocked,
        timeToBlockExpire: isBlocked ? secondsLeft : 0,
      };
    } catch (err) {
      const now = Date.now();
      if (now - this.lastWarnAt > 60_000) {
        this.lastWarnAt = now;
        this.log.warn(
          `El rate limiting compartido falló, se deja pasar: ${(err as Error).message}`,
        );
      }
      return {
        totalHits: 1,
        timeToExpire: Math.ceil(ttl / 1000),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }
}
