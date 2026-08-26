import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { notFound } from "@/lib/authz";

// GET /api/versions/[id]  — fetch full snapshot for a single version
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  // Scoped through the parent model's owner, so a version id from another account
  // reads as missing rather than returning someone else's snapshot.
  const version = await prisma.modelVersion.findFirst({
    where: { id, model: { userId: session.user.id } },
  });
  if (!version) return notFound();

  return NextResponse.json(version);
}

// DELETE /api/versions/[id]  — delete a version
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  // deleteMany with the ownership filter: a version belonging to another analyst
  // matches nothing and is reported as missing, instead of being destroyed.
  const { count } = await prisma.modelVersion.deleteMany({
    where: { id, model: { userId: session.user.id } },
  });
  if (count === 0) return notFound();
  return NextResponse.json({ ok: true });
}
