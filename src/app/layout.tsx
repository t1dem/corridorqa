import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect x=".5" y=".5" width="19" height="19" rx="5.5" fill="#f4f4f5"/><path d="m5.6 10.4 2.9 2.9 5.9-6.4" fill="none" stroke="#0a0a0c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  );

export const metadata: Metadata = {
  title: "CorridorQA · Real-phone QA, paid in local currency",
  description:
    "CorridorQA hires local testers on live phones in Brazil, Nigeria and Indonesia, verifies the screenshot, blocks prompt injections, and pays in local stablecoins on Celo under an Altana spend cap.",
  icons: { icon: FAVICON },
};

export const viewport: Viewport = {
  themeColor: "#0a0a0c",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
