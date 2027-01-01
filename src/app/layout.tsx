import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Alumnx AI Labs — Forward Deployed AI Assistant",
  description:
    "WhatsApp-style AI FDE Assistant with Hybrid RAG, Resume Intelligence, Allowlisted Alumnx Jobs MCP Reranking, Stage-Wise Cost Telemetry & Live Analytics Dashboard.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-slate-100 text-slate-900 antialiased selection:bg-emerald-200 selection:text-emerald-950">
        {children}
      </body>
    </html>
  );
}
