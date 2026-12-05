"use client";

/** The app frame around every page, and where navigation intent turns into prefetching. */

import { QueryClientProvider } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { preload } from "react-dom";
import { prefetchRoute, queryClient, routeDataPaths } from "@/lib/api";
import { cn } from "cn";
import { preloadCharts } from "./lazy-charts";
import { reportWebVitals } from "./vitals";

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/clients", label: "Clients" },
  { href: "/compliance", label: "Compliance" },
  { href: "/market", label: "Market" },
];

/** Hover, keyboard focus or touch on a link warms that page's data and the chart code. */
function warm(href: string) {
  prefetchRoute(href);
  if (href !== "/compliance") preloadCharts();
}

/**
 * The app frame: skip link, header with navigation, and the main region. Also starts each page's data preload
 * and web-vitals reporting.
 */
export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  // Emitted into the prerendered <head>: the browser starts this page's API
  // request while the JavaScript is still downloading.
  for (const path of routeDataPaths(pathname)) preload(path, { as: "fetch", crossOrigin: "anonymous" });

  useEffect(() => reportWebVitals(), []);

  return (
    <QueryClientProvider client={queryClient}>
      <a href="#main" className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
        Skip to content
      </a>
      {/* Phones: brand on one row, all four links on the next (nothing hidden off-screen), and the header scrolls away. */}
      <header className="z-20 border-b bg-background/95 backdrop-blur sm:sticky sm:top-0">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-6 px-4 pb-1 sm:h-14 sm:flex-nowrap sm:pb-0">
          <Link href="/" className="flex h-11 shrink-0 items-baseline gap-2 rounded-sm sm:h-auto">
            <span className="display text-lg">Autopilot</span>
            <span className="hidden text-sm text-muted-foreground sm:inline">portfolio desk</span>
          </Link>
          <nav aria-label="Main" className="flex min-w-0 basis-full gap-1 overflow-x-auto sm:basis-auto">
            {NAV.map((n) => {
              const current = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
              return (
                <Link
                  key={n.href}
                  href={n.href}
                  aria-current={current ? "page" : undefined}
                  onMouseEnter={() => warm(n.href)}
                  onFocus={() => warm(n.href)}
                  onTouchStart={() => warm(n.href)}
                  className={cn(
                    "flex h-11 items-center px-3 text-sm whitespace-nowrap text-muted-foreground transition-[color] outline-offset-[-2px] hover:text-foreground sm:h-14",
                    // The current page is marked by weight, ink and a ledger-blue rule along the header's edge.
                    current && "font-semibold text-foreground shadow-[inset_0_-2px_0_var(--ledger-blue)]",
                  )}
                >
                  {n.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 outline-none">
        {children}
      </main>
    </QueryClientProvider>
  );
}
