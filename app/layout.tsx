import type { Metadata } from "next";
import { Nunito, Caveat } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

const nunito = Nunito({
  variable: "--font-nunito",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const caveat = Caveat({
  variable: "--font-caveat",
  subsets: ["latin"],
  weight: ["400", "700"],
});

export const metadata: Metadata = {
  title: {
    template: "%s | Bot Universal",
    default: "Bot Universal - Asistente de WhatsApp Inteligente",
  },
  description:
    "Repositorio base para un bot de WhatsApp universal con integración de IA (Gemini).",
  keywords: [
    "whatsapp bot",
    "ai assistant",
    "gemini ai",
    "nextjs bot",
    "automation",
  ],
  authors: [{ name: "Universal Bot Team" }],
  creator: "Universal Bot Team",
  publisher: "Universal Bot Team",
  metadataBase: new URL("https://example.com"),
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: "Bot Universal - Asistente de WhatsApp",
    description: "Automatización inteligente para tu negocio vía WhatsApp.",
    url: "https://example.com",
    siteName: "Bot Universal",
    images: [
      {
        url: "/icon.png",
        width: 1200,
        height: 630,
        alt: "Bot Universal",
      },
    ],
    locale: "es_AR",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Bot Universal - Asistente de WhatsApp",
    description: "Automatización inteligente para tu negocio vía WhatsApp.",
    images: ["/icon.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body
        className={`${nunito.variable} ${caveat.variable} font-sans antialiased`}
      >
        {children}
        <Analytics />
      </body>
    </html>
  );
}
