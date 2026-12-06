import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

const publicUrl = "https://chameleonjp-lab.github.io/songen_wo_kakeyouka3/";
const view = (page, name) => page.locator(`[data-screen="${name}"]`);
const part = (page, board, seat, name) => page.locator(`#${board} .fighter[data-seat="${seat}"] [data-part="${name}"]`);

const composer = /^https:\/\/twitter\.com\/intent\/tweet\?/;

async function expectShareColors(button) {
  await expect(button).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(button).toHaveCSS("color", "rgb(255, 255, 255)");
}

async function sharedText(page, button) {
  await page.route(composer, route => route.fulfill({ contentType: "text/html", body: "<h1>X share</h1>" }), { times: 1 });
  await Promise.all([page.waitForURL(composer), button.click()]);
  const text = new URL(page.url()).searchParams.get("text");
  await page.goBack();
  return text;
}

async function recordSounds(page) {
  await page.evaluate(() => {
    window.matchSounds = [];
    const audio = window.SongenAudio;
    const play = audio.play;
    audio.play = (kind, details) => {
      if (["challenger", "win", "loss"].includes(kind)) window.matchSounds.push({ kind, details });
      play(kind, details);
    };
  });
}

async function hostRoom(page, capture, { enterLobby = true } = {}) {
  await page.goto("./");
  await page.locator("#language").selectOption("ja");
  const home = view(page, "home");
  await expect(home.locator("#home-actions > :visible")).toHaveText([
    "ゲームの準備(オンライン対戦)", /ルール説明/, "ランキング", "Xにシェア", "CPUと戦う", "CPUと連続試合"
  ]);
  await expect(home.locator("[data-i18n='intro']")).toHaveText("尊厳を賭けるのに距離なんて関係ない！");
  await expect(home.locator("#home-cpu")).toHaveAttribute("href", "https://chameleonjp-lab.github.io/songen_wo_kakeyouka/");
  await expect(home.locator("#home-cpu-series")).toHaveAttribute("href", "https://chameleonjp-lab.github.io/songen_wo_kakeyouka2/");
  await expect(home.locator("#open-keyboard-settings")).toBeHidden();
  await expect(home.locator(".ranking")).toBeVisible();
  await expect(home.locator(".ranking")).toHaveAttribute("href", /ranking\.html\?game=songen_wo_kakeyouka3_online$/);
  await expect(home.locator("#home-title")).toHaveText("尊厳を 賭けようか3", { useInnerText: true });
  const languageBox = await home.locator("#language").boundingBox();
  const cardBox = await home.locator(".home-panel").boundingBox();
  expect(languageBox.x - cardBox.x).toBeLessThan(25);
  await expect(home.locator(".home-panel")).toHaveCSS("border-top-left-radius", "24px");
  expect((await home.locator(".home-panel").boundingBox()).y).toBeLessThan(40);
  await expect(home.locator("#prepare")).toHaveCSS("background-image", /linear-gradient/);
  await expect(home.locator("#home-actions > :visible").last()).toBeInViewport();
  await page.locator("#rules summary").click();
  await expect(page.locator("#rules li").first()).toBeVisible();
  await page.locator("#rules summary").click();
  await capture(page, "01-home-402x700");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "01-home-390x844");
  await page.setViewportSize({ width: 402, height: 700 });
  await page.getByRole("button", { name: "ゲームの準備(オンライン対戦)" }).click();
  await expect(view(page, "register")).toBeVisible();
  await page.locator("#player-name").fill("<ほすと>");
  await page.locator("[data-face-id='12']").click();
  await capture(page, "02-registration");
  await page.getByRole("button", { name: "ルームを立てる" }).click();
  const input = page.locator("#invite-code");
  await expect(input).toHaveValue(/^[0-9]{4}$/);
  const code = await input.inputValue();
  await page.locator("#invite-share").scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: "Xでシェア" })).toBeInViewport();
  await capture(page, "02-room-invite");
  if (!enterLobby) return code;
  await page.getByRole("button", { name: "待機室へ" }).click();
  await expect(page.locator("#lobby-status")).toHaveText("相手を待っています");
  return code;
}

