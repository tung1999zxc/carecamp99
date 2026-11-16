import { NextResponse } from "next/server";
import { withJsonErrors } from "@/lib/apiHandler";
import { clearSessionCookie } from "@/lib/auth";

async function __POST(req) {
  const res = NextResponse.redirect(new URL("/login", req.url));
  clearSessionCookie(res);
  return res;
}

export const POST = withJsonErrors(__POST);
