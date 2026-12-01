import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // The SQLite file lives in a volume; keep it out of the standalone bundle.
  outputFileTracingExcludes: { "*": ["data/**"] },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
