import { createHash } from "crypto";
import { redis } from "./store";
import { phraseOfTheDay } from "./packs";
import { RU } from "./ru";
import { SITE_URL, TELEGRAM_BOT } from "./site";

export const tgConfigured = () => !!process.env.TELEGRAM_BOT_TOKEN;
export const tgSecret = () => createHash("sha256").update(process.env.TELEGRAM_BOT_TOKEN ?? "").digest("hex").slice(0, 32);
const tgBase = () => process.env.TELEGRAM_API_BASE || "https://api.telegram.org";

export async function tg(method: string, payload: Record<string, unknown>) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN не задан в Vercel.");
  const res = await fetch(`${tgBase()}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: unknown };
  if (!data.ok) throw new Error(`Telegram: ${data.description ?? res.status}`);
  return data.result;
}

/**
 * Updates the bot needs: messages, the pre-checkout step of Stars payments, subscription changes (cancel / failed renewal),
 * and its own membership changes (made admin of the teacher's channel, added to a group).
 */
export const BOT_UPDATES = ["message", "pre_checkout_query", "subscription", "my_chat_member"];

/** The bot's @username without the @: what Telegram reported at setup, else the configured name. */
export async function botUsername(): Promise<string> {
  const r = redis();
  return ((r && (await r.get<string>("cfg:bot"))) || TELEGRAM_BOT).replace(/^@/, "");
}

/** The teacher's own Telegram chat (set with /admin), where alerts go. */
export async function teacherChat(): Promise<string | null> {
  const r = redis();
  const chat = process.env.TEACHER_CHAT_ID || (r ? await r.get<string>("cfg:adminChat") : null);
  return chat ? String(chat) : null;
}

/** Point the bot at this app: webhook, menu button, commands. Safe to run again any time. */
export async function setupTelegram(origin: string) {
  const r = redis();
  if (r) await r.set("cfg:appUrl", origin);
  await tg("setWebhook", { url: `${origin}/api/telegram`, secret_token: tgSecret(), allowed_updates: BOT_UPDATES });
  await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "🎧 Тренажёр", web_app: { url: origin } } });
  await tg("setMyCommands", {
    commands: [
      { command: "start", description: "Открыть тренажёр" },
      { command: "phrase", description: "Фраза дня" },
      { command: "ask", description: "Вопрос про английский" },
      { command: "pro", description: "Shadow Pro: больше фраз каждый день" },
      { command: "code", description: "Моя личная ссылка (для Pro)" },
      { command: "paysupport", description: "Вопросы по оплате" },
      { command: "terms", description: "Условия и конфиденциальность" },
      { command: "stop", description: "Не присылать фразу дня" },
    ],
  });
  await tg("setMyDescription", {
    description: "Neuro-Fluent Shadow: тренажёр американского произношения. Слушаешь, повторяешь, получаешь оценку. А ещё отвечаю на вопросы про английский: просто напиши.",
  }).catch(() => {});
  const me = (await tg("getMe", {})) as { username?: string };
  if (r && me.username) await r.set("cfg:bot", me.username);
  return { bot: me.username ?? null };
}

/** Re-register the webhook if it's missing an update type we need (e.g. after an upgrade). Never throws. */
export async function healWebhook() {
  try {
    if (!tgConfigured()) return false;
    const r = redis();
    // Falls back to the site address, so the daily job connects the bot by itself once TELEGRAM_BOT_TOKEN is set.
    const origin = (r && (await r.get<string>("cfg:appUrl"))) || process.env.APP_URL || SITE_URL;
    if (!origin) return false;
    const info = (await tg("getWebhookInfo", {})) as { url?: string; allowed_updates?: string[] };
    const ok = info.url === `${origin}/api/telegram` && BOT_UPDATES.every((u) => info.allowed_updates?.includes(u));
    if (!ok) await setupTelegram(origin);
    return !ok;
  } catch {
    return false;
  }
}

export async function appBase(): Promise<string> {
  const r = redis();
  return ((r && (await r.get<string>("cfg:appUrl"))) || process.env.APP_URL || SITE_URL).replace(/\/$/, "");
}

/** The app's address for this person: their personal code (Pro) and, if given, one phrase to open straight away. */
export async function appUrlFor(chatId: number | string, phrase?: string) {
  const r = redis();
  const base = await appBase();
  const code = r ? await r.get<string>(`tg:code:${chatId}`) : null;
  const params = [
    ...(code ? [`code=${encodeURIComponent(code)}`] : []),
    ...(phrase ? [`p=${encodeURIComponent(phrase)}`] : []),
  ];
  return params.length ? `${base}/?${params.join("&")}` : base;
}

/** A message with a button into the app. With `phrase`, the button opens that phrase, not the home screen. */
export async function sendWithApp(chatId: number | string, text: string, button = "🎧 Открыть тренажёр", phrase?: string) {
  const url = await appUrlFor(chatId, phrase);
  return tg("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: url ? { inline_keyboard: [[{ text: button, web_app: { url } }]] } : undefined,
  });
}

/** «Фраза дня»: the phrase and what it means in Russian. */
export function dailyText(p = phraseOfTheDay()) {
  const ru = RU[p.text];
  return `📅 Фраза дня · ${p.pack.title}\n\n«${p.text}»${ru ? `\nПеревод: ${ru}` : ""}\n\nПослушай и повтори три раза вслух.`;
}

/** Send today's phrase with a button that opens exactly that phrase in the app. */
export async function sendDaily(chatId: number | string, p = phraseOfTheDay()) {
  return sendWithApp(chatId, dailyText(p), "🎧 Разобрать и повторить", p.text);
}