test("two independent players can play, reload, keep the final board, and rematch", async ({ page: host, browser, baseURL }, testInfo) => {
  const capture = (page, name) => page.screenshot({ path: testInfo.outputPath("screen-" + name + ".png"), scale: "css" });
  await host.setViewportSize({ width: 402, height: 700 });
  const code = await hostRoom(host, capture);
  await recordSounds(host);
  const guestContext = await browser.newContext({ baseURL, locale: "de-DE", viewport: { width: 402, height: 700 }, isMobile: true, hasTouch: true });
  try {
    const guest = await guestContext.newPage();
    await guest.goto(`./#room=${code.toLowerCase()}`);
    await expect(view(guest, "register")).toBeVisible();
    await expect(guest.locator("#join-code")).toHaveValue(code);
    await guest.locator("#player-name").fill("Gast");
    await guest.locator("[data-face-id='13']").click();
    await guest.locator("#join-button").click();
    await expect(view(guest, "lobby")).toBeVisible();
    await expect(host.locator("#lobby-players .player-name")).toHaveText(["<ほすと>", "Gast"]);
    await expect(guest.locator("#lobby-players .player-name")).toHaveText(["<ほすと>", "Gast"]);
    await expect(host.locator("#lobby-players [data-local=true] [data-you]")).toHaveText("あなた");
    await expect(guest.locator("#lobby-players [data-local=true] [data-you]")).toHaveText("Du");
    await guest.evaluate(value => { location.hash = `room=${value}`; }, code);
    await expect(guest.locator("#lobby-players [data-local=true] [data-you]")).toHaveText("Du");

    await capture(host, "03-lobby");
    await host.locator("#ready").click();
    await expect(view(host, "lobby")).toBeVisible();
    await guest.locator("#ready").click();
    await expect(host.locator("#countdown")).toBeVisible();
    await expect(view(host, "game")).toBeVisible();
    await expect(view(guest, "game")).toBeVisible();
    await expect(host.locator("#battle-time")).toBeVisible();
    await expect(host.locator("#battle-score")).toBeVisible();
    await expect(host.locator("#stamina-value")).toBeVisible();
    const movement = {};
    for (const key of ["jumpPressed", "left", "right", "crouch"]) {
      movement[key] = await host.locator(`[data-control="${key}"]`).boundingBox();
    }
    expect(movement.left.x + movement.left.width).toBeLessThan(movement.jumpPressed.x);
    expect(movement.right.x).toBeGreaterThan(movement.jumpPressed.x + movement.jumpPressed.width);
    expect(movement.left.y).toBe(movement.right.y);
    expect(movement.jumpPressed.y + movement.jumpPressed.height).toBeLessThan(movement.left.y);
    expect(movement.crouch.y).toBeGreaterThan(movement.left.y + movement.left.height);
    const attack = await host.locator('[data-control="attackPressed"]').boundingBox();
    const guard = await host.locator('[data-control="guardPressed"]').boundingBox();
    expect(guard.x + guard.width).toBeLessThan(attack.x);
    expect(guard.y).toBeGreaterThan(attack.y);
    expect(attack.width).toBe(attack.height);
    await expect(host.locator('[data-control="attackPressed"]')).toHaveCSS("border-radius", "50%");
    expect(await host.locator('#game-board .fighter[data-seat="0"] .part').evaluateAll(parts =>
      parts.map(part => part.dataset.part ?? null)
    )).toEqual([null, "head", "wing", "leftArm", "heart", "rightArm", null, "leftFoot", "rightFoot"]);
    const matchId = await host.locator("#game-board").getAttribute("data-match-id");
    expect(matchId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(guest.locator("#game-board")).toHaveAttribute("data-match-id", matchId);

    await host.evaluate(() => {
      window.inputDraws = [];
      window.inputConfirms = [];
      window.addEventListener("songen:input-drawn", event => window.inputDraws.push(event.detail));
      window.addEventListener("songen:input-confirmed", event => window.inputConfirms.push(event.detail));
    });
    await capture(host, "04-game-402x700");
    const punch = host.locator('[data-control="attackPressed"]');
    await punch.tap();
    await expect(part(host, "game-board", 1, "leftArm")).toHaveAttribute("data-damage", "1");
    await expect.poll(async () => Number(await host.locator("#battle-score").textContent())).toBeLessThanOrEqual(-30);
    await expect.poll(() => host.evaluate(() => window.inputDraws.length)).toBe(1);
    await expect.poll(() => host.evaluate(() => window.inputConfirms.length)).toBe(1);
    await host.waitForTimeout(650);
    await punch.tap();
    await expect(part(guest, "game-board", 1, "leftArm")).toHaveAttribute("data-broken", "true");
    await expect(part(host, "game-board", 1, "leftArm")).toHaveAttribute("data-broken", "true");

    await guest.reload();
    await expect(guest.locator("#game-board")).toHaveAttribute("data-match-id", matchId);
    await expect(guest.locator('[data-control="guardPressed"]')).toBeEnabled();
    await recordSounds(guest);
    await expect(part(guest, "game-board", 1, "leftArm")).toHaveAttribute("data-broken", "true");
    await guest.setViewportSize({ width: 700, height: 402 });
    for (const control of await guest.locator("[data-control]").all()) await expect(control).toBeInViewport();
    await capture(guest, "04-game-700x402");
    await guest.locator("#forfeit").click();
    await expect(guest.locator("#forfeit-dialog")).toBeVisible();
    await guest.locator("#confirm-forfeit").click();
    await expect(view(host, "announcement")).toBeVisible();
    await expect(view(guest, "announcement")).toBeVisible();
    await expect(host.locator("#show-score")).toBeDisabled();
    await expect(guest.locator("#show-score")).toBeDisabled();
    await expect(host.locator("#show-score")).toHaveCSS("background-color", "rgb(67, 69, 76)");
    await expect(host.locator("#announcement-outcome")).toHaveText("勝利");
    await expect(host.locator("#announcement-reason")).toHaveText("Gastの尊厳を少し破壊した");
    await expect(guest.locator("#announcement-reason")).toHaveText("<ほすと> hat meine Würde ein wenig zerstört");
    for (const [page, outcome] of [[host, "win"], [guest, "loss"]]) {
      expect(await page.evaluate(kind => window.matchSounds.filter(cue => cue.kind === kind), outcome)).toEqual([
        { kind: outcome, details: { outcome, brokenLimbs: 1, headBroken: false } },
      ]);
    }
    await expect(part(host, "final-board", 1, "leftArm")).toHaveAttribute("data-broken", "true");
    await expect(part(guest, "final-board", 1, "leftArm")).toHaveAttribute("data-broken", "true");
    const tick = await host.locator("#final-board").getAttribute("data-tick");
    expect(Number(tick)).toBeGreaterThan(0);
    await expect(guest.locator("#final-board")).toHaveAttribute("data-tick", tick);
    await expect(guest.locator("#final-board")).toHaveAttribute("data-match-id", matchId);
    await host.waitForTimeout(700);
    await expect(view(host, "announcement")).toBeVisible();
    await expect(host.locator("#final-board")).toHaveAttribute("data-tick", tick);
    await expect(host.locator("#show-score")).toBeInViewport();
    for (const face of await guest.locator("#final-board .fighter [data-part=head]").all()) await expect(face).toBeInViewport();
    await guest.setViewportSize({ width: 402, height: 700 });
    await expect(guest.locator("#final-board")).toHaveAttribute("data-tick", tick);
    await expect(guest.locator("#show-score")).toBeInViewport();

    const photoBox = await host.locator("#final-board").boundingBox();
    const fighterBox = await host.locator("#final-board .fighter").first().boundingBox();
    expect(fighterBox.width).toBeGreaterThan(125);
    expect(Math.abs((fighterBox.y + fighterBox.height / 2) - (photoBox.y + photoBox.height / 2))).toBeLessThan(6);
    await capture(host, "05-announcement");
    await host.locator("#show-score").click();
    await guest.locator("#show-score").click();
    await expect(host.locator("#score-actions > button:visible")).toHaveText(["ルームに戻る", "Xに結果をシェア", "ホーム"]);
    await expect(guest.locator("#score-actions > button:visible")).toHaveCount(3);
    await expect(guest.locator("#return-to-room")).toBeVisible();
    await expect(host.locator("#score-breakdown > div")).toHaveCount(9);
    await expect(host.locator("#ranking-status")).toBeHidden();
    await expect(host.locator("#score-reason")).toHaveText("Gastの尊厳を少し破壊した");
    const scoreShare = host.getByRole("button", { name: "Xに結果をシェア" });
    await expectShareColors(scoreShare);
    const save = host.locator("#score-image-save");
    await expect(save).toHaveAttribute("href", /^blob:/);
    const expectedImage = await save.evaluate(async link => Array.from(new Uint8Array(
      await (await fetch(link.href)).arrayBuffer(),
    )));
    expect(expectedImage.slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    await host.evaluate(() => {
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
      window.resultComposerCalls = [];
      window.open = (...args) => { window.resultComposerCalls.push(args); return null; };
    });
    const [download] = await Promise.all([host.waitForEvent("download"), scoreShare.click()]);
    expect(download.suggestedFilename()).toBe("songen3-result.png");
    expect(await readFile(await download.path())).toEqual(Buffer.from(expectedImage));
    await expect(host.locator("#score-image-panel")).toHaveAttribute("open", "");
    const calls = await host.evaluate(() => window.resultComposerCalls);
    expect(calls).toHaveLength(1);
    const [href, target, features] = calls[0];
    expect(href).toMatch(composer);
    expect(target).toBe("_blank");
    expect(features).toContain("noopener");
    const hostShare = new URL(href).searchParams.get("text");
    await expect(view(host, "score")).toBeVisible();
    expect(hostShare).toContain(`勝利・スコア ${await host.locator("#score-value").textContent()}`);
    expect(hostShare.split("\n")).toContain("Gastの尊厳を少し破壊した");
    expect(hostShare).toContain(publicUrl);

    await capture(host, "06-score");
    await host.locator("#return-to-room").click();
    await expect(view(host, "lobby")).toBeVisible();
    await expect(host.locator("#lobby-code")).toHaveText(code);
    await expect(view(guest, "score")).toBeVisible();
    await guest.reload();
    await expect(view(guest, "score")).toBeVisible();
    await guest.locator("#return-to-room").click();
    await expect(view(guest, "lobby")).toBeVisible();
    await host.locator("#ready").click();
    await guest.locator("#ready").click();
    await expect(view(host, "game")).toBeVisible();
    await expect(host.locator("#game-board")).not.toHaveAttribute("data-match-id", matchId);
    await expect(host.locator("#game-board")).toHaveAttribute("data-match-id", /^[0-9a-f-]{36}$/);
  } finally {
    await guestContext.close();
  }
});

test("only the owner can swap or remove a guest, and the guest can clear a remembered ID", async ({ page: host, browser, baseURL }) => {
  const code = await hostRoom(host, async () => {}, { enterLobby: false });
  await recordSounds(host);
  const guestContext = await browser.newContext({ baseURL, locale: "ja-JP", viewport: { width: 402, height: 700 }, isMobile: true });
  try {
    const guest = await guestContext.newPage();
    await guest.goto("./");
    await guest.locator("#prepare").click();
    await recordSounds(guest);
    await guest.locator("#player-name").fill("花子");
    await guest.getByRole("button", { name: `ルーム ${code} に参加` }).click();
    await expect(view(guest, "lobby")).toBeVisible();
    const challengerCount = page => page.evaluate(() => window.matchSounds.filter(cue => cue.kind === "challenger").length);
    await expect.poll(() => challengerCount(host)).toBe(1);
    await expect.poll(() => challengerCount(guest)).toBe(1);
    await expect(view(host, "register")).toBeVisible();
    await host.locator("#enter-lobby").click();
    await expect(guest.locator("#owner-actions")).toBeHidden();
    await guest.locator("#ready").click();
    await expect(host.locator("#lobby-players [data-seat='1'] [data-ready]")).toBeVisible();

    await host.locator("#swap-seats").click();
    await expect(host.locator("#lobby-players [data-local=true]")).toHaveAttribute("data-seat", "1");
    await expect(guest.locator("#lobby-players [data-local=true]")).toHaveAttribute("data-seat", "0");
    expect(await challengerCount(host)).toBe(1);
    await expect(guest.locator("#ready")).toBeEnabled();
    await host.locator("#kick-guest").click();
    await expect(view(guest, "register")).toBeVisible();
    await expect(guest.locator("#register-status")).toHaveText(/退出しました/);
    await expect(guest.locator("#join-code")).toHaveValue(code);
    await expect(host.locator("#lobby-players [data-seat='0']")).toHaveAttribute("data-present", "false");

    await guest.locator("#refresh-rooms").click();
    await expect(guest.getByRole("button", { name: `ルーム ${code} に参加` })).toBeVisible();
    await guest.locator("#join-button").click();
    await expect(guest.locator("#lobby-players [data-local=true]")).toHaveAttribute("data-seat", "0");
    await expect.poll(() => challengerCount(host)).toBe(2);
    await guest.locator("#leave-lobby").click();
    await expect(view(guest, "register")).toBeVisible();
    await expect(guest.locator("#join-code")).toHaveValue(code);
    await guest.locator("#clear-join-code").click();
    await expect(guest.locator("#join-code")).toHaveValue("");
    await expect(guest.locator("#clear-join-code")).toBeHidden();
    await guest.reload();
    await guest.locator("#prepare").click();
    await expect(guest.locator("#join-code")).toHaveValue("");

    await guest.locator("#join-code").fill(code);
    await guest.locator("#join-button").click();
    await expect(view(guest, "lobby")).toBeVisible();
    await host.locator("#lobby-home").click();
    await expect(view(guest, "register")).toBeVisible();
    await expect(guest.locator("#register-status")).toHaveText("相手が退出しました。");
    await guest.reload();
    await expect(view(guest, "home")).toBeVisible();
  } finally {
    await guestContext.close();
  }
});

test("an expired invitation closes the preview and allows the owner to create again", async ({ page }) => {
  let socket;
  await page.routeWebSocket("**/v1/rooms/*/socket", route => { socket = route; });
  await hostRoom(page, async () => {}, { enterLobby: false });
  await expect(page.locator("#create-room")).toBeDisabled();
  await expect.poll(() => Boolean(socket)).toBe(true);
  socket.send(JSON.stringify({ type: "error", code: "expired" }));
  await expect(view(page, "register")).toBeVisible();
  await expect(page.locator("#created-room")).toBeHidden();
  await expect(page.locator("#create-room")).toBeEnabled();
  await expect(page.locator("#register-status")).toHaveText("ルームの有効期限が切れました。");
});

test("cancelling while the server accepts a join releases the seat before retry", async ({ page: host, browser, baseURL }) => {
  const code = await hostRoom(host, async () => {});
  const context = await browser.newContext({ baseURL, locale: "ja-JP", viewport: { width: 402, height: 700 }, isMobile: true });
  try {
    const guest = await context.newPage();
    let acceptJoin, deliverReply;
    const accepted = new Promise(resolve => { acceptJoin = resolve; });
    const deliver = new Promise(resolve => { deliverReply = resolve; });
    await guest.route(`**/v1/rooms/${code}/join`, async route => {
      const response = await route.fetch();
      acceptJoin(response.status());
      await deliver;
      await route.fulfill({ response });
    }, { times: 1 });
    await guest.goto("./");
    await guest.locator("#prepare").click();
    await guest.locator(`#room-list button[value="${code}"]`).click();
    try {
      expect(await accepted).toBe(200);
      await view(guest, "register").locator("[data-home]").click();
      await guest.locator("#prepare").click();
      await guest.locator("#join-code").fill(code);
      await guest.locator("#join-button").click();
    } finally {
      deliverReply();
    }
    await expect(view(guest, "lobby")).toBeVisible();
    await expect(guest.locator("#ready")).toBeEnabled();
  } finally {
    await context.close();
  }
});

test("leaving a score releases the seat and kicking a seat preserves the other score", async ({ page: host, browser, baseURL }) => {
  const code = await hostRoom(host, async () => {});
  const context = await browser.newContext({ baseURL, locale: "ja-JP", viewport: { width: 402, height: 700 }, isMobile: true });
  try {
    const guest = await context.newPage();
    await guest.goto(`./#room=${code}`);
    await guest.locator("#join-button").click();
    async function playToScore() {
      await host.locator("#ready").click();
      await guest.locator("#ready").click();
      await host.locator("#forfeit").click();
      await host.locator("#confirm-forfeit").click();
      await Promise.all([host, guest].map(page => page.locator("#show-score").click()));
    }

    await playToScore();
    let leaveAttempts = 0;
    await guest.route(`**/v1/rooms/${code}/leave`, route => {
      if (++leaveAttempts === 1) return route.abort("failed");
      return route.continue();
    });
    await view(guest, "score").locator("[data-home]").click();
    await host.locator("#return-to-room").click();
    await expect(host.locator("#lobby-players [data-seat='1']")).toHaveAttribute("data-present", "false");
    expect(leaveAttempts).toBeGreaterThanOrEqual(2);
    await guest.locator("#prepare").click();
    await guest.locator("#join-button").click();
    await playToScore();

    const score = await guest.locator("#score-value").textContent();
    await host.locator("#return-to-room").click();
    await host.locator("#kick-guest").click();
    await expect(guest.locator("#return-to-room")).toBeHidden();
    await expect(guest.locator("#score-value")).toHaveText(score);
    await guest.reload();
    await expect(view(guest, "score")).toBeVisible();
    await expect(guest.locator("#return-to-room")).toBeHidden();
    await expect(guest.locator("#score-value")).toHaveText(score);
    await expect(guest.locator("#score-share")).toBeEnabled();
    await view(guest, "score").locator("[data-home]").click();
    await expect(view(guest, "home")).toBeVisible();
  } finally {
    await context.close();
  }
});

test("a lost join reply releases the seat without the host removing anyone", async ({ page: host, browser, baseURL }) => {
  const code = await hostRoom(host, async () => {});
  const guest = await browser.newPage({ baseURL, locale: "ja-JP" });
  try {
    await guest.goto(`./#room=${code}`);
    await guest.route(`**/v1/rooms/${code}/join`, async route => {
      expect((await route.fetch()).status()).toBe(200);
      await route.abort("failed");
    }, { times: 1 });
    await guest.locator("#join-button").click();
    await expect(guest.locator("#register-status")).toContainText(/通信|接続/);
    await view(guest, "register").locator("[data-home]").click();
    await expect(host.locator("#lobby-players [data-present=true]")).toHaveCount(1);
    await guest.locator("#prepare").click();
    await guest.locator("#join-button").click();
    await expect(view(guest, "lobby")).toBeVisible();
  } finally { await guest.close(); }
});

test("leaving in the final countdown second still interrupts a match if the request arrives after start", async ({ page: host, browser, baseURL }) => {
  const code = await hostRoom(host, async () => {});
  const guest = await browser.newPage({ baseURL, locale: "ja-JP" });
  let deliver;
  const release = new Promise(resolve => { deliver = resolve; });
  try {
    await guest.goto(`./#room=${code}`);
    await guest.locator("#join-button").click();
    await expect(guest.locator("#ready")).toBeEnabled();
    // Keep both connections open until the server has started the round.
    await guest.evaluate(() => {
      const close = WebSocket.prototype.close;
      WebSocket.prototype.close = function (...args) {
        setTimeout(() => close.apply(this, args), 4500);
      };
    });
    await guest.route(`**/v1/rooms/${code}/leave`, async route => {
      await release;
      await route.continue();
    });
    await host.locator("#ready").click();
    await guest.locator("#ready").click();
    await expect(guest.locator("#countdown")).toHaveText("1");
    await guest.locator("#leave-lobby").click();
    await expect(view(guest, "register")).toBeVisible();
    await expect(view(host, "game")).toBeVisible();
    deliver();
    await host.locator("#show-score").click();
    await expect(host.locator("#score-value")).toHaveText("—");
    await host.locator("#return-to-room").click();
    await expect(host.locator("#lobby-players [data-present=true]")).toHaveCount(1);
  } finally { deliver(); await guest.close(); }
});

test("an offline host disappears from the list and an invited guest sees when the host returns", async ({ page: host, browser, baseURL }) => {
  const code = await hostRoom(host, async () => {});
  const guest = await browser.newPage({ baseURL, locale: "ja-JP" });
  try {
    await guest.goto("./");
    await guest.locator("#prepare").click();
    const listing = guest.locator(`#room-list button[value="${code}"]`);
    await expect(listing).toBeVisible();
    await host.context().setOffline(true);
    await expect(async () => {
      const loaded = guest.waitForResponse(response => response.url().endsWith("/v1/rooms") && response.request().method() === "GET");
      await guest.locator("#refresh-rooms").click();
      await loaded;
      await expect(listing).toHaveCount(0, { timeout: 700 });
    }).toPass({ timeout: 20000 });
    await guest.locator("#join-code").fill(code);
    await guest.locator("#join-button").click();
    await expect(guest.locator("#lobby-status")).toContainText("相手の接続が切れました");
    await expect(guest.locator("#ready")).toBeDisabled();
    await host.context().setOffline(false);
    await expect(guest.locator("#ready")).toBeEnabled();
  } finally { await guest.close(); }
});

test("both ready once across a delayed join and an offline exit survives closing the guest tab", async ({ page: host, browser, baseURL }) => {
  let delayHost = false;
  const delayed = [];
  await host.routeWebSocket("**/v1/rooms/*/socket", client => {
    const server = client.connectToServer();
    server.onMessage(message => {
      if (delayHost) delayed.push(() => client.send(message));
      else client.send(message);
    });
  });
  const code = await hostRoom(host, async () => {});
  const context = await browser.newContext({ baseURL, locale: "ja-JP" });
  try {
    const guest = await context.newPage();
    await guest.goto(`./#room=${code}`);
    delayHost = true;
    await guest.locator("#join-button").click();
    await expect(guest.locator("#ready")).toBeEnabled();
    await expect(host.locator("#lobby-players [data-present=true]")).toHaveCount(1);
    await host.locator("#ready").click();
    await guest.locator("#ready").click();
    delayHost = false;
    for (const deliver of delayed) deliver();
    await expect(view(guest, "game")).toBeVisible({ timeout: 10000 });

    await context.setOffline(true);
    await guest.locator("#disconnected-home").click();
    await expect(view(guest, "home")).toBeVisible();
    await guest.close();
    await context.setOffline(false);
    await expect(view(host, "announcement")).toBeVisible({ timeout: 20000 });
    await host.locator("#show-score").click();
    await expect(host.locator("#score-value")).toHaveText("—");
    await host.locator("#return-to-room").click();
    await expect(view(host, "lobby")).toBeVisible();

    const next = await context.newPage();
    await next.goto(`./#room=${code}`);
    await next.locator("#join-button").click();
    await expect(view(next, "lobby")).toBeVisible();
    await expect(next.locator("#ready")).toBeEnabled();
  } finally { await context.close(); }
});

test("the home share button stays visible below the ranking and opens the X composer", async ({ page, context }) => {
  await page.setViewportSize({ width: 402, height: 700 });
  await page.goto("./");
  await page.locator("#language").selectOption("ja");
  await page.addStyleTag({ content: 'a[href^="https://twitter.com/intent/"] { display: none !important; }' });
  const shareButton = page.getByRole("button", { name: "Xにシェア", exact: true });
  await expect(page.locator("#home-ranking + #home-share")).toBeInViewport();
  await expectShareColors(shareButton);
  await context.route(composer, route => route.fulfill({ contentType: "text/html", body: "<h1>X share</h1>" }));
  const [tab] = await Promise.all([context.waitForEvent("page"), shareButton.click()]);
  await tab.waitForURL(composer);
  expect(new URL(tab.url()).searchParams.get("text").split("\n")).toEqual([
    "尊厳を賭けようか3", "尊厳を賭けるのに距離なんて関係ない！", publicUrl
  ]);
  await expect(view(page, "home")).toBeVisible();
});

test("manual invite is selectable when clipboard fails and all original languages load", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText() { return Promise.reject(new Error("unavailable")); } }
    });
  });
  await page.goto("./");
  await expect(page.locator("#language option")).toHaveCount(15);
  const thumbnail = await page.evaluate(async () => {
    const url = new URL(document.querySelector('meta[property="og:image"]').content);
    const picture = new Image();
    picture.src = url.pathname;
    await picture.decode();
    return [picture.naturalWidth, picture.naturalHeight];
  });
  expect(thumbnail).toEqual([1200, 630]);
  for (const locale of ["zh-Hant", "fr", "th", "ja"]) {
    await page.locator("#language").selectOption(locale);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
  }
  await page.locator("#prepare").click();
  await page.locator("#join-button").click();
  await expect(page.locator("#register-status")).toHaveText("4桁のルームIDを入力してください。");
  await page.locator("#create-room").click();
  await expect(page.locator("#invite-code")).toHaveValue(/^[0-9]{4}$/);
  await page.locator("#copy-room").click();
  await expect(page.locator("#copy-status")).toHaveText(/IDを選択してコピー/);
  const selection = await page.locator("#invite-code").evaluate(input => [input.selectionStart, input.selectionEnd]);
  expect(selection).toEqual([0, 4]);
  // In-app blockers can hide links that already point to a social sharing service.
  await page.addStyleTag({ content: 'a[href^="https://twitter.com/intent/"] { display: none !important; }' });
  const shareButton = page.getByRole("button", { name: "Xでシェア" });
  await expect(shareButton).toBeVisible();
  await expectShareColors(shareButton);
  const copy = await page.locator("#copy-room").boundingBox();
  const share = await shareButton.boundingBox();
  expect(share.x).toBeGreaterThan(copy.x + copy.width);
  expect(share.y).toBeCloseTo(copy.y);

  const code = await page.locator("#invite-code").inputValue();
  const text = await sharedText(page, shareButton);
  expect(text.split("\n")).toEqual([
    "私と尊厳を賭けようよ！", `ルームID：${code}`, "#尊厳を賭けようか3", `${publicUrl}#room=${code}`
  ]);
  await expect(page.locator("#invite-code")).toHaveValue(code);
  await expect(shareButton).toBeVisible();
});

