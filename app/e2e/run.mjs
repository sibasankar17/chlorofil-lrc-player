/**
 * `npm run test:e2e`: the browser suite against the built app and the fixture server
 * (`server.mjs`). One flow, one check per step: load, sign in, sync the library, open an album,
 * play, paste lyrics, time a line, word sync, review flags, publish, the stage, the sound, the sorter. Prints PASS /
 * FAIL per check and exits non-zero when one failed.
 */
import { chromium } from "@playwright/test";
import { startServer } from "./server.mjs";

const results = [];
async function check(id, run) {
  try {
    const detail = await run();
    results.push({ id, ok: true });
    console.log(`PASS  ${id}${detail ? `  — ${detail}` : ""}`);
  } catch (error) {
    results.push({ id, ok: false });
    if (process.env.E2E_SHOTS) {
      await page
        .screenshot({ path: `${process.env.E2E_SHOTS}/fail-${String(results.length)}.png` })
        .catch(() => undefined);
      const names = await page
        .locator("button[aria-label]")
        .evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")).slice(0, 40))
        .catch(() => []);
      console.log(`      buttons: ${names.join(" | ")}`);
    }
    if (results.filter((r) => !r.ok).length === 1) {
      const btns = await stage
        .locator("button")
        .evaluateAll((els) => els.map((e) => e.ariaLabel || e.textContent || ""))
        .catch(() => []);
      console.log(`      url: ${page.url()} | buttons: ${btns.slice(0, 20).join(" | ")}`);
    }
    const lines = String(error?.message ?? error).split("\n");
    const msg = lines.slice(0, 4).join(" | ");
    const stack = String(error?.stack ?? "").split("\n");
    const loc = stack.find((l) => l.includes("run.mjs"));
    console.log(`FAIL  ${id}  — ${msg}${loc ? ` (${loc.trim()})` : ""}`);
  }
}

const server = await startServer();
const browser = await chromium.launch({
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"],
});
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (message) => {
  const text = message.text();
  if (message.type() === "error" && !text.startsWith("Failed to load resource")) errors.push(text);
});

/** The stage card's frame. */
const stage = page.locator("main[data-chlorofil-card]");
/** A tile on the stage by its title: shown as text, or in the title's input on the focused tile. */
const tile = (title) =>
  stage
    .locator("article[data-chlorofil-card]")
    .filter({ has: page.locator(`:text("${title}"), input[value="${title}"]`) })
    .first();
/** Opens a tile: its Open button shows on hover. */
async function open(title) {
  const card = tile(title);
  await card.hover();
  await card.getByRole("button", { name: "Open", exact: true }).click();
  await page.waitForTimeout(400);
}
/** Back to the root. */
async function home() {
  await page.goto(`${server.url}#/`);
  await page.waitForTimeout(400);
}

await check("load: the seeded workspace shows its cards", async () => {
  await page.goto(server.url);
  await stage.waitFor({ state: "visible", timeout: 20000 });
  for (const title of [
    "Now playing",
    "Stage",
    "Sound",
    "Queue",
    "Library",
    "Navidrome",
    "Sorter",
    "To review",
    "Word sync",
  ]) {
    await tile(title).waitFor({ state: "visible", timeout: 10000 });
  }
});

await check("origin: the page runs as on the LAN, outside a secure context", async () => {
  if (await page.evaluate(() => window.isSecureContext)) {
    throw new Error("the suite runs in a secure context: LAN-only failures would not show");
  }
});

await check("sign in: the Navidrome card takes a user and shows it signed in", async () => {
  await open("Navidrome");
  await stage.getByLabel("Navidrome user").fill("tester");
  await stage.getByLabel("Password").fill("fixture-password");
  await stage.getByRole("button", { name: "Sign in" }).click();
  await stage.getByText("Signed in").waitFor({ timeout: 10000 });
});

await check("library: Sync from Navidrome creates the album cards", async () => {
  await home();
  await open("Library");
  await stage.getByRole("button", { name: /Sync from Navidrome/ }).click();
  await tile("First Light").waitFor({ timeout: 10000 });
  await tile("Second Wind").waitFor({ timeout: 10000 });
});

