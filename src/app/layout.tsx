import type { Metadata, Viewport } from "next";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/manrope";
import "./globals.css";
export const metadata: Metadata = {
  title: "Saylo · 日常英语口语",
  description: "在北美日常生活场景中听对话、跟读、练句型，与 AI 实战对话。",
  icons: { icon: "/mark.svg", apple: "/icon-180.png" },
  appleWebApp: { capable: true, title: "Saylo", statusBarStyle: "default" },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
