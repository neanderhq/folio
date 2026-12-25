import "./globals.css";
import "../src/neander-design-pack/attio/2.0.0/attio-tokens.css";
import "./style.css";
import type { ReactNode } from "react";
export const metadata = { title: "Neander CRM · Workspaces", referrer: "no-referrer" };
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
