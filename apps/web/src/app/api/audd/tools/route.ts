import { NextResponse } from "next/server";
import { auddErrorCode, auddToolCatalog, callCompanyTool } from "@/lib/audd";
import { currentUser } from "@/server/session";

export async function GET() {
  const user = await currentUser();
  if (!user) {
    return NextResponse.json({ error: "forbidden" }, { status: 401 });
  }
  return NextResponse.json({ tools: auddToolCatalog() });
}

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) {
    return NextResponse.json({ error: "forbidden" }, { status: 401 });
  }
  let body: { name?: unknown; arguments?: unknown };
  try {
    body = await request.json() as { name?: unknown; arguments?: unknown };
  } catch {
    return NextResponse.json({ error: "audd_amount" }, { status: 400 });
  }
  if (typeof body.name !== "string" || !body.arguments || typeof body.arguments !== "object" || Array.isArray(body.arguments)) {
    return NextResponse.json({ error: "audd_amount" }, { status: 400 });
  }
  try {
    const result = await callCompanyTool(user.id, body.name, body.arguments as Record<string, unknown>);
    return NextResponse.json({ result });
  } catch (error) {
    const code = auddErrorCode(error);
    const status = code === "forbidden" ? 403 : 400;
    return NextResponse.json({ error: code }, { status });
  }
}
