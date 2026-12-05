/**
 * Next.js build settings: a standalone server bundle for Docker, the React compiler, and access to the
 * shared API contract one folder up.
 */

import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker runtime image.
  output: "standalone",
  reactCompiler: true,
  // src/contracts (shared API types) lives one level above the app.
  outputFileTracingRoot: path.join(__dirname, ".."),
  turbopack: {
    root: path.join(__dirname, ".."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
