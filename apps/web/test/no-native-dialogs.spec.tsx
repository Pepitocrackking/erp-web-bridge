/**
 * Guarda de la tarea 17.4: la web no usa los diálogos del navegador (`alert()`, `confirm()`,
 * `prompt()`). Los avisos van con `notify`/`Alert` y las confirmaciones con `useConfirm`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..");
const SOURCE_DIRS = ["app", "components", "lib"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** `alert(`, `confirm(` o `prompt(` como llamada global o de `window`, no `useConfirm(` ni `.alert(`. */
const NATIVE_DIALOG = /(?<![\w.$])(?:window\.)?(?:alert|confirm|prompt)\s*\(/;

describe("sin diálogos nativos del navegador", () => {
  const files = SOURCE_DIRS.flatMap((d) => sourceFiles(join(ROOT, d)));

  it("hay código que revisar", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("ninguna pantalla ni componente llama a alert(), confirm() o prompt()", () => {
    const offenders = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((text, i) => ({ file: relative(ROOT, file), line: i + 1, text }))
        .filter(({ text }) => !text.trim().startsWith("//") && NATIVE_DIALOG.test(text))
        .map(({ file, line, text }) => `${file}:${line}: ${text.trim()}`),
    );
    expect(offenders).toEqual([]);
  });

  it("la expresión detecta lo que debe y deja pasar lo demás (prueba de la prueba)", () => {
    for (const bad of [
      "alert('x')",
      "window.confirm('x')",
      "if (confirm(msg)) go()",
      "prompt ('x')",
    ]) {
      expect(NATIVE_DIALOG.test(bad)).toBe(true);
    }
    for (const ok of [
      "const ask = useConfirm();",
      "if (await ask({ title })) go()",
      "notify.error('x')",
      "toast.alert(x)",
      "const confirmed = true;",
    ]) {
      expect(NATIVE_DIALOG.test(ok)).toBe(false);
    }
  });
});
