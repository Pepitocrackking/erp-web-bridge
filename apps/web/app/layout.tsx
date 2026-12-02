import "./globals.css";
import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { UiProvider } from "../components/ui";
import { IdleGuard } from "./idle-guard";
import { OfflineBanner, RegisterServiceWorker } from "./pwa";

export const metadata: Metadata = {
  title: "ERP Web Bridge",
  applicationName: "ERP Web Bridge",
  appleWebApp: { capable: true, title: "ERP Bridge", statusBarStyle: "default" },
  formatDetection: { telephone: false },
  // Sin esto el navegador pide /favicon.ico y recibe 404 en cada página (cuenta como error de consola).
  icons: {
    icon: [{ url: "/pwa-icon/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: "/pwa-icon/icon-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#047857",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // El nonce de la CSP cambia en cada petición: las páginas se generan en cada visita (no se prerrenderizan), si no
  // llevarían un nonce viejo y el navegador bloquearía sus scripts. Ver lib/csp.ts.
  await connection();
  return (
    <html lang="es">
      <body>
        <UiProvider>
          <OfflineBanner />
          {children}
          <RegisterServiceWorker />
          <IdleGuard />
        </UiProvider>
      </body>
    </html>
  );
}