await check("library: settings allow sorting and grouping by year and alphabetically", async () => {
  // grouping by year puts each year's albums into a card of that year
  await stage.getByLabel("Group albums").selectOption("year");
  await tile("2011").waitFor({ timeout: 5000 });
  await tile("2016").waitFor({ timeout: 5000 });
  await stage.getByText("1 album", { exact: true }).first().waitFor({ timeout: 5000 });

  // alphabetically: a card per initial
  await stage.getByLabel("Group albums").selectOption("alpha");
  await tile("F").waitFor({ timeout: 5000 });
  await tile("S").waitFor({ timeout: 5000 });

  // Test sorting by year newest first and resetting grouping
  await stage.getByLabel("Sort albums").selectOption("year-desc");
  await stage.getByLabel("Group albums").selectOption("none");
  await tile("First Light").waitFor({ timeout: 5000 });

  // Also check the shell's Settings dialog for Library card
  await page.getByRole("button", { name: "Card actions" }).first().click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Sort albums by", { exact: true }).waitFor({ timeout: 10000 });
  await dialog.getByText("Group albums by", { exact: true }).waitFor({ timeout: 10000 });
  await page.keyboard.press("Escape");
});

await check("album: opening it creates its songs, listed in its track list", async () => {
  await open("First Light");
  await stage.getByRole("table").waitFor({ timeout: 10000 });
  for (const title of ["Morning Song", "Noon Song", "Evening Song"]) {
    await stage.getByRole("table").getByText(title, { exact: true }).waitFor({ timeout: 10000 });
  }
});

await check("album: Analyse songs fills key and tempo", async () => {
  await stage.getByRole("button", { name: /Analyse songs/ }).click();
  await stage.getByRole("table").getByText("8B").first().waitFor({ timeout: 15000 });
});

await check("album: Analyse raag reads each song's melody", async () => {
  await stage.getByRole("button", { name: "Analyse raag" }).click();
  await stage.getByRole("button", { name: /raag/i }).waitFor({ state: "detached", timeout: 15000 });
  await stage.getByRole("table").getByText("Yaman").first().waitFor({ timeout: 10000 });
});

await check("play: Play album makes the player card play the first song", async () => {
  await stage.getByRole("button", { name: /Play album/ }).click();
  await home();
  await tile("Now playing").getByText("Morning Song").waitFor({ timeout: 10000 });
  await tile("Now playing").getByText("Playing", { exact: true }).waitFor({ timeout: 10000 });
});

await check("album: a row's Play button plays that song", async () => {
  await open("Library");
  await open("First Light");
  await stage.getByRole("button", { name: "Play Noon Song", exact: true }).click();
  await home();
  await tile("Now playing").getByText("Noon Song").waitFor({ timeout: 10000 });
  await open("Library");
  await open("First Light");
  await stage.getByRole("button", { name: "Play Morning Song", exact: true }).click();
  await home();
  await tile("Now playing").getByText("Morning Song").waitFor({ timeout: 10000 });
});

await check("play: a second page shows it playing elsewhere and stays silent", async () => {
  const second = await browser.newContext({ viewport: { width: 1500, height: 900 } });
  const other = await second.newPage();
  await other.goto(server.url);
  const otherStage = other.locator("main[data-chlorofil-card]");
  await otherStage.waitFor({ state: "visible", timeout: 20000 });
  const player = otherStage
    .locator("article[data-chlorofil-card]")
    .filter({ has: other.locator(':text("Now playing"), input[value="Now playing"]') })
    .first();
  await player.hover();
  await player.getByRole("button", { name: "Open", exact: true }).click();
  await otherStage.getByText(/Playing on another device/).waitFor({ timeout: 15000 });
  await otherStage.getByRole("button", { name: "Play", exact: true }).waitFor({ timeout: 5000 });
  await second.close();
});

const shot = async (name) => {
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
};

