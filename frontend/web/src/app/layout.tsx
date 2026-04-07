import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Noto_Sans_SC, Space_Grotesk } from "next/font/google";
import type { ReactNode } from "react";

import { I18nProvider } from "@/components/providers/i18n-provider";
import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE_KEY } from "@/i18n/locales";

import "./globals.css";

const sans = Noto_Sans_SC({
  subsets: ["latin"],
  variable: "--font-body",
  weight: ["400", "500", "700"]
});

const display = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-display",
  weight: ["400", "500", "600", "700"]
});

export const metadata: Metadata = {
  title: "FlowMind Legal AI",
  description: "AI-powered legal intelligence platform — multi-model orchestration for legal research, document drafting, and case analysis.",
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get(LOCALE_COOKIE_KEY)?.value;
  const initialLocale = isLocale(cookieLocale) ? cookieLocale : DEFAULT_LOCALE;

  return (
    <html lang={initialLocale} suppressHydrationWarning>
      <body className={`${sans.variable} ${display.variable}`} suppressHydrationWarning>
        <I18nProvider initialLocale={initialLocale}>{children}</I18nProvider>
      </body>
    </html>
  );
}