const sampleRoom = "0937";
const sampleMatch = "01234567-89ab-cdef-0123-456789abcdef";
const samplePlayers = [
  { name: "Host", faceId: 12, ready: true, connected: true },
  { name: "Guest", faceId: 13, ready: true, connected: true }
];

function roomPacket(phase, generation = 1) {
  return {
    type: "room", code: sampleRoom, phase, generation, seat: 0,
    players: phase === "waiting" ? [samplePlayers[0], null] : samplePlayers,
    matchId: phase === "waiting" ? null : sampleMatch,
    serverNow: Date.now(), expiresAt: Date.now() + 60_000,
    startAt: null, pauseDeadline: null
  };
}

async function resumeGame(page) {
  await page.addInitScript(({ code, matchId }) => {
    localStorage.setItem("songen_language", "ja");
    sessionStorage.setItem("songen3_active_room", JSON.stringify({
      code, matchId, seat: 0, seatKey: "0".repeat(32), screen: "game"
    }));
  }, { code: sampleRoom, matchId: sampleMatch });
}

test("both room roles can reload after a connection failure and keep their seat", async ({ browser, baseURL }, testInfo) => {
  for (const owner of [true, false]) {
    const seat = owner ? 1 : 0;
    const context = await browser.newContext({ baseURL, locale: "ja-JP", viewport: { width: 402, height: 700 }, isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      const seatKey = "a".repeat(32);
      await page.addInitScript(({ code, seat, owner, seatKey }) => {
        if (sessionStorage.getItem("test-room-seeded")) return;
        sessionStorage.setItem("test-room-seeded", "true");
        sessionStorage.setItem("songen3_active_room", JSON.stringify({ code, seat, owner, seatKey, screen: "lobby" }));
      }, { code: sampleRoom, seat, owner, seatKey });

      let documentLoads = 0;
      let initialSocket;
      let connectionDropped = false;
      let lastAuth;
      page.on("request", request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentLoads++;
      });
      await page.routeWebSocket(`**/v1/rooms/${sampleRoom}/socket`, socket => {
        socket.onMessage(raw => {
          const packet = JSON.parse(raw);
          if (packet.type !== "auth") return;
          if (connectionDropped && documentLoads === 1) {
            socket.send(JSON.stringify({ type: "error", code: "network" }));
            return;
          }
          initialSocket ??= socket;
          lastAuth = packet;
          socket.send(JSON.stringify({
            ...roomPacket("waiting"), owner, seat, layout: 1,
            players: samplePlayers.map(player => ({ ...player, ready: false })),
          }));
        });
      });

      await page.goto("./");
      const reload = page.getByRole("button", { name: "再読み込み" });
      await expect(page.locator("#ready")).toBeEnabled();
      await expect(reload).toBeHidden();
      if (owner) {
        for (const label of ["席を入れ替える", "相手を外す"]) {
          const button = page.getByRole("button", { name: label });
          await expect(button).toBeVisible();
          expect(await button.evaluate(node => {
            const labelRange = document.createRange();
            labelRange.selectNodeContents(node);
            return labelRange.getClientRects().length;
          })).toBe(1);
        }
      }

      connectionDropped = true;
      initialSocket.close({ code: 1011, reason: "test disconnect" });
      await expect(reload).toBeVisible();
      await expect(page.locator("#ready")).toBeDisabled();
      await page.screenshot({ path: testInfo.outputPath(`screen-lobby-reload-${owner ? "owner" : "guest"}.png`), scale: "css" });
      await Promise.all([page.waitForEvent("load"), reload.click()]);
      await expect(view(page, "lobby")).toBeVisible();
      await expect(page.locator("#lobby-code")).toHaveText(sampleRoom);
      await expect(page.locator("#lobby-players [data-local=true]")).toHaveAttribute("data-seat", String(seat));
      await expect(page.locator("#ready")).toBeEnabled();
      await expect(reload).toBeHidden();
      expect(lastAuth.seatKey).toBe(seatKey);
    } finally {
      await context.close();
    }
  }
});

