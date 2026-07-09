import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { LenisProvider } from "@/components/landing/LenisProvider";
import { ThemeBackground } from "@/components/landing/ThemeBackground";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "FlowMind：AI 工作流重构专家",
  description:
    "多模型编排 + 审查留痕机制，将企业里靠复制粘贴完成的 AI 工作，变成一次提交的完整交付。法律 IP 领域率先落地。",
  openGraph: {
    title: "FlowMind：AI 工作流重构专家",
    description: "多模型编排，将碎片化 AI 操作重构为完整的行业级工作流。",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-CN"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <LenisProvider>
          <ThemeBackground />
          {children}
        </LenisProvider>
      </body>
    </html>
  );
}
