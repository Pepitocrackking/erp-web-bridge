#!/usr/bin/env node
// Arma el paquete de instalación del agente para un comercio: un .zip con el ejecutable, los mapeos, `install.ps1`, un LEEME
// corto y un SHA256SUMS. Imprime la suma del .zip: mándala al instalador POR OTRO CANAL (no dentro del paquete), para que pueda
// comprobar que lo que recibió es lo que preparaste.
//
//   node scripts/build-agent-package.mjs --version 1.0.0 [--out dist/agent-package] [--exe ruta\erp-agent.exe]
//
//   --version  versión que lleva el ejecutable (-X ...version.Version). Obligatoria si no se da --exe.
//   --exe      usa este ejecutable en lugar de compilarlo (pruebas).
//   --out      carpeta de salida (por defecto dist/agent-package).
//
// El .zip no depende de ninguna herramienta externa: lo escribe este mismo archivo (formato ZIP con deflate).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION_PKG = "github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version.Version";

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Fecha y hora en formato MS-DOS, como las pide el ZIP. */
function dosDateTime(date) {
  const d = Math.max(date.getFullYear(), 1980);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((d - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Escribe un ZIP (deflate) en memoria. `entries`: [{ name: "carpeta/archivo", data: Buffer }]. */
export function zipFiles(entries, when = new Date()) {
  const { time, date } = dosDateTime(when);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data, { level: 9 });
    const useDeflate = packed.length < data.length;
    const body = useDeflate ? packed : data;
    const crc = crc32(data) >>> 0;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4); // versión necesaria
    header.writeUInt16LE(0x0800, 6); // nombres en UTF-8
    header.writeUInt16LE(useDeflate ? 8 : 0, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    chunks.push(header, nameBuf, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(useDeflate ? 8 : 0, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += header.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

const LEEME = (version) => `AGENTE DEL PUENTE ERP-WEB, version ${version}
==============================================

Este paquete instala el agente que lee el ERP del comercio (Saint, Odoo o Chrystal) y envia los cambios a la nube. El agente
solo hace conexiones de SALIDA por HTTPS: no hay que abrir ningun puerto en el router.

QUE NECESITAS ANTES
  1. Un equipo con Windows 10 / Server 2016 o mas nuevo y PowerShell 5.1 (viene con Windows).
  2. Permisos de administrador en ese equipo.
  3. La clave del agente de la tienda (la copia quien administra la tienda desde su panel) y la direccion de la API.
  4. Un usuario RESTRINGIDO del ERP para el agente. Nunca "sa". Lo crea el administrador de SQL Server con el script del
     paso 1 de docs/saint-pilot.md (solo lee los datos maestros y escribe borradores de pedido).
  5. Que este equipo llegue al servidor del ERP (nombre o IP y puerto) y a internet por el puerto 443.

COMO SE INSTALA
  1. Comprueba que el .zip que recibiste es el que se preparo: en PowerShell,
         Get-FileHash .\\erp-agent-${version}.zip -Algorithm SHA256
     y compara el resultado con la suma que te mando quien preparo el paquete (por otro medio, no dentro del zip).
  2. Descomprime el zip en una carpeta, por ejemplo C:\\Temp\\erp-agent.
  3. Abre PowerShell COMO ADMINISTRADOR en esa carpeta y ejecuta (cambia los datos por los tuyos):
         powershell -ExecutionPolicy Bypass -File .\\install.ps1 -ApiUrl https://api.tu-tienda.com -Erp saint -Server 192.168.1.10 -Database SAINT01 -User erp_agent
  4. El asistente te pide la clave del agente y la contrasena de la base (no se muestran al escribirlas), comprueba todo y,
     solo si todo esta bien, instala el servicio y espera a que la nube lo vea conectado.

PROBAR SIN INSTALAR
  Agrega -CheckOnly: hace todas las comprobaciones (API, ERP, permisos del usuario) y NO escribe nada. No necesita
  administrador.

QUE HACE (Y QUE NO)
  - Copia erp-agent.exe a C:\\Program Files\\ErpAgent y guarda la configuracion y los datos en C:\\ProgramData\\ErpAgent.
  - Los pedidos hacia el ERP quedan APAGADOS al instalar (el agente solo lee). Se activan despues, cuando el comercio lo
    apruebe, con orders.enabled: true en agent.yaml.
  - La clave y la contrasena se guardan cifradas con el equipo (DPAPI); nunca aparecen en pantalla ni en los registros.
  - No crea ni modifica nada en el ERP.

SI ALGO FALLA
  El asistente deshace lo que creo y explica el motivo. Guarda un registro (sin claves) en %TEMP%\\erp-agent-setup-*.log.
  Con -Keep no deshace nada, para poder investigar.

DESINSTALAR
  powershell -ExecutionPolicy Bypass -File .\\install.ps1 -Uninstall
  Quita el servicio y el ejecutable. La configuracion y los datos se CONSERVAN; para borrarlos tambien, agrega -RemoveData.

INTEGRIDAD
  El archivo SHA256SUMS permite al instalador detectar un paquete incompleto o danado. No prueba quien lo preparo: para eso
  sirve la suma del .zip del paso 1.
`;

/** Compila el agente para Windows con la versión fijada. */
export function buildExe(version, outFile) {
  execFileSync(
    "go",
    ["build", "-trimpath", "-ldflags", `-s -w -X ${VERSION_PKG}=${version}`, "-o", outFile, "./cmd/erp-agent"],
    { cwd: join(root, "packages", "erp-agent"), env: { ...process.env, CGO_ENABLED: "0", GOOS: "windows", GOARCH: "amd64" }, stdio: "inherit" },
  );
}

/**
 * Arma el paquete y devuelve { zipPath, zipSha256, size, files }. `exePath` evita compilar (pruebas). La carpeta raíz
 * dentro del zip es `erp-agent-<versión>/`, así al descomprimir no se riegan archivos.
 */
export function buildPackage({ version, outDir, exePath }) {
  if (!/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`versión inválida: ${version} (usa 1.2.3)`);
  const work = mkdtempSync(join(tmpdir(), "erp-agent-package-"));
  try {
    let exe = exePath;
    if (!exe) {
      exe = join(work, "erp-agent.exe");
      buildExe(version, exe);
    }
    const mappings = [
      ["infra/saint-sandbox/mapping.saint.yaml", "mappings/mapping.saint.yaml"],
      ["infra/odoo-sandbox/mapping.odoo.yaml", "mappings/mapping.odoo.yaml"],
      ["infra/chrystal-sandbox/mapping.chrystal.yaml", "mappings/mapping.chrystal.yaml"],
    ];
    const files = [
      { name: "erp-agent.exe", data: readFileSync(exe) },
      { name: "install.ps1", data: readFileSync(join(root, "scripts", "agent-package", "install.ps1")) },
      { name: "LEEME.txt", data: Buffer.from(LEEME(version), "utf8") },
      ...mappings.map(([src, name]) => ({ name, data: readFileSync(join(root, src)) })),
    ];
    const sums = files
      .map((f) => `${sha256(f.data)} *${f.name}`)
      .sort((a, b) => a.split("*")[1].localeCompare(b.split("*")[1]))
      .join("\n");
    files.push({ name: "SHA256SUMS", data: Buffer.from(sums + "\n", "utf8") });

    const top = `erp-agent-${version}`;
    const when = process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000) : new Date();
    const zip = zipFiles(files.map((f) => ({ name: `${top}/${f.name}`, data: f.data })), when);
    mkdirSync(outDir, { recursive: true });
    const zipPath = join(outDir, `${top}.zip`);
    writeFileSync(zipPath, zip);
    return { zipPath, zipSha256: sha256(zip), size: zip.length, files: files.map((f) => f.name) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const arg = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const version = arg("--version", null);
  const exe = arg("--exe", null);
  if (!version) {
    console.error("ERROR: falta --version (por ejemplo 1.0.0)");
    process.exit(2);
  }
  if (exe && !existsSync(exe)) {
    console.error(`ERROR: no existe ${exe}`);
    process.exit(2);
  }
  try {
    const r = buildPackage({ version, outDir: resolve(root, arg("--out", "dist/agent-package")), exePath: exe ? resolve(exe) : null });
    console.log(`Paquete: ${r.zipPath} (${(r.size / 1024 / 1024).toFixed(1)} MB)`);
    console.log(`Archivos: ${r.files.join(", ")}`);
    console.log(`SHA-256 del zip: ${r.zipSha256}`);
    console.log("Mándale esta suma al instalador por OTRO canal (WhatsApp, llamada): no la pongas dentro del paquete.");
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exit(1);
  }
}
