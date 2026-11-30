/** Navegación completa del navegador (recarga). Aislada para poder simularla en las pruebas. */
export function hardNavigate(url: string): void {
  window.location.assign(url);
}
