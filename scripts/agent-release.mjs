#!/usr/bin/env node
// Publicación de releases del agente (Fase 11). La corre quien opera la plataforma, NUNCA el agente.
//
//   node scripts/agent-release.mjs keygen [--out <carpeta>]
//       Crea un par Ed25519: <carpeta>/agent-release.key (PRIVADA: no se versiona ni se comparte) y
//       muestra la clave pública en base64 para `update.public_key` del agent.yaml.
//   node scripts/agent-release.mjs publish --exe <ruta> --version <x.y.z> --url <https://...> --key <archivo>
//                                          [--platform windows-amd64] [--notes "texto"] [--db <url>]
//       Calcula SHA-256 y tamaño, firma y registra la release. La URL es donde el agente descargará el
//       ejecutable (el archivo ya debe estar publicado allí o publicarse después de este comando).
//   node scripts/agent-release.mjs retire --version <x.y.z> [--platform windows-amd64] [--db <url>]
//       Deja de ofrecer una release (los agentes que ya la tienen no se tocan).
//   node scripts/agent-release.mjs list [--db <url>]
//
// Base de datos: --db, o DATABASE_URL, o la de Supabase local. Solo módulos de Node más `pg`.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const PLATFORM = /^[a-z0-9]{2,16}-[a-z0-9]{2,16}$/;
const MAX_BYTES = 200 * 1024 * 1024;

/** Lo que se firma. Idéntico a `releaseSignatureMessage` (shared-types) y a `update.Message` (Go). */
export function signatureMessage({ version, platform, sha256, sizeBytes }) {
  return `erp-agent-release/v1\n${version}\n${platform}\n${sha256}\n${sizeBytes}\n`;
}

/** Par de claves Ed25519: privada en PEM (PKCS#8) y pública en base64 de 32 bytes. */
export function generateKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privatePem: privateKey.export({ format: "pem", type: "pkcs8" }),
    publicBase64: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
  };
}

/** Clave pública en base64 a partir de la privada en PEM. */
export function publicKeyOf(privatePem) {
  const pub = createPublicKey(createPrivateKey(privatePem));
  return pub.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
}

/** Arma y firma una release a partir del ejecutable. */
export function buildRelease({ exePath, version, platform = "windows-amd64", url, notes = null, privatePem }) {
  if (!VERSION.test(version)) throw new Error(`versión no válida: ${version}`);
  if (!PLATFORM.test(platform)) throw new Error(`plataforma no válida: ${platform}`);
  if (!/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(url)) {
    throw new Error("la URL debe ser https (http solo hacia localhost, para pruebas)");
  }
  const bytes = readFileSync(exePath);
  if (bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error(`tamaño no válido: ${bytes.length} bytes`);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const message = signatureMessage({ version, platform, sha256, sizeBytes: bytes.length });
  const signature = sign(null, Buffer.from(message), createPrivateKey(privatePem)).toString("base64");
  return { version, platform, url, sha256, size_bytes: bytes.length, signature, notes };
}

async function withDb(url, fn) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function publishRelease(dbUrl, release) {
  return withDb(dbUrl, async (c) => {
    const r = await c.query(
      `INSERT INTO public.agent_releases (version, platform, url, sha256, size_bytes, signature, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        release.version,
        release.platform,
        release.url,
        release.sha256,
        release.size_bytes,
        release.signature,
        release.notes,
      ],
    );
    return r.rows[0].id;
  });
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) out[a.slice(2)] = true;
      else {
        out[a.slice(2)] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

function need(args, name) {
  const v = args[name];
  if (typeof v !== "string" || v === "") throw new Error(`falta --${name}`);
  return v;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const args = parseArgs(rest);
  const db = (typeof args.db === "string" && args.db) || process.env.DATABASE_URL || DEFAULT_DB;
  switch (cmd) {
    case "keygen": {
      const dir = typeof args.out === "string" ? args.out : ".agent-keys";
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "agent-release.key");
      try {
        statSync(file);
        throw new Error(`ya existe ${file}: no se sobrescribe (bórralo a mano si de verdad quieres otra clave)`);
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      const { privatePem, publicBase64 } = generateKeys();
      writeFileSync(file, privatePem, { mode: 0o600 });
      console.log(`clave privada: ${file}  (SECRETA: quien la tenga puede firmar actualizaciones)`);
      console.log(`clave pública (update.public_key del agent.yaml):\n${publicBase64}`);
      return 0;
    }
    case "publish": {
      const privatePem = readFileSync(need(args, "key"), "utf8");
      const release = buildRelease({
        exePath: need(args, "exe"),
        version: need(args, "version"),
        platform: typeof args.platform === "string" ? args.platform : undefined,
        url: need(args, "url"),
        notes: typeof args.notes === "string" ? args.notes : null,
        privatePem,
      });
      const id = await publishRelease(db, release);
      console.log(`release ${release.version} (${release.platform}) publicada: ${id}`);
      console.log(`sha256 ${release.sha256}  tamaño ${release.size_bytes}`);
      console.log(`clave pública que la verifica: ${publicKeyOf(privatePem)}`);
      return 0;
    }
    case "retire": {
      const version = need(args, "version");
      const platform = typeof args.platform === "string" ? args.platform : "windows-amd64";
      const n = await withDb(
        db,
        async (c) =>
          (
            await c.query(
              "UPDATE public.agent_releases SET is_active = false WHERE version = $1 AND platform = $2",
              [version, platform],
            )
          ).rowCount,
      );
      console.log(n ? `release ${version} (${platform}) retirada` : "no existe esa release");
      return n ? 0 : 1;
    }
    case "list": {
      const rows = await withDb(
        db,
        async (c) =>
          (
            await c.query(
              "SELECT version, platform, is_active, size_bytes, created_at FROM public.agent_releases ORDER BY created_at",
            )
          ).rows,
      );
      for (const r of rows) {
        console.log(
          `${r.version}\t${r.platform}\t${r.is_active ? "activa" : "retirada"}\t${r.size_bytes} B\t${r.created_at.toISOString()}`,
        );
      }
      if (rows.length === 0) console.log("(sin releases)");
      return 0;
    }
    default:
      console.error("uso: agent-release.mjs keygen | publish | retire | list   (ver la cabecera del archivo)");
      return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error("error:", err.message);
      process.exit(1);
    },
  );
}
