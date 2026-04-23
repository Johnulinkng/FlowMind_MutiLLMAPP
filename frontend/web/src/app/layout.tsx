import type { Metadata } from "next";
import { Noto_Sans_SC, Space_Grotesk } from "next/font/google";
import type { ReactNode } from "react";

import { I18nProvider } from "@/components/providers/i18n-provider";
import { DEFAULT_LOCALE } from "@/i18n/locales";

import "./globals.css";

const sans = Noto_Sans_SC({
  subsets: ["latin"],
  variable: "--font-body",
  weight: ["400", "500", "700"],
});

const display = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-display",
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "FlowMind Legal AI",
  description:
    "AI-powered legal intelligence platform - multi-model orchestration for legal research, document drafting, and case analysis.",
  icons: {
    icon: "/logo.png",
    shortcut: "/logo.png",
    apple: "/logo.png",
  },
  openGraph: {
    images: ["/logo.png"],
  },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang={DEFAULT_LOCALE} suppressHydrationWarning>
      <body className={`${sans.variable} ${display.variable}`} suppressHydrationWarning>
        <I18nProvider initialLocale={DEFAULT_LOCALE}>{children}</I18nProvider>
      </body>
    </html>
  );
}