test("desktop keyboard settings save immediately and control the next match", async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({
    baseURL, locale: "ja-JP", viewport: { width: 1024, height: 768 }, isMobile: false, hasTouch: false,
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15",
  });
  try {
    const page = await context.newPage();
    await page.goto("./");
    const settings = page.getByRole("button", { name: "設定", exact: true });
    await expect(page.locator("#rules + #open-keyboard-settings")).toBeVisible();
    await settings.click();
    const dialog = page.getByRole("dialog", { name: "設定" });
    const labels = dialog.locator("kbd");
    await expect(labels).toHaveText(["↑", "↓", "←", "→", "W", "D"]);
    const choose = async (action, key) => {
      const row = dialog.locator(`[data-binding="${action}"]`);
      await row.click();
      await page.keyboard.press(key);
      await expect(row).toHaveAttribute("aria-pressed", "false");
    };
    await choose("attackPressed", "d");
    await expect(labels).toHaveText(["↑", "↓", "←", "→", "D", "W"]);
    await choose("attackPressed", "f");
    await choose("guardPressed", "g");
    await choose("jumpPressed", "j");
    await page.reload();
    await settings.click();
    await expect(labels).toHaveText(["J", "↓", "←", "→", "F", "G"]);
    await page.screenshot({ path: testInfo.outputPath("screen-pc-keyboard.png"), scale: "css" });
    await dialog.getByRole("button", { name: "閉じる" }).click();

    const { createMatch, toSnapshot } = await import("../../game/rules.js");
    const snapshot = toSnapshot(createMatch({ matchId: sampleMatch, players: samplePlayers }));
    const inputs = [];
    await page.routeWebSocket(`**/v1/rooms/${sampleRoom}/socket`, socket => {
      socket.onMessage(raw => {
        const packet = JSON.parse(raw);
        if (packet.type === "input") inputs.push(packet.input);
        if (packet.type !== "auth") return;
        socket.send(JSON.stringify(roomPacket("playing")));
        socket.send(JSON.stringify({ type: "snapshot", matchId: sampleMatch, phase: "playing", snapshot, events: [], acks: [0, 0] }));
      });
    });
    await resumeGame(page);
    await page.reload();
    await expect(page.locator('[data-control="attackPressed"]')).toBeEnabled();
    await page.keyboard.press("w");
    await page.keyboard.press("d");
    await page.keyboard.press("f");
    await page.keyboard.press("g");
    await page.keyboard.press("j");
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => inputs.length).toBe(5);
    expect(inputs.slice(0, 4).map(input => Object.keys(input).filter(action => input[action]))).toEqual([
      ["attackPressed"], ["guardPressed"], ["jumpPressed"], ["right"]
    ]);
    expect(Object.values(inputs[4]).some(Boolean)).toBe(false);
  } finally {
    await context.close();
  }
});

