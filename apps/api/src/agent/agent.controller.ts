import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from "@nestjs/common";
import {
  agentManifestQuerySchema,
  agentManifestResponseSchema,
  compareVersions,
  type AgentManifestQuery,
  type AgentManifestResponse,
  agentStatusSchema,
  heartbeatResponseSchema,
  heartbeatSchema,
  type AgentStatus,
  type Heartbeat,
  type HeartbeatResponse,
} from "@erp-web-bridge/shared-types";
import { Agent, ApiKeyGuard, type AgentContext } from "../auth/auth.guards";
import { ApiEndpoint } from "../common/openapi";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DatabaseService } from "../database/database.module";

@Controller("v1/agent")
@UseGuards(ApiKeyGuard)
export class AgentController {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Latido del agente local. Actualiza `last_heartbeat_at` y `agent_version` de SU organización
   * (la de la x-api-key). Solo si reporta `last_error` deja además una fila en `sync_logs`: un
   * latido por minuto y organización llenaría la bitácora sin aportar nada.
   */
  @Post("heartbeat")
  @ApiEndpoint({
    tag: "agent",
    summary: "Latido del agente local",
    description:
      "Registra que el agente sigue vivo (última hora y versión). Solo deja una fila en sync_logs " +
      "si reporta last_error.",
    auth: "agent",
    body: heartbeatSchema,
    response: { status: 200, description: "Latido registrado", schema: heartbeatResponseSchema },
    errors: [400],
  })
  @HttpCode(200)
  async heartbeat(
    @Agent() agent: AgentContext,
    @Body(new ZodValidationPipe(heartbeatSchema)) body: Heartbeat,
  ): Promise<HeartbeatResponse> {
    const client = await this.db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE public.organizations
            SET last_heartbeat_at = now(), agent_version = $2,
                agent_update_note = CASE WHEN $3::boolean THEN $4 ELSE agent_update_note END
          WHERE id = $1`,
        [agent.orgId, body.agent_version, body.update_note !== undefined, body.update_note ?? null],
      );
      if (body.last_error) {
        await client.query(
          `INSERT INTO public.sync_logs (org_id, direction, entity, records_processed, status, error_detail)
           VALUES ($1, 'erp_to_cloud', 'heartbeat', 0, 'error', $2)`,
          [agent.orgId, body.last_error],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    return { ok: true, server_time: new Date().toISOString() };
  }

  /**
   * Lo que la nube sabe del agente de SU organización (la de la x-api-key): versión, último latido y última
   * sincronización, con la hora del servidor. Solo lectura; lo usa el instalador para confirmar que el servicio quedó
   * conectado.
   */
  @Get("status")
  @ApiEndpoint({
    tag: "agent",
    summary: "Estado del agente según la nube",
    description:
      "Devuelve la versión, la hora del último latido y de la última sincronización de la organización de la clave, " +
      "más la hora del servidor (para comparar sin depender del reloj del equipo).",
    auth: "agent",
    response: { status: 200, description: "Estado del agente", schema: agentStatusSchema },
  })
  async status(@Agent() agent: AgentContext): Promise<AgentStatus> {
    const { rows } = await this.db.pool.query<{
      agent_version: string | null;
      last_heartbeat_at: Date | null;
      last_sync_at: Date | null;
      now: Date;
    }>(
      `SELECT agent_version, last_heartbeat_at, last_sync_at, now() AS now
         FROM public.organizations WHERE id = $1`,
      [agent.orgId],
    );
    const row = rows[0]!;
    return {
      server_time: row.now.toISOString(),
      agent_version: row.agent_version,
      last_heartbeat_at: row.last_heartbeat_at?.toISOString() ?? null,
      last_sync_at: row.last_sync_at?.toISOString() ?? null,
    };
  }

  /**
   * Manifiesto de la última release activa del agente para una plataforma. Es el mismo para todas
   * las organizaciones; la clave solo sirve para que no lo consulte cualquiera. El agente decide si
   * le conviene (versión mayor que la suya) y verifica hash y firma: aquí nada se ejecuta.
   */
  @Get("manifest")
  @ApiEndpoint({
    tag: "agent",
    summary: "Última versión publicada del agente",
    description:
      "Devuelve la release activa más reciente de la plataforma (versión, URL, SHA-256, tamaño y " +
      "firma Ed25519), o release: null si no hay ninguna.",
    auth: "agent",
    response: {
      status: 200,
      description: "Manifiesto",
      schema: agentManifestResponseSchema,
    },
    errors: [400],
  })
  async manifest(
    @Query(new ZodValidationPipe(agentManifestQuerySchema)) query: AgentManifestQuery,
  ): Promise<AgentManifestResponse> {
    const { rows } = await this.db.pool.query<{
      version: string;
      platform: string;
      url: string;
      sha256: string;
      size_bytes: string;
      signature: string;
      notes: string | null;
      created_at: Date;
    }>(
      `SELECT version, platform, url, sha256, size_bytes::text AS size_bytes, signature, notes, created_at
         FROM public.agent_releases WHERE platform = $1 AND is_active`,
      [query.platform],
    );
    // El orden semver (1.10.0 > 1.9.0, la estable > su prerelease) se resuelve con el mismo código
    // que usa el panel; no se confía en ORDER BY sobre texto.
    const latest = rows.reduce<(typeof rows)[number] | null>(
      (best, r) => (best === null || compareVersions(r.version, best.version) > 0 ? r : best),
      null,
    );
    return {
      release: latest && {
        version: latest.version,
        platform: latest.platform,
        url: latest.url,
        sha256: latest.sha256,
        size_bytes: Number(latest.size_bytes),
        signature: latest.signature,
        notes: latest.notes,
        published_at: latest.created_at.toISOString(),
      },
    };
  }
}
