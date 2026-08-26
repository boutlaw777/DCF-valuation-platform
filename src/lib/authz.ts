/**
 * Ownership checks for model-scoped resources.
 *
 * `/api/model` has always scoped every query by `userId`. The version and audit
 * routes did not: they verified that *someone* was signed in, then trusted the
 * `modelId` (or version id) supplied in the request. Any authenticated analyst could
 * read, write or delete another analyst's model history by id — including
 * `DELETE /api/versions/[id]`, which is destructive and unrecoverable.
 *
 * These helpers close that gap. They answer "not found" rather than "forbidden", so
 * a probe cannot use the response to confirm that an id exists on another account.
 */

import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";

/** Whether `userId` owns the model. False for a missing or empty id. */
export async function userOwnsModel(modelId: string | null | undefined, userId: string): Promise<boolean> {
  if (!modelId) return false;
  const found = await prisma.dCFModel.findFirst({
    where: { id: modelId, userId },
    select: { id: true },
  });
  return found !== null;
}

/** The 404 used for both "no such model" and "not yours". */
export function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}
