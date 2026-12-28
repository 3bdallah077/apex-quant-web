import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/noto-sans-arabic";
import "./globals.css";
export const metadata: Metadata = {
  title: "APEX QUANT PRO",
  description: "تحليل الأسواق وإدارة المخاطر",
  manifest: "/manifest.webmanifest",
  icons: "/icon192.png",
};
export const viewport: Viewport = {
  themeColor: "#090f1c",
  viewportFit: "cover",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
