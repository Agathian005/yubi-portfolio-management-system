import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { Shell } from "@/components/shell";

/** Title and description for every page. */
export const metadata: Metadata = {
  title: "Autopilot portfolio desk",
  description: "Multi-agent portfolio management simulation with pre-trade compliance and an independent audit.",
};

// The typeface ships from the pinned @fontsource package (imported in globals.css),
// so builds never download fonts and stay hermetic.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
