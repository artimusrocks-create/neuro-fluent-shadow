// Live lessons with Artem, offered inside the trainer. Safe to import in the browser (no server code here).
// Change the wording or the price in one place; the Telegram address comes from CONTACT_URL like everywhere else.

export const LESSONS = {
  /** Shown next to the Pro price, so the group reads as the bigger option. */
  groupLine: "Группа до 6 человек: 4 занятия в месяц по полтора часа, 100 $",
  groupBonus: "Pro в тренажёре в подарок на всё время занятий",
};

const base = (contact?: string) => (contact && /^https:\/\/t\.me\/[A-Za-z0-9_]+$/.test(contact) ? contact : "https://t.me/rawmeatsalad");

/** A t.me link that opens the chat with Artem with the message already typed. */
export const lessonLink = (text: string, contact?: string) => `${base(contact)}?text=${encodeURIComponent(text)}`;

/** After a scored recording: ask for a free voice breakdown. The phrase and score tell Artem where they are. */
export function auditLink(phrase: string, total: number | null, contact?: string) {
  const short = phrase.length > 80 ? `${phrase.slice(0, 77)}…` : phrase;
  const score = total === null ? "" : `, оценка ${total} из 100`;
  return lessonLink(`Привет! Я из тренажёра Shadow. Фраза «${short}»${score}. Хочу бесплатный разбор речи, сейчас пришлю голосовое.`, contact);
}

/** From the Pro offer: ask about the live group. */
export const groupLink = (contact?: string) => lessonLink("Привет! Я из тренажёра Shadow, хочу узнать про группу.", contact);
