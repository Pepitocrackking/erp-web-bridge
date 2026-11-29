import { createPublicKey, verify } from "node:crypto";
import {
  agentManifestQuerySchema,
  agentReleaseSchema,
  compareVersions,
  releaseSignatureMessage,
} from "./index";

// Vector compartido con el agente Go (internal/update): clave de semilla 0x07 repetida.
export const VECTOR = {
  pub: "6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=",
  sig: "5vkaC4GIx3PyGfYuRM69aPPbr2YpzRj11mDbFMXmDOzfSoQiPW/lYXjGo7ZMR+x9SDT68dX0Dp1lX44TzayUDg==",
  release: {
    version: "2.0.0",
    platform: "windows-amd64",
    sha256: "ab".repeat(32),
    size_bytes: 1234,
  },
  message: `erp-agent-release/v1\n2.0.0\nwindows-amd64\n${"ab".repeat(32)}\n1234\n`,
};

describe("releaseSignatureMessage", () => {
  it("tiene el formato exacto que reproduce el agente", () => {
    expect(releaseSignatureMessage(VECTOR.release)).toBe(VECTOR.message);
  });

  it("la firma del vector verifica con la clave del vector, y deja de verificar si algo cambia", () => {
    const der = Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(VECTOR.pub, "base64"),
    ]);
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    const sig = Buffer.from(VECTOR.sig, "base64");
    expect(verify(null, Buffer.from(releaseSignatureMessage(VECTOR.release)), key, sig)).toBe(true);
    for (const changed of [
      { ...VECTOR.release, version: "2.0.1" },
      { ...VECTOR.release, platform: "linux-amd64" },
      { ...VECTOR.release, sha256: "cd".repeat(32) },
      { ...VECTOR.release, size_bytes: 1235 },
    ]) {
      expect(verify(null, Buffer.from(releaseSignatureMessage(changed)), key, sig)).toBe(false);
    }
  });
});

describe("compareVersions", () => {
  const order = [
    "0.0.0-dev",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.2.0",
    "1.10.0",
    "2.0.0",
  ];

  it("ordena como semver (el ejemplo oficial de la especificación)", () => {
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < order.length; j++) {
        const got = Math.sign(compareVersions(order[i]!, order[j]!));
        expect(got).toBe(Math.sign(i - j));
      }
    }
  });

  it("compara números y no texto (1.10.0 > 1.9.0)", () => {
    expect(compareVersions("1.10.0", "1.9.0")).toBe(1);
  });

  it("rechaza lo que no es una versión", () => {
    for (const bad of ["", "1", "1.2", "v1.2.3", "01.2.3", "1.2.3.4", "1.2.3-"]) {
      expect(() => compareVersions(bad, "1.0.0")).toThrow(RangeError);
    }
  });
});

describe("contratos de la release", () => {
  const release = {
    ...VECTOR.release,
    url: "https://descargas.example.com/erp-agent-2.0.0.exe",
    signature: VECTOR.sig,
    notes: null,
    published_at: "2026-11-29T12:00:00.000Z",
  };

  it("acepta una release válida y rechaza campos extra, hash o firma mal formados", () => {
    expect(agentReleaseSchema.safeParse(release).success).toBe(true);
    expect(agentReleaseSchema.safeParse({ ...release, extra: 1 }).success).toBe(false);
    expect(agentReleaseSchema.safeParse({ ...release, sha256: "AB".repeat(32) }).success).toBe(
      false,
    );
    expect(agentReleaseSchema.safeParse({ ...release, sha256: "ab" }).success).toBe(false);
    expect(agentReleaseSchema.safeParse({ ...release, signature: "xx" }).success).toBe(false);
    expect(agentReleaseSchema.safeParse({ ...release, size_bytes: 0 }).success).toBe(false);
    expect(agentReleaseSchema.safeParse({ ...release, url: "no-es-url" }).success).toBe(false);
  });

  it("valida la query del manifiesto", () => {
    expect(agentManifestQuerySchema.safeParse({ platform: "windows-amd64" }).success).toBe(true);
    expect(
      agentManifestQuerySchema.safeParse({ platform: "windows-amd64", current: "1.0.0" }).success,
    ).toBe(true);
    expect(agentManifestQuerySchema.safeParse({ platform: "../etc" }).success).toBe(false);
    expect(agentManifestQuerySchema.safeParse({ platform: "windows-amd64", x: 1 }).success).toBe(
      false,
    );
  });
});
