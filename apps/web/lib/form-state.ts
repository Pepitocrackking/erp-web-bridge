/** Estado que devuelven las acciones de servidor de los formularios (useActionState). */
export interface FormState<Fields = never> {
  error: string | null;
  info?: string | null;
  /** Lo que el usuario envió, para que el formulario lo conserve tras un error. */
  fields?: Fields;
}
