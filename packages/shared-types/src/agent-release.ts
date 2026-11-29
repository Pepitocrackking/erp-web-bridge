import { z } from "zod";

/**
 * Publicación y actualización automática del agente (Fase 11).
 *
 * Una «release» es un ejecutable del agente para una plataforma. La API publica el manifiesto de
 * la más reciente; el agente lo descarga, comprueba el SHA-256 y la firma Ed25519 y solo entonces
 * lo prepara. La clave pública vive en la configuración del agente: quien controle la API (o el
 * servidor de descargas) NO puede hacer que un agente ejecute algo que no firmó el publicador.
 */

/** Versión semver (con prerelease opcional): `1.2.3`, `2.0.0-rc.1`, `0.0.0-dev`. */
export const AGENT_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export const agentVersionSchema = z
  .string()
  .max(64)
  .regex(AGENT_VERSION_PATTERN, "versión semver no válida");

/** `windows-amd64`, `linux-amd64`... (GOOS-GOARCH del agente). */
export const agentPlatformSchema = z
  .string()
  .regex(/^[a-z0-9]{2,16}-[a-z0-9]{2,16}$/, "plataforma no válida (ej.: windows-amd64)");

/** Máximo que se acepta descargar: un agente son ~20 MB. */
export const AGENT_RELEASE_MAX_BYTES = 200 * 1024 * 1024;

/** Lo que firma el publicador y comprueba el agente. */
export const agentReleaseSchema = z.strictObject({
  version: agentVersionSchema,
  platform: agentPlatformSchema,
  /** De dónde bajar el ejecutable: https (o http hacia localhost, solo para pruebas). */
  url: z.url().max(2048),
  /** SHA-256 del ejecutable, en hexadecimal minúscula. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "SHA-256 en hexadecimal minúscula"),
  size_bytes: z.number().int().positive().max(AGENT_RELEASE_MAX_BYTES),
  /** Firma Ed25519 (base64) del mensaje `releaseSignatureMessage`. */
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/, "firma Ed25519 en base64"),
  notes: z.string().max(2000).nullable(),
  published_at: z.iso.datetime(),
});
export type AgentRelease = z.infer<typeof agentReleaseSchema>;

/** Respuesta de GET /v1/agent/manifest: la última release de la plataforma o `null`. */
export const agentManifestResponseSchema = z.strictObject({
  release: agentReleaseSchema.nullable(),
});
export type AgentManifestResponse = z.infer<typeof agentManifestResponseSchema>;

/** Query de GET /v1/agent/manifest. */
export const agentManifestQuerySchema = z.strictObject({
  platform: agentPlatformSchema,
  /** Versión que corre el agente (informativa: la API siempre devuelve la más reciente). */
  current: agentVersionSchema.optional(),
});
export type AgentManifestQuery = z.infer<typeof agentManifestQuerySchema>;

/**
 * Mensaje que se firma. La URL NO entra: puede cambiar de servidor sin refirmar, porque el
 * binario que se descargue tiene que coincidir con el SHA-256 y el tamaño firmados.
 * El mismo formato lo reproduce el agente en Go (`internal/update`), con los mismos vectores.
 */
export function releaseSignatureMessage(r: {
  version: string;
  platform: string;
  sha256: string;
  size_bytes: number;
}): string {
  return `erp-agent-release/v1\n${r.version}\n${r.platform}\n${r.sha256}\n${r.size_bytes}\n`;
}

interface ParsedVersion {
  core: [number, number, number];
  pre: string[];
}

function parseVersion(v: string): ParsedVersion {
  const m = AGENT_VERSION_PATTERN.exec(v);
  if (!m) throw new RangeError(`Versión no válida: ${v}`);
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split(".") : [],
  };
}

/** Compara dos versiones semver: negativo si a < b, 0 si iguales, positivo si a > b. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    const d = pa.core[i]! - pb.core[i]!;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  // Una versión sin prerelease es MAYOR que la misma con prerelease.
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const n = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < n; i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn) return -1; // los identificadores numéricos van antes que los alfanuméricos
    if (yn) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
