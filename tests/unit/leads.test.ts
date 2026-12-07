import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { POST as leadRoute } from "@/app/api/lead/route";
import { hotLeads, hotLeadsText, linkTelegram, markActive, verifyInitData, STREAK } from "@/lib/leads";
import { auditLink, groupLink } from "@/lib/lessons";
import { grantPro } from "@/lib/pro";
import { redis } from "@/lib/store";
import { mock, req } from "./helpers";

const TOKEN = "123456:TEST-TOKEN";
/** Build Mini App init data the way Telegram signs it. */
function signed(user: Record<string, unknown>, at = Date.now(), token = TOKEN) {
  const params = new URLSearchParams({ auth_date: String(Math.floor(at / 1000)), query_id: "AAE", user: JSON.stringify(user) });
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return params.toString();
}
const days = (last: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${last}T12:00:00Z`) - i * 86400000).toISOString().slice(0, 10));
let seq = 0;
const dev = () => `dev:${(++seq).toString(16).padStart(4, "0")}${"ab".repeat(10)}`;

describe("hot leads: who practises three days in a row", () => {
  beforeEach(async () => {
    await mock().reset();
  });

  it("accepts only init data signed with the bot token, and not older than a day", () => {
    const user = { id: 42, username: "lena", first_name: "Лена" };
    expect(verifyInitData(signed(user), TOKEN)).toEqual(user);
    expect(verifyInitData(signed(user, Date.now(), "999:OTHER"), TOKEN)).toBeNull();
    expect(verifyInitData(signed(user).replace("lena", "boss"), TOKEN)).toBeNull();
    expect(verifyInitData(signed(user, Date.now() - 2 * 86400000), TOKEN)).toBeNull();
    expect(verifyInitData("", TOKEN)).toBeNull();
    expect(verifyInitData(signed(user), "")).toBeNull();
  });

  it("three days in a row with a Telegram name: reported once, then quiet", async () => {
    const last = "2031-03-10";
    const id = dev();
    await linkTelegram(id.slice(4), { id: 42, username: "lena", first_name: "Лена" });
    for (const d of days(last, STREAK)) {
      await markActive(id, d);
      await markActive(id, d);
    }
    const first = await hotLeads(last);
    expect(first.leads).toEqual([{ id, who: "@lena (Лена)", uses: STREAK * 2, pro: false }]);
    expect((await hotLeads(last)).leads).toEqual([]);
  });

  it("two days is not a streak; no Telegram means no contact; a network address is never tracked", async () => {
    const last = "2031-04-10";
    const two = dev();
    const anon = dev();
    await linkTelegram(two.slice(4), { id: 7, username: "two" });
    for (const d of days(last, 2)) await markActive(two, d);
    for (const d of days(last, STREAK)) {
      await markActive(anon, d);
      await markActive("ip:10.0.0.9", d);
    }
    const res = await hotLeads(last);
    expect(res.leads).toEqual([]);
    expect(res.unknown).toBe(1);
    expect(await redis()!.sismember(`lead:act:${last}`, "ip:10.0.0.9")).toBe(0);
  });

  it("a Pro subscriber counts, with the name they paid under; the message tells Artem what to do", async () => {
    const last = "2031-05-10";
    const { student } = await grantPro({ src: "manual", tg: 9001, tgUser: "kolya_pro", name: "Коля", days: 30, autoRenew: false });
    for (const d of days(last, STREAK)) await markActive(student.id, d);
    const text = await hotLeadsText(last);
    expect(text).toMatch(/Горячие лиды/);
    expect(text).toMatch(/@kolya_pro \(Коля\) · Pro · 3 действий/);
    expect(text).toMatch(/Напиши им первым/);
    expect(await hotLeadsText("2031-06-01")).toBe("");
  });

  it("/api/lead stores the account only for signed data", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const d = "c".repeat(24);
    await leadRoute(req("/api/lead", { json: { d, init: "user=%7B%22id%22%3A1%7D&hash=" + "0".repeat(64) } }));
    expect(await redis()!.get(`lead:tg:dev:${d}`)).toBeNull();
    const res = await leadRoute(req("/api/lead", { json: { d, init: signed({ id: 5, username: "real" }) } }));
    expect(res.status).toBe(204);
    expect(await redis()!.get(`lead:tg:dev:${d}`)).toEqual({ id: 5, username: "real" });
  });

  it("lesson links open the chat with the message typed in", () => {
    const url = new URL(auditLink("What do you want to do?", 62));
    expect(url.origin + url.pathname).toBe("https://t.me/rawmeatsalad");
    expect(url.searchParams.get("text")).toMatch(/Shadow.*«What do you want to do\?», оценка 62 из 100.*разбор речи/);
    expect(groupLink("https://evil.example/x")).toMatch(/^https:\/\/t\.me\/rawmeatsalad\?text=/);
    expect(groupLink("https://t.me/other_teacher")).toMatch(/^https:\/\/t\.me\/other_teacher\?text=/);
  });
});