test("a restarted server can confirm interruption at an older checkpoint", async ({ page }) => {
  const { createMatch, toSnapshot } = await import("../../game/rules.js");
  const state = createMatch({ matchId: sampleMatch, players: samplePlayers });
  state.statsBySeat[0].score = 120;
  state.players[0].stamina = 3;
  const snapshot = { ...toSnapshot(state), tick: 61 };
  const finalSnapshot = { ...snapshot, tick: 60 };
  let socket;
  await resumeGame(page);
  await page.routeWebSocket(`**/v1/rooms/${sampleRoom}/socket`, route => {
    socket = route;
    route.onMessage(raw => {
      if (JSON.parse(raw).type !== "auth") return;
      route.send(JSON.stringify(roomPacket("playing")));
      route.send(JSON.stringify({ type: "snapshot", matchId: sampleMatch, phase: "playing", snapshot, events: [], acks: [0, 0] }));
    });
  });
  await page.goto("./");
  const board = page.locator("#game-board");
  await expect(board).toHaveAttribute("data-tick", "61");
  await expect(page.locator("#battle-score")).toHaveText("120");
  await expect(page.locator("#stamina-value")).toHaveText("3.0");
  socket.send(JSON.stringify({ type: "snapshot", matchId: sampleMatch, phase: "playing", snapshot: { ...snapshot, tick: 59 }, events: [], acks: [0, 0] }));
  await expect(board).toHaveAttribute("data-tick", "61");
  await expect(page.locator("#battle-score")).toHaveText("120");
  await expect(page.locator("#stamina-value")).toHaveText("3.0");
  socket.send(JSON.stringify({
    type: "finished", matchId: sampleMatch, finalSnapshot, players: samplePlayers,
    outcomeBySeat: ["interrupted", "interrupted"], scoreBySeat: [null, null], statsBySeat: [],
    expiresAt: Date.now() + 60_000, reason: "interrupted"
  }));
  await expect(view(page, "announcement")).toBeVisible();
  await expect(page.locator("#announcement-outcome")).toHaveText("通信中断");
  await expect(page.locator("#final-board")).toHaveAttribute("data-tick", "60");
  await page.locator("#show-score").click();
  await expect(page.locator("#score-value")).toHaveText("—");
});