await check("lyrics: a song has a lyrics card; pasted lyrics become its line cards", async () => {
  await open("Library");
  await open("First Light");
  await stage.getByRole("table").getByText("Morning Song", { exact: true }).click();
  await stage.getByRole("button", { name: "Lyrics", exact: true }).click();
  await stage.getByLabel("Lyrics text").waitFor({ timeout: 10000 });
  await stage.getByLabel("Lyrics text").fill("first line here\nsecond line here\nthird line here");
  await stage.getByRole("button", { name: "Add as lines" }).click();
  await stage.getByText("0 / 3 lines timed").waitFor({ timeout: 10000 });
});

await check(
  "lyrics: Stamp times the chosen line at the playhead and chooses the next",
  async () => {
    const lineBar = stage.locator("#lyrics-line");
    const stampBtn = lineBar.getByRole("button", { name: /^Stamp = now/ });
    if (await stampBtn.isDisabled()) {
      await stage.getByRole("button", { name: "Play (Space)" }).click();
    }
    await stampBtn.click();
    await stage.getByText("1 / 3 lines timed").waitFor({ timeout: 10000 });
    await lineBar.getByText("2 / 3", { exact: true }).waitFor({ timeout: 5000 });
    await page.keyboard.press("l");
    await stage.getByText("2 / 3 lines timed").waitFor({ timeout: 10000 });
    await lineBar.getByText("3 / 3", { exact: true }).waitFor({ timeout: 5000 });
    await stampBtn.click();
    await stage.getByText("3 / 3 lines timed").waitFor({ timeout: 10000 });
    await shot("sync");
  },
);

await check("lyrics: a time typed into the table stamps the line", async () => {
  await stage.getByText("Lines as a table").click();
  const cell = stage.getByRole("grid").getByRole("textbox").first();
  await cell.fill("0:01.5");
  await cell.press("Tab");
  const linesPanel = stage.locator("#lyrics-lines");
  await linesPanel.locator("summary").click();
  const stampBtn = linesPanel.getByRole("button", { name: "00:01.50", exact: true });
  await stampBtn.waitFor({ timeout: 10000 });
});

await check("lyrics: Word sync ends by the service's event stream and flags words", async () => {
  await stage.getByRole("button", { name: /Word sync/ }).click();
  await stage.getByText(/words to review/).waitFor({ timeout: 20000 });
});

await check("lyrics: Review words accepts a flagged line", async () => {
  await stage.getByRole("button", { name: /^Next to check/ }).click();
  await stage.getByRole("button", { name: "Good line", exact: true }).click();
  await stage.getByText(/words to review/).waitFor({ state: "detached", timeout: 10000 });
});

await check("lyrics: Publish sends the timed lines to the service", async () => {
  await stage.getByRole("button", { name: /Publish \.lrc/ }).click();
  await page
    .getByText(/Published to/)
    .first()
    .waitFor({ timeout: 10000 });
  if (server.published.length !== 1 || !server.published[0].lrc.includes("first line here")) {
    throw new Error("the fixture service received no published lyrics");
  }
});

await check("song: holds Lyrics card and navigates between Song and Lyrics", async () => {
  await stage
    .getByRole("button", { name: /Morning Song/ })
    .first()
    .click();
  await stage.getByRole("button", { name: "Lyrics", exact: true }).waitFor({ timeout: 10000 });
  await stage.getByText("Published", { exact: true }).waitFor({ timeout: 10000 });
  await stage.getByRole("button", { name: "Lyrics", exact: true }).click();
  await stage.getByRole("button", { name: /Publish \.lrc/ }).waitFor({ timeout: 10000 });
});

