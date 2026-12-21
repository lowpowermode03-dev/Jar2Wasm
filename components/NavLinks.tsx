"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Converter" },
  { href: "/projects", label: "Projects" },
  { href: "/history", label: "Conversion History" },
  { href: "/compare", label: "Compare" },
  { href: "/features", label: "Features" },
  { href: "/updates", label: "Updates" },
  { href: "/docs", label: "Documentation" },
  { href: "/about", label: "About" },
];

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav style={{ display: "flex", gap: 20, alignItems: "center" }} aria-label="Primary">
      {LINKS.map((l) => (
        <Link key={l.href} href={l.href} className={`navlink${pathname === l.href ? " active" : ""}`}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