test("seat revocation leaves the last board visible without inventing a result", async ({ page }) => {
  const { createMatch, toSnapshot } = await import("../../game/rules.js");
  const snapshot = toSnapshot(createMatch({ matchId: sampleMatch, players: samplePlayers }));
  let socket;
  await resumeGame(page);
  await page.routeWebSocket(`**/v1/rooms/${sampleRoom}/socket`, route => {
    socket = route;
    route.onMessage(raw => {
      if (JSON.parse(raw).type !== "auth") return;
      route.send(JSON.stringify(roomPacket("playing")));
      route.send(JSON.stringify({ type: "snapshot", matchId: sampleMatch, phase: "playing", snapshot, events: [], acks: [0, 0] }));
    });
  });
  await page.goto("./");
  await expect(page.locator("#game-board")).toHaveAttribute("data-tick", "0");
  socket.send(JSON.stringify({ type: "error", code: "credentials" }));
  await expect(view(page, "game")).toBeVisible();
  await expect(page.locator("#battle-status")).toHaveText("この席には接続できません。");
  await expect(page.locator("#game-board")).toHaveAttribute("data-tick", "0");
  await expect(view(page, "announcement")).toBeHidden();
  await page.locator("#disconnected-home").click();
  await expect(view(page, "home")).toBeVisible();
});

