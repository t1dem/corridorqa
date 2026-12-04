import type { Metadata, Viewport } from "next";
import { Geist, JetBrains_Mono } from "next/font/google";
import Script from "next/script";
import { SIGNED_IN_SCRIPT } from "@/components/providers/signed-in-hint";
import { THEME_SCRIPT } from "./app/_client/shell/theme";
import "./globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#09090B"/><path d="M6 12.5V6h6.5M26 19.5V26h-6.5" fill="none" stroke="#F5F5F4" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><rect x="12.25" y="9.25" width="7.5" height="13.5" rx="2" fill="#F5F5F4"/></svg>',
  );

export const metadata: Metadata = {
  title: "CorridorQA · Real-phone QA, paid in local currency",
  description:
    "CorridorQA hires local testers on live phones in Brazil, Nigeria and Indonesia, verifies the screenshot, blocks prompt injections, and pays in local stablecoins on Celo under an Altana spend cap.",
  icons: { icon: FAVICON },
};

export const viewport: Viewport = {
  themeColor: "#09090B",
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`} data-scroll-behavior="smooth" suppressHydrationWarning>
      <body>
        {children}
        {/* Before paint, for /app only: the workspace theme, so dark mode doesn't flash white, and whether the
            visitor was signed in, so a signed-out one doesn't see the workspace skeleton before sign-in. */}
        <Script id="app-theme" strategy="beforeInteractive">{THEME_SCRIPT + SIGNED_IN_SCRIPT}</Script>
      </body>
    </html>
  );
}
