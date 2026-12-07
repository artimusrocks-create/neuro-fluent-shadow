// Hot leads: people who practise several days in a row. Artem writes to them first, and that is how lessons get sold.
// We only know who someone is if they opened the trainer inside Telegram (signed data from the bot) or bought Pro.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Student } from "./auth";
import { dayKey, redis } from "./store";

const DAY = 86400;
const KEEP_DAYS = 10;
export const STREAK = 3; // days in a row that make a lead "hot"
const QUIET_DAYS = 21; // after an alert, stay silent about that person this long

export type TgUser = { id: number; username?: string; first_name?: string };

const dayBefore = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) - n * DAY * 1000).toISOString().slice(0, 10);

/** The last full day (Tbilisi time), which the morning report covers. */
export const yesterday = () => dayBefore(dayKey(), 1);

/** Remember that this visitor practised today. Called from the usage counter; never throws. */
export async function markActive(id: string, day: string) {
  const r = redis();
  if (!r || id.startsWith("ip:")) return; // an address is not a person
  try {
    await Promise.all([r.sadd(`lead:act:${day}`, id), r.hincrby(`lead:cnt:${day}`, id, 1)]);
    await Promise.all([r.expire(`lead:act:${day}`, KEEP_DAYS * DAY), r.expire(`lead:cnt:${day}`, KEEP_DAYS * DAY)]);
  } catch {}
}

/**
 * Check the data Telegram hands a Mini App (signed with the bot token) and return the user.
 * Anything unsigned, tampered with or older than a day is ignored, so nobody can pose as someone else.
 */
export function verifyInitData(initData: string, botToken = process.env.TELEGRAM_BOT_TOKEN ?? "", now = Date.now()): TgUser | null {
  if (!initData || !botToken || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash") ?? "";
  if (!/^[a-f0-9]{64}$/.test(hash)) return null;
  params.delete("hash");
  const check = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const mine = createHmac("sha256", secret).update(check).digest();
  if (!timingSafeEqual(mine, Buffer.from(hash, "hex"))) return null;
  const at = Number(params.get("auth_date") ?? 0) * 1000;
  if (!at || now - at > DAY * 1000 || at - now > 3600 * 1000) return null;
  try {
    const u = JSON.parse(params.get("user") ?? "") as TgUser;
    if (!u || typeof u.id !== "number") return null;
    return { id: u.id, username: typeof u.username === "string" ? u.username.slice(0, 64) : undefined, first_name: typeof u.first_name === "string" ? u.first_name.slice(0, 64) : undefined };
  } catch {
    return null;
  }
}

/** Tie this browser to the Telegram account that opened it (for 60 days). */
export async function linkTelegram(device: string, user: TgUser) {
  const r = redis();
  if (!r) return;
  await r.set(`lead:tg:dev:${device}`, user, { ex: 60 * DAY });
}

export type HotLead = { id: string; who: string; uses: number; pro: boolean };

/**
 * Who practised on each of the last `STREAK` days up to and including `lastDay`.
 * Each person is reported once, then not again for three weeks. Artem's own class students are skipped.
 */
export async function hotLeads(lastDay: string): Promise<{ leads: HotLead[]; unknown: number }> {
  const r = redis();
  if (!r) return { leads: [], unknown: 0 };
  const days = Array.from({ length: STREAK }, (_, i) => dayBefore(lastDay, i));
  const sets = await Promise.all(days.map((d) => r.smembers(`lead:act:${d}`)));
  const every = sets[0].filter((id) => sets.every((s) => s.includes(id))).slice(0, 200);
  if (!every.length) return { leads: [], unknown: 0 };
  const counts = await Promise.all(days.map((d) => r.hgetall<Record<string, number>>(`lead:cnt:${d}`)));

  const leads: HotLead[] = [];
  let unknown = 0;
  for (const id of every) {
    let who = "";
    let pro = false;
    if (id.startsWith("dev:")) {
      const u = await r.get<TgUser>(`lead:tg:${id}`);
      if (u) who = u.username ? `@${u.username}${u.first_name ? ` (${u.first_name})` : ""}` : `${u.first_name ?? "без имени"}, tg://user?id=${u.id}`;
    } else {
      const s = await r.hget<Student>("students", id);
      if (!s || s.plan !== "pro") continue; // class students already have lessons
      pro = true;
      who = s.tgUser ? `@${s.tgUser} (${s.name})` : s.email ? `${s.name}, ${s.email}` : s.tg ? `${s.name}, tg://user?id=${s.tg}` : "";
    }
    if (!who) {
      unknown++;
      continue;
    }
    const fresh = await r.set(`lead:alerted:${id}`, 1, { nx: true, ex: QUIET_DAYS * DAY });
    if (!fresh) continue;
    const uses = counts.reduce((sum, c) => sum + Number(c?.[id] ?? 0), 0);
    leads.push({ id, who, uses, pro });
  }
  leads.sort((a, b) => b.uses - a.uses);
  return { leads, unknown };
}

/** The Telegram message for Artem, or "" when there is nobody to write to. */
export async function hotLeadsText(lastDay: string): Promise<string> {
  const { leads, unknown } = await hotLeads(lastDay);
  if (!leads.length) return "";
  return [
    `🔥 Горячие лиды в Shadow: занимаются ${STREAK} дня подряд`,
    "",
    ...leads.map((l) => `• ${l.who}${l.pro ? " · Pro" : ""} · ${l.uses} действий за ${STREAK} дня`),
    "",
    "Напиши им первым: предложи бесплатный разбор голосового или место в группе.",
    ...(unknown ? [`Ещё ${unknown} занимаются так же, но зашли не через Telegram, контакта нет.`] : []),
  ].join("\n");
}