test("a return request retries after reconnect and sends once per connection", async ({ page }) => {
  const { createMatch, toSnapshot, resolveMatch } = await import("../../game/rules.js");
  const state = createMatch({ matchId: sampleMatch, players: samplePlayers });
  const final = {
    type: "finished", matchId: sampleMatch, finalSnapshot: toSnapshot(state), players: samplePlayers,
    ...resolveMatch(state, "forfeit", ["win", "loss"]), expiresAt: Date.now() + 60_000, rankingStatus: "sent"
  };
  let connections = 0;
  const returningGenerations = [];
  const authMatchIds = [];
  await resumeGame(page);
  await page.routeWebSocket(`**/v1/rooms/${sampleRoom}/socket`, socket => {
    const generation = ++connections;
    socket.onMessage(raw => {
      const message = JSON.parse(raw);
      if (message.type === "auth") {
        authMatchIds.push(message.matchId);
        socket.send(JSON.stringify(roomPacket("finished", generation)));
        socket.send(JSON.stringify(final));
        if (generation === 2) socket.send(JSON.stringify(roomPacket("finished", generation)));
      }
      if (message.type === "returnToRoom") {
        returningGenerations.push(message.generation);
        if (generation === 1) {
          socket.send(JSON.stringify({ type: "error", code: "disconnected" }));
          socket.close();
        }
        else socket.send(JSON.stringify(roomPacket("waiting", generation)));
      }
    });
  });
  await page.goto("./");
  await page.locator("#show-score").click();
  await page.locator("#return-to-room").click();
  await expect(view(page, "lobby")).toBeVisible();
  expect(authMatchIds).toEqual([sampleMatch, null]);
  expect(returningGenerations).toEqual([1, 2]);
});

test("crouched feet stay on the board and the last foot keeps its place in the result", async ({ page: host, browser, baseURL }) => {
  await host.setViewportSize({ width: 402, height: 700 });
  const code = await hostRoom(host, async () => {});
  const guestContext = await browser.newContext({ baseURL, viewport: { width: 700, height: 402 }, isMobile: true, hasTouch: true });
  try {
    const guest = await guestContext.newPage();
    await guest.goto(`./#room=${code}`);
    await guest.locator("#join-button").click();
    await guest.locator("#ready").click();
    await host.locator("#ready").click();
    await expect(view(host, "game")).toBeVisible();
    const down = host.locator('[data-control="crouch"]');
    await down.dispatchEvent("pointerdown", { pointerId: 45, button: 0, pointerType: "touch" });
    for (const damage of [1, 2]) {
      await host.locator('[data-control="attackPressed"]').tap();
      await expect(part(guest, "game-board", 1, "leftFoot")).toHaveAttribute("data-damage", String(damage));
      if (damage === 1) await host.waitForTimeout(650);
    }
    for (const page of [host, guest]) {
      const foot = part(page, "game-board", 0, "rightFoot");
      const geometry = await foot.evaluate(el => {
        const box = el.getBoundingClientRect();
        const root = el.closest(".fighter").getBoundingClientRect();
        const scale = root.width / 132;
        return {
          x: (box.x + box.width / 2 - root.x - root.width / 2) / scale,
          y: (box.y + box.height / 2 - root.y - root.height / 2) / scale,
          inside: box.bottom <= el.closest(".board").getBoundingClientRect().bottom,
        };
      });
      expect(geometry.x).toBeCloseTo(19, 1);
      expect(geometry.y).toBeCloseTo(10, 1);
      expect(geometry.inside).toBe(true);
      await expect(part(page, "game-board", 1, "leftFoot")).toHaveText("🦵");
      await expect(part(page, "game-board", 1, "rightFoot")).toBeEmpty();
    }
    await guest.locator("#forfeit").click();
    await guest.locator("#confirm-forfeit").click();
    for (const page of [host, guest]) {
      await expect(view(page, "announcement")).toBeVisible();
      await expect(part(page, "final-board", 1, "leftFoot")).toHaveText("🦵");
      await expect(part(page, "final-board", 1, "rightFoot")).toBeEmpty();
    }
  } finally {
    await guestContext.close();
  }
});

