import type { Metadata } from "next";
import type { ReactNode } from "react";
import { connection } from "next/server";
import { GeistSans } from "geist/font/sans";
import "./globals.css";

export const metadata: Metadata = {
  title: "PayFlow AI",
  description: "Receivables and financial intelligence for Indian MSMEs",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <html lang="en-IN">
      <body className={GeistSans.variable}>{children}</body>
    </html>
  );
}
