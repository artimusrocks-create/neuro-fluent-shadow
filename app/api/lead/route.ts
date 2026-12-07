import { NextResponse } from "next/server";
import { clientIp } from "@/lib/auth";
import { linkTelegram, verifyInitData } from "@/lib/leads";
import { allow } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * The trainer opened inside Telegram: remember which Telegram account this browser belongs to,
 * so the teacher can write to people who practise every day. Only data signed by the bot is accepted.
 */
export async function POST(req: Request) {
  let body: { d?: string; init?: string } = {};
  try {
    body = JSON.parse(await req.text());
  } catch {}
  const device = /^[a-f0-9]{16,40}$/.test(String(body.d ?? "")) ? String(body.d) : "";
  if (device && (await allow(`lead:${clientIp(req)}`, 30))) {
    const user = verifyInitData(String(body.init ?? ""));
    if (user) await linkTelegram(device, user);
  }
  return new NextResponse(null, { status: 204 });
}