for (const mobileSeat of [0, 1]) {
  test(`touch movement and desktop keys share a room with mobile in seat ${mobileSeat + 1}`, async ({ page: mobile, browser, baseURL }) => {
    await mobile.setViewportSize(mobileSeat ? { width: 874, height: 402 } : { width: 402, height: 700 });
    const desktop = await browser.newPage({ baseURL, viewport: { width: 1100, height: 780 }, isMobile: false, hasTouch: false });
    const seats = mobileSeat === 0 ? [mobile, desktop] : [desktop, mobile];
    const pcSeat = 1 - mobileSeat;
    const x = (page, seat) => page.locator(`#game-board .fighter[data-seat="${seat}"]`).evaluate(el => parseFloat(el.style.left));
    try {
      const [host, guest] = seats;
      await host.goto("./");
      await host.locator("#prepare").click();
      await host.locator("#create-room").click();
      await expect(host.locator("#invite-code")).toHaveValue(/^\d{4}$/);
      const code = await host.locator("#invite-code").inputValue();
      await host.locator("#enter-lobby").click();
      await guest.goto(`./#room=${code}`);
      await guest.locator("#join-button").click();
      await guest.locator("#ready").click();
      await host.locator("#ready").click();
      const outward = mobileSeat === 0 ? "left" : "right";
      const inward = mobileSeat === 0 ? "right" : "left";
      const outButton = mobile.locator(`[data-control="${outward}"]`);
      const inButton = mobile.locator(`[data-control="${inward}"]`);
      const inwardSign = mobileSeat === 0 ? 1 : -1;
      await expect(outButton).toBeEnabled();
      await expect(view(mobile, "game")).toBeVisible();
      // From the opening distance, the jump punch reaches the standing head in either direction.
      await mobile.locator('[data-control="jumpPressed"]').tap();
      await mobile.locator('[data-control="attackPressed"]').tap();
      for (const page of seats) await expect(part(page, "game-board", pcSeat, "head")).toHaveAttribute("data-damage", "1");
      await expect(mobile.locator(`#game-board .fighter[data-seat="${mobileSeat}"]`)).toHaveAttribute("data-posture", "stand");
      await desktop.keyboard.press("ArrowUp");
      await desktop.keyboard.press("w");
      for (const page of seats) await expect(part(page, "game-board", mobileSeat, "head")).toHaveAttribute("data-damage", "1");
      const mobileStart = await x(mobile, mobileSeat);
      const pcStart = await x(mobile, pcSeat);
      const key = pcSeat === 0 ? "ArrowLeft" : "ArrowRight";
      await desktop.keyboard.down(key);
      await outButton.tap();
      for (const page of seats) {
        await expect.poll(async () => (mobileStart - await x(page, mobileSeat)) * inwardSign).toBeGreaterThan(0);
        await expect.poll(async () => (await x(page, pcSeat) - pcStart) * inwardSign).toBeGreaterThan(0);
      }
      await desktop.keyboard.up(key);

      const touch = { pointerType: "touch", pointerId: 32, button: 0, buttons: 1 };
      // Even if the opening tap reached the wall, there is room to move inward.
      const beforeHold = await x(desktop, mobileSeat);
      await inButton.dispatchEvent("pointerdown", touch);
      await mobile.locator('[data-control="attackPressed"]').tap();
      await expect(inButton).toHaveAttribute("data-pressed", "true");
      await expect.poll(async () => (await x(desktop, mobileSeat) - beforeHold) * inwardSign).toBeGreaterThan(8);
      const box = await outButton.boundingBox();
      const beforeSlide = await x(desktop, mobileSeat);
      await inButton.dispatchEvent("pointermove", { ...touch, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 });
      await expect(outButton).toHaveAttribute("data-pressed", "true");
      await expect.poll(async () => (beforeSlide - await x(desktop, mobileSeat)) * inwardSign).toBeGreaterThan(8);
      await inButton.dispatchEvent("pointercancel", touch);
      await expect(mobile.locator('[data-control][data-pressed="true"]')).toHaveCount(0);
      await mobile.locator("#forfeit").click();
      await mobile.locator("#confirm-forfeit").click();
      for (const page of seats) await expect(view(page, "announcement")).toBeVisible();
    } finally { await desktop.close(); }
  });
}

test("the scoreboard shows all five counts, the points verdict and the final score", async ({ page }) => {
  const { createMatch, stepMatch } = await import("../../game/rules.js");
  let state = createMatch({ matchId: sampleMatch, players: samplePlayers });
  state.players[0].x = 60;
  state.players[1].x = 320;
  for (const fighter of state.players) {
    for (const foot of ["leftFoot", "rightFoot"]) fighter.parts[foot] = { broken: true, damage: 2 };
  }
  state.statsBySeat[1].attacks = 1;
  let socket;
  await resumeGame(page);
  await page.routeWebSocket(`**/v1/rooms/${sampleRoom}/socket`, route => route.onMessage(raw => {
    if (JSON.parse(raw).type !== "auth") return;
    socket = route;
    route.send(JSON.stringify(roomPacket("playing")));
  }));
  await page.goto("./");
  await expect(view(page, "game")).toBeVisible();
  for (let tick = 1; tick <= 301; tick++) {
    state = stepMatch(state).state;
    if ((tick - 1) % 60 !== 0 || state.final) continue;
    socket.send(JSON.stringify({ type: "snapshot", matchId: sampleMatch, phase: "playing", snapshot: state, events: [], acks: [0, 0] }));
    await expect(page.locator("#battle-status")).toHaveText(`得点判定まで あと${5 - (tick - 1) / 60}`);
  }
  socket.send(JSON.stringify({ type: "finished", ...state.final, matchId: sampleMatch,
    finalSnapshot: state, players: samplePlayers, expiresAt: Date.now() + 60000 }));
  await expect(page.locator("#announcement-outcome")).toHaveText("勝利");
  await expect(page.locator("#announcement-reason")).toContainText("得点判定");
  await page.locator("#show-score").click();
  await expect(page.locator("#score-value")).toHaveText("4,940");
});
