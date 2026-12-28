export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { addComplaint, listComplaints, getAdminSecret } from "@/lib/server-store";

function isAdmin(req: Request) {
  const h = req.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) return false;
  try {
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    return decoded.startsWith(`admin:${getAdminSecret()}:`);
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const email = String(body.email || "").trim();
    const subject = String(body.subject || "").trim();
    const content = String(body.content || "").trim();
    if (!email || !subject || !content) {
      return NextResponse.json({ success: false, error: "email, subject, content required" }, { status: 400 });
    }
    const item = await addComplaint({
      email,
      name: String(body.name || ""),
      subject,
      content,
    });
    return NextResponse.json({ success: true, item });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: String(e?.message || e) }, { status: 500 });
  }
}

export async function GET(req: Request) {
  if (!isAdmin(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const list = await listComplaints();
    return NextResponse.json({ complaints: list });
  } catch (e: any) {
    return NextResponse.json({ complaints: [], error: String(e?.message || e) }, { status: 500 });
  }
}
