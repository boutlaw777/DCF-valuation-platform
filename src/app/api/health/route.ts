import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

/**
 * Liveness/readiness probe for the deployment pipeline and the reverse proxy.
 *
 * Deliberately unauthenticated — it is excluded from the auth proxy in
 * `src/proxy.ts`, because a probe that gets a 307 to /login reads as a failure to
 * every health checker. It leaks nothing: a status string, the commit, and whether
 * the database answered.
 *
 * A deploy is only considered successful once this returns 200.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const startedAt = Date.now();

  try {
    // Cheapest possible round-trip that proves the file/socket is actually reachable
    // and the schema is applied.
    await prisma.$queryRaw`SELECT 1`;
  } catch (err) {
    return NextResponse.json(
      {
        status: "error",
        commit: process.env.APP_COMMIT ?? "dev",
        database: "unreachable",
        detail: err instanceof Error ? err.message : "unknown error",
      },
      { status: 503 },
    );
  }

  return NextResponse.json({
    status: "ok",
    commit: process.env.APP_COMMIT ?? "dev",
    database: "ok",
    latencyMs: Date.now() - startedAt,
  });
}
