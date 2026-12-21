import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { NavLinks } from "@/components/NavLinks";
import { ServiceWorker } from "@/components/ServiceWorker";
import { buildInfo } from "@/lib/backends";

export const metadata: Metadata = {
  title: "Jar2Wasm — Convert JAR/ZIP to WebAssembly web apps",
  description:
    "A browser-based converter that analyzes Java JAR/ZIP packages and produces runnable WebAssembly web projects — real bytecode translation, existing-WASM packaging, or an honest migration plan.",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#1f4fa3" },
    { media: "(prefers-color-scheme: dark)", color: "#0d1622" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const versions = buildInfo();
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main-content">Skip to content</a>
        <div className="shell">
          <header className="topbar">
            <div className="topbar-inner">
              <Link className="brand" href="/">
                <span className="brand-mark">JW</span>
                Jar2Wasm
              </Link>
              <NavLinks />
              <span className="topbar-spacer" />
              <ServiceWorker />
              <span className="topbar-note">Runs 100% in your browser · nothing is uploaded</span>
            </div>
          </header>
          <main className="container" id="main-content">{children}</main>
          <footer className="footer">
            <div className="footer-inner">
              <span>Jar2Wasm converts Java packages to WebAssembly web projects entirely client-side.</span>
              <span className="topbar-spacer" />
              <span className="mono">Jar2Wasm {versions.jar2wasm} · translator {versions.translator}</span>
              <span>Unsupported constructs are reported, never silently faked.</span>
            </div>
          </footer>
        </div>
      </body>
    </html>
  );
}
