"use client";

import { FileText, LayoutDashboard, UsersRound } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "./shell.module.css";

const links = [
  { href: "/workspace", label: "Overview", icon: LayoutDashboard },
  { href: "/workspace/customers", label: "Customers", icon: UsersRound },
  { href: "/workspace/invoices", label: "Invoices", icon: FileText },
];

export function WorkspaceNav() {
  const pathname = usePathname();
  return <nav className={styles.navigation} aria-label="Workspace">
    {links.map(({ href, label, icon: Icon }) => (
      <Link key={href} href={href} aria-current={href === pathname ? "page" : undefined}>
        <Icon aria-hidden="true" size={17} />
        {label}
      </Link>
    ))}
  </nav>;
}
