import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * Emit a self-contained server bundle in `.next/standalone`.
   *
   * Deployment copies that directory plus `.next/static` and `public`, and runs
   * `node server.js` — no `node_modules` install on the target, and an image that is
   * a fraction of the size of one carrying the full dependency tree.
   */
  output: "standalone",

  // Surfaced in the health endpoint so a running instance can be tied back to the
  // commit that produced it.
  env: {
    APP_COMMIT: process.env.APP_COMMIT ?? "dev",
  },
};

export default nextConfig;
