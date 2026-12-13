import type { Metadata } from "next";
import type { ReactNode } from "react";

// The page itself is a Client Component ("use client"), which cannot export metadata, so it lives here.
export const metadata: Metadata = {
  title: "Live activity",
  description: "A page whose content only exists after JavaScript runs in the browser.",
  alternates: { canonical: "/client-only" },
};

export default function ClientOnlyLayout({ children }: { children: ReactNode }) {
  return children;
}
