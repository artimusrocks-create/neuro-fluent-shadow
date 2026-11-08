import { test, expect, Page } from "@playwright/test";

const MOCK = "http://localhost:4010";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";

// A fake microphone (Chromium plays a beep into it), allowed without a prompt.
test.use({
  permissions: ["microphone"],
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
});

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__reset`);
});

async function recordOnce(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await page.goto(`/?p=${encodeURIComponent("Can I get a coffee to go?")}`);
  const practice = page.getByRole("dialog", { name: "Тренировка" });
  const mic = practice.getByRole("button", { name: "Записать себя" });
  await expect(mic).toBeEnabled({ timeout: 20_000 });
  await mic.click();
  await expect(practice.getByText(/Запись · 0:/)).toBeVisible();
  await page.waitForTimeout(2200);
  await practice.getByRole("button", { name: "Остановить запись" }).click();
  // The take is scored: a number out of 100, no «Запись пустая».
  await expect(practice.getByText("из 100")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Запись пустая|не получилась/)).toHaveCount(0);
  expect(errors).toEqual([]);
}

async function sttCalls(request: import("@playwright/test").APIRequestContext) {
  const calls = (await (await request.get(`${MOCK}/__calls?service=elevenlabs`)).json()) as { kind: string; name?: string; head?: string; size?: number }[];
  return calls.filter((c) => c.kind === "stt");
}

test.describe("on an iPhone", () => {
  test.use({ userAgent: IPHONE_UA });
  test("recording sends a real WAV file and gets a score", async ({ page, request }) => {
    await recordOnce(page);
    const stt = await sttCalls(request);
    expect(stt).toHaveLength(1);
    expect(stt[0].name).toBe("take.wav");
    expect(stt[0].head).toBe("RIFF");
    expect(stt[0].size).toBeGreaterThan(20_000); // ~2 s of sound, not an empty file
  });
});

test.describe("on Android", () => {
  test("recording still uses the phone's own recorder (webm)", async ({ page, request }) => {
    await recordOnce(page);
    const stt = await sttCalls(request);
    expect(stt).toHaveLength(1);
    expect(stt[0].name).toBe("take.webm");
    expect(stt[0].size).toBeGreaterThan(1000);
  });
});

test("☰ menu: the screen shows only the phrase and three buttons; extras are in the menu", async ({ page }) => {
  await page.context().route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await page.goto(`/?p=${encodeURIComponent("Can I get a coffee to go?")}`);
  const practice = page.getByRole("dialog", { name: "Тренировка" });
  await expect(practice.getByRole("button", { name: "Записать себя" })).toBeEnabled({ timeout: 20_000 });
  // Not on the main screen any more.
  await expect(practice.getByText("Повторять за голосом ×3")).toHaveCount(0);
  await expect(practice.getByText(/Что склеивается/)).toHaveCount(0);
  // In the menu.
  await practice.getByRole("button", { name: "Меню", exact: true }).click();
  const menu = page.getByRole("dialog", { name: "Меню" });
  await expect(menu.getByText("Как это звучит в жизни")).toBeVisible();
  await expect(menu.getByRole("button", { name: /Повторять за голосом ×3/ })).toBeVisible();
  await expect(menu.getByRole("group", { name: "Скорость" })).toBeVisible();
  await practice.getByRole("button", { name: "Закрыть меню" }).click();
  await expect(menu).toBeHidden();
});