await check("lyrics: Insert below and Stamp work in the line editor", async () => {
  const lineBar = stage.locator("#lyrics-line");
  await lineBar.getByText("1 / 3", { exact: true }).waitFor({ timeout: 10000 });
  await lineBar.getByRole("button", { name: "Line after" }).click();
  await lineBar.getByRole("button", { name: "Line after" }).click();
  await lineBar.getByText("3 / 3", { exact: true }).waitFor({ timeout: 5000 });
  await lineBar.getByRole("button", { name: "Insert below" }).click();
  await lineBar.getByText("4 / 4", { exact: true }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
  const textInput = lineBar.getByLabel("Line text");
  await textInput.fill("fourth line here");
  await textInput.press("Enter");
  const linesPanel = stage.locator("#lyrics-lines");
  await linesPanel.getByText("fourth line here").waitFor({ timeout: 5000 });
  const stampBtn = lineBar.getByRole("button", { name: /^Stamp = now/ });
  if (await stampBtn.isDisabled()) {
    await stage.getByRole("button", { name: "Play (Space)" }).click();
  }
  await stampBtn.click();
  await stage.getByText("4 / 4 lines timed").waitFor({ timeout: 10000 });
});

await check(
  "settings: the lyrics card's own settings are in the shell's Settings dialog",
  async () => {
    await page.getByRole("button", { name: "Card actions" }).first().click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog");
    try {
      await dialog.getByText("Offset", { exact: true }).waitFor({ timeout: 10000 });
      await dialog.getByText("Transition", { exact: true }).waitFor({ timeout: 10000 });
      await shot("settings");
    } finally {
      await page.keyboard.press("Escape");
    }
  },
);

await check("player: transport, settings with Reset, A-B loop and sleep timer", async () => {
  await home();
  await open("Queue");
  await stage.getByRole("button", { name: "Play Morning Song", exact: true }).click();
  await home();
  await open("Now playing");
  await stage.getByRole("button", { name: "Repeat: off" }).click();
  await stage.getByRole("button", { name: "Repeat: all" }).click();

  // Now playing settings dialog & Reset settings button
  await page.getByRole("button", { name: "Card actions" }).first().click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const settingsDialog = page.getByRole("dialog");
  await settingsDialog.getByText("Playback", { exact: true }).waitFor({ timeout: 10000 });
  await settingsDialog.getByRole("button", { name: "Reset settings" }).click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");

  // A-B loop
  await stage.getByRole("button", { name: "Set A" }).click();
  await stage.getByRole("button", { name: "Set B" }).click();
  await stage.getByRole("button", { name: "Toggle A-B loop" }).waitFor({ timeout: 5000 });
  await stage.getByRole("button", { name: "Clear A-B loop" }).click();
  await stage.getByRole("button", { name: "Set A" }).waitFor({ timeout: 5000 });

  // Sleep timer
  await stage.getByRole("button", { name: "Sleep timer" }).click();
  await stage.getByRole("button", { name: "15 minutes" }).click();
  await stage.getByRole("button", { name: "Cancel sleep timer" }).waitFor({ timeout: 5000 });
  await stage.getByRole("button", { name: "Cancel sleep timer" }).click();

  // the ways to the cards that go with the player
  for (const title of ["Stage", "Sound", "Queue"]) {
    await stage.getByRole("button", { name: new RegExp(`^${title}`) }).waitFor({ timeout: 5000 });
  }
  await page.waitForTimeout(1200);
  await shot("player");
});

await check(
  "player: Open waveform opens the playing song's timeline with Go to playhead",
  async () => {
    await stage.getByRole("button", { name: "Open waveform", exact: true }).click();
    await stage.getByRole("button", { name: "Go to playhead (C)" }).waitFor({ timeout: 10000 });
    await stage.getByRole("button", { name: "Go to playhead (C)" }).click();
  },
);

await check(
  "stage: its own card shows the playing song's lines; visualizer, HUD, transition, full screen",
  async () => {
    await home();
    await open("Stage");
    await stage
      .locator(".lrc-line")
      .filter({ hasText: /second\s+line\s+here/ })
      .first()
      .waitFor({ timeout: 10000 });
    for (const visual of [
      "radial",
      "ridge",
      "spectro",
      "scope",
      "L/R channels",
      "3D space",
      "fireworks",
      "3D tunnel",
      "3D terrain",
      "3D globe",
      "3D vortex",
      "3D helix",
      "3D constellation",
      "bars",
    ]) {
      await stage.getByRole("radio", { name: visual, exact: true }).click();
    }
    const hud = stage.getByLabel("Visualizer HUD");
    await hud.uncheck();
    if (await hud.isChecked()) throw new Error("the HUD switch stayed on");
    await hud.check();
    await stage.getByLabel("Lyric transition").selectOption("neon");
    await stage.locator('.lrc-lines[data-style="neon"]').waitFor({ timeout: 5000 });
    await stage.getByRole("radio", { name: "one line" }).click();
    await stage.getByRole("radio", { name: "all lines" }).click();

    // full screen: the visualizer and the lyrics alone, and back
    await stage.getByRole("button", { name: "Full screen", exact: true }).click();
    const exit = page.getByRole("button", { name: "Exit full screen" });
    await exit.waitFor({ timeout: 5000 });
    await shot("stage-full");
    await exit.click();
    await exit.waitFor({ state: "detached", timeout: 5000 });

    // the stage card's settings
    await page.getByRole("button", { name: "Card actions" }).first().click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Visualizer", { exact: true }).waitFor({ timeout: 10000 });
    await dialog.getByText("HUD", { exact: true }).waitFor({ timeout: 10000 });
    await page.keyboard.press("Escape");
    await shot("stage");
  },
);

await check("sound: its own card sets the speed and resets it", async () => {
  await home();
  await open("Sound");
  const sound = stage.getByRole("region", { name: "Sound" });
  await sound.getByLabel("Playback speed").fill("1.5");
  await sound.getByText("Speed 1.50×").waitFor({ timeout: 5000 });
  await sound.getByLabel("Equaliser 1k Hz").waitFor({ timeout: 5000 });
  await sound.getByRole("button", { name: "Reset sound" }).click();
  await sound.getByText("Speed 1.00×").waitFor({ timeout: 5000 });
});

await check(
  "queue: its own card, one row per song; a row plays, × removes, Clear empties",
  async () => {
    await home();
    await open("Queue");
    const queue = stage.getByRole("region", { name: "Queue" });
    const rows = queue.getByRole("listitem");
    await queue.getByText("3 songs", { exact: false }).waitFor({ timeout: 10000 });
    if ((await rows.count()) !== 3) throw new Error(`${String(await rows.count())} rows, not 3`);
    await queue.getByRole("button", { name: "Play Evening Song", exact: true }).click();
    await queue
      .locator('li[aria-current="true"]')
      .getByText("Evening Song")
      .waitFor({ timeout: 10000 });
    await shot("queue");
    await queue.getByRole("button", { name: "Remove Noon Song from the queue" }).click();
    await queue.getByText("2 songs", { exact: false }).waitFor({ timeout: 10000 });
    await queue.getByRole("button", { name: "Clear" }).click();
    await queue.getByText("Play an album, a playlist or a song").waitFor({ timeout: 10000 });
  },
);

await check("sorter: analysed songs are on the board by zone", async () => {
  await home();
  await open("Sorter");
  await tile("Morning Song").waitFor({ timeout: 10000 });
  await stage.getByRole("option", { name: "Mids" }).waitFor({ state: "attached", timeout: 10000 });
});

await check("sorter: by raag, songs are in their raag's lane", async () => {
  await stage.getByRole("tab", { name: "Raag" }).click();
  await stage.getByRole("option", { name: "Yaman" }).waitFor({ state: "attached", timeout: 10000 });
  await tile("Morning Song").waitFor({ timeout: 10000 });
  await stage.getByRole("tab", { name: "Instrument zone" }).click();
});

await check("word sync: jobs view shows current sync job and links to song card", async () => {
  await home();
  await open("Word sync");
  await stage.getByText("Current job").waitFor({ timeout: 10000 });
  await stage.getByRole("button", { name: "Open song card" }).first().click();
  await stage.getByText("Morning Song").first().waitFor({ timeout: 10000 });
});

await check("reload: the workspace comes back from the backend", async () => {
  await page.reload();
  await stage.waitFor({ state: "visible", timeout: 20000 });
  await home();
  await tile("Library")
    .getByText(/2 albums/)
    .waitFor({ timeout: 10000 });
});

await check("no page errors", async () => {
  if (errors.length > 0) throw new Error(errors.slice(0, 3).join(" | "));
});

await browser.close();
server.close();
const failed = results.filter((result) => !result.ok);
console.log(`\ne2e: ${String(results.length - failed.length)}/${String(results.length)} passed`);
process.exit(failed.length > 0 ? 1 : 0);
