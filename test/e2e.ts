/**
 * The end-to-end check: a fresh board in a temporary folder, built only through the CLI, then driven in headless
 * Chromium. Run with `bun test/e2e.ts`; it prints one line per check and exits 1 on any failure.
 */
import { spawn, spawnSync } from "node:child_process";
import { get } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const TABULA = fileURLToPath(new URL("../bin/tabula", import.meta.url));
const PYTHON = process.env.TABULA_PYTHON ?? "python3";
const dir = mkdtempSync(join(tmpdir(), "tabula-e2e-"));
const board = join(dir, "board");
let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  process.stdout.write(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}\n`);
}

function tabula(...args: string[]): string {
  const run = spawnSync(TABULA, [...args, "--board", board], { encoding: "utf8", env: { ...process.env, TABULA_PYTHON: PYTHON } });
  if (run.status !== 0) throw new Error(`tabula ${args.join(" ")} failed: ${run.stderr}`);
  return run.stdout;
}

writeFileSync(
  join(dir, "table.py"),
  `import json, sys\nv = json.load(sys.stdin)["variables"]["n"]\nprint(json.dumps({"table": {"columns": ["n", "square"], "rows": [[v, v * v]]}}))\n`,
);
writeFileSync(
  join(dir, "svg.py"),
  `import json, os, sys\nr = json.load(sys.stdin)\nv = r["variables"]["n"]\nopen(os.path.join(r["out_dir"], "dot.svg"), "w").write(f'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><circle cx="{10 + v * 9}" cy="50" r="8"/></svg>')\nprint(json.dumps({"image": "dot.svg"}))\n`,
);
writeFileSync(
  join(dir, "live.py"),
  `import json, os, sys\nr = json.load(sys.stdin)\nopen(os.path.join(r["out_dir"], "live.html"), "w").write('<body><b id="v">none</b><script>addEventListener("message", e => { if (e.data && e.data.board === "variables") document.getElementById("v").textContent = e.data.values.n })</script></body>')\nprint(json.dumps({"html": "live.html"}))\n`,
);
writeFileSync(
  join(dir, "chart.py"),
  `import json, os, sys\nr = json.load(sys.stdin)\nopen(os.path.join(r["board_dir"], "chart-runs.txt"), "a").write("run\\n")\nxs = list(range(21))\nprint(json.dumps({"chart": {"kind": "line", "x": {"label": "image", "data": xs}, "y": {"label": "energy"}, "series": [{"label": "band", "data": [x * x / 10 for x in xs]}], "lines": [{"x": {"$var": "n"}}]}}))\n`,
);
writeFileSync(join(dir, "long.py"), `import json\nprint(json.dumps({"table": {"columns": ["i", "square"], "rows": [[i, i * i] for i in range(80)]}}))\n`);
writeFileSync(
  join(dir, "drag.py"),
  `import json, os, sys\nr = json.load(sys.stdin)\nopen(os.path.join(r["out_dir"], "drag.html"), "w").write('<body style="margin:0;height:100vh"><b id="moves">0</b><script>let n = 0; addEventListener("pointermove", e => { if (e.buttons) document.getElementById("moves").textContent = ++n })</script></body>')\nprint(json.dumps({"html": "drag.html"}))\n`,
);
writeFileSync(join(dir, "broken.py"), `import sys\nsys.exit("this card is broken on purpose")\n`);

const runStatus = spawnSync(TABULA, ["new", board, "--title", "E2E"], { encoding: "utf8" });
check("tabula new makes a board", runStatus.status === 0, runStatus.stderr);
tabula("serve");
const port = (JSON.parse(readFileSync(join(board, ".tabula", "server.json"), "utf8")) as { port: number; pid: number }).port;
const origin = `http://127.0.0.1:${port}`;
const token = (JSON.parse(readFileSync(join(board, "board.json"), "utf8")) as { token: string }).token;
const base = `${origin}/${token}`;
tabula("page", "add", "main", "--title", "Main");
tabula("var", "add", "n", "--number", "0,20,1", "--value", "0", "--x", "0", "--y", "360", "--w", "600", "--h", "64");
tabula("card", "add", "table", "--script", join(dir, "table.py"), "--x", "0", "--y", "0", "--w", "300", "--h", "140", "--depends", "n");
tabula("card", "add", "dot", "--script", join(dir, "svg.py"), "--x", "340", "--y", "0", "--w", "260", "--h", "160", "--depends", "n");
tabula("card", "add", "live", "--script", join(dir, "live.py"), "--x", "0", "--y", "200", "--w", "300", "--h", "120", "--bind", "n");
tabula("card", "add", "chart", "--title", "Chart", "--script", join(dir, "chart.py"), "--x", "640", "--y", "0", "--w", "420", "--h", "300");
tabula("card", "add", "long", "--title", "Long table", "--script", join(dir, "long.py"), "--x", "1100", "--y", "0", "--w", "300", "--h", "260");
tabula("card", "add", "drag", "--title", "Drag", "--script", join(dir, "drag.py"), "--x", "1100", "--y", "300", "--w", "300", "--h", "200");
tabula("card", "add", "broken", "--script", join(dir, "broken.py"), "--x", "340", "--y", "560", "--w", "260", "--h", "120");

const refused = spawnSync(TABULA, ["var", "set", "n", "99", "--board", board], { encoding: "utf8" });
check("an out-of-range value is refused by name", refused.status === 2 && refused.stderr.includes("runs from 0 to 20"), refused.stderr.trim());

const watcher = spawn(TABULA, ["watch", "--once", "--board", board], { stdio: ["ignore", "pipe", "pipe"] });
let watched = "";
watcher.stdout.on("data", (chunk: Buffer) => (watched += chunk.toString()));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(String(error)));
try {
  await page.goto(`${base}/`);
  await page.locator("[data-card=table] .card-table td").first().waitFor({ timeout: 20_000 });
  check("cards render their outputs", (await page.locator("[data-card=table] .card-table td").first().textContent()) === "0");
  await page.locator(".card-error").waitFor({ timeout: 20_000 });
  check("a failing card shows its error", ((await page.locator(".card-error").textContent()) ?? "").includes("broken on purpose"));

  check("var add puts its control on the canvas as a card", existsSync(join(board, "pages", "main", "cards", "control-n", "card.json")));
  await page.locator(".card-chart svg").first().waitFor({ timeout: 20_000 });
  const lineAt = () => page.evaluate(() => {
    const root = document.querySelector('[class*="ReferenceLine"]');
    const mark = root?.querySelector("line, path");
    return mark ? (mark.getAttribute("x1") ?? mark.getAttribute("d")) : null;
  });
  const lineBefore = await lineAt();
  check("a chart card draws its series in the browser", (await page.locator(".card-chart svg path").count()) > 0 && lineBefore !== null, String(lineBefore));
  const runsBefore = readFileSync(join(board, "chart-runs.txt"), "utf8").split("\n").length;
  const dotBefore = await page.locator(".card-image").getAttribute("src");
  const slider = page.locator("input[type=range]");
  await slider.focus();
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => document.querySelector("[data-card=table] .card-table td")?.textContent === "7", null, { timeout: 20_000 });
  check("a depends card reruns when the slider moves", true);
  await page.waitForFunction((before) => document.querySelector(".card-image")?.getAttribute("src") !== before, dotBefore, { timeout: 20_000 });
  check("an image card shows its new output", true);
  const lineAfter = await lineAt();
  check("the chart's reference line follows the slider", lineAfter !== null && lineAfter !== lineBefore, `${lineBefore} -> ${lineAfter}`);
  const runsAfter = readFileSync(join(board, "chart-runs.txt"), "utf8").split("\n").length;
  check("the chart script did not run again", runsAfter === runsBefore, `${runsBefore - 1} -> ${runsAfter - 1} runs`);
  const live = await page.frameLocator("[data-card=live] iframe").locator("#v").textContent();
  check("a bind card receives the value without a rerun", live === "7", `got ${live}`);

  const title = page.locator("[data-card=table] .card-title");
  const box = (await title.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + box.height / 2 + 60, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(1200);
  const moved = JSON.parse(readFileSync(join(board, "pages", "main", "cards", "table", "card.json"), "utf8")) as { x: number; y: number };
  check("dragging a card writes its position to card.json", moved.x > 20 && moved.y > 20, `x ${moved.x}, y ${moved.y}`);

  const cameraNow = () => page.evaluate(() => (window as unknown as { __TABULA_EDITOR__: { getCamera(): { x: number; y: number; z: number } } }).__TABULA_EDITOR__.getCamera());
  await page.locator("[data-card=long] .card-title").waitFor({ timeout: 20_000 });
  const longBody = (await page.locator("[data-card=long] .card-table").boundingBox())!;
  await page.mouse.move(longBody.x + longBody.width / 2, longBody.y + longBody.height / 2);
  const camBefore = await cameraNow();
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(400);
  const scrolled = await page.locator("[data-card=long] .card-table").evaluate((el) => el.scrollTop);
  const camAfter = await cameraNow();
  check("a two-finger scroll over a long table scrolls the table, not the canvas", scrolled > 0 && camAfter.y === camBefore.y, `scrollTop ${scrolled}, camera y ${camBefore.y} -> ${camAfter.y}`);
  const dragFrame = page.frameLocator("[data-card=drag] iframe");
  await dragFrame.locator("#moves").waitFor({ timeout: 20_000 });
  const dragBox = (await page.locator("[data-card=drag] iframe").boundingBox())!;
  await page.mouse.move(dragBox.x + 60, dragBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(dragBox.x + 160, dragBox.y + 120, { steps: 10 });
  await page.mouse.up();
  const moves = Number(await dragFrame.locator("#moves").textContent());
  check("dragging inside an HTML card reaches the page in it", moves >= 5, `${moves} pointer moves with a button down`);
  const dragTitle = (await page.locator("[data-card=drag] .card-title").boundingBox())!;
  await page.mouse.click(dragTitle.x + 30, dragTitle.y + dragTitle.height / 2);
  await page.mouse.move(dragBox.x + 60, dragBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(dragBox.x + 160, dragBox.y + 120, { steps: 10 });
  await page.mouse.up();
  const selectedMoves = Number(await dragFrame.locator("#moves").textContent()) - moves;
  check("dragging inside a selected HTML card still reaches the page in it", selectedMoves >= 5, `${selectedMoves} pointer moves with a button down`);
  await page.getByRole("button", { name: "Fit all cards" }).click();
  await page.waitForTimeout(400);

  const camera = () => page.evaluate(() => (window as unknown as { __TABULA_EDITOR__: { getCamera(): { x: number; y: number; z: number } } }).__TABULA_EDITOR__.getCamera());
  const zoomBefore = (await camera()).z;
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.waitForTimeout(400);
  check("the zoom-in button zooms", (await camera()).z > zoomBefore, `${zoomBefore} -> ${(await camera()).z}`);
  const imageBox = (await page.locator(".card-image").boundingBox())!;
  await page.mouse.move(imageBox.x + imageBox.width / 2, imageBox.y + imageBox.height / 2);
  const panBefore = await camera();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  const panAfter = await camera();
  check("a two-finger scroll over a card pans the canvas", panAfter.y !== panBefore.y && panAfter.z === panBefore.z, `y ${panBefore.y} -> ${panAfter.y}`);
  const frameBefore = await camera();
  await page.evaluate(() => {
    const frame = document.querySelector("[data-card=drag] iframe")!;
    for (let i = 0; i < 5; i++) frame.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true }));
    for (let i = 0; i < 5; i++) frame.dispatchEvent(new WheelEvent("wheel", { deltaY: -3, ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(300);
  const frameAfter = await camera();
  check("a scroll or pinch a frame passes on does not move the canvas", frameAfter.y === frameBefore.y && frameAfter.z === frameBefore.z, `${JSON.stringify(frameBefore)} -> ${JSON.stringify(frameAfter)}`);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -60);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  check("a pinch (ctrl + wheel) zooms the canvas", (await camera()).z > panAfter.z, `${panAfter.z} -> ${(await camera()).z}`);
  await page.getByRole("button", { name: "Fit all cards" }).click();
  await page.waitForTimeout(400);

  const zoomNow = (await cameraNow()).z;
  const brokenTitle0 = (await page.locator("[data-card=broken] .card-title").boundingBox())!;
  const startX = brokenTitle0.x + 30, startY = brokenTitle0.y + brokenTitle0.height / 2;
  const targetDx = (640 + 3 - 340) * zoomNow;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (let i = 1; i <= 40; i++) {
    await page.mouse.move(startX + (targetDx * i) / 40, startY);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(250);
  await page.mouse.move(startX + targetDx + 0.5, startY);
  await page.waitForTimeout(250);
  await page.mouse.up();
  await page.waitForTimeout(800);
  const snapped = JSON.parse(readFileSync(join(board, "pages", "main", "cards", "broken", "card.json"), "utf8")) as { x: number };
  check("a dragged card snaps its left edge to another card's", snapped.x === 640, `x ${snapped.x} (aimed at 643, the chart's left edge is 640)`);

  await page.keyboard.press("t");
  const free = (await page.locator(".text-capture").boundingBox())!;
  const empty = await page.evaluate(() => (window as unknown as { __TABULA_EDITOR__: { pageToScreen(p: { x: number; y: number }): { x: number; y: number } } }).__TABULA_EDITOR__.pageToScreen({ x: 20, y: 470 }));
  await page.mouse.click(empty.x, empty.y);
  await page.waitForFunction(() => document.activeElement?.classList.contains("text-edit"), null, { timeout: 10_000 });
  await page.keyboard.type("Notes on the band");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);
  const textCard = JSON.parse(readFileSync(join(board, "pages", "main", "cards", "text-1", "card.json"), "utf8")) as { text?: string };
  check("the Text tool places a block and typing saves it", textCard.text === "Notes on the band", JSON.stringify(textCard.text));
  const words = (await page.locator(".text-words", { hasText: "Notes on the band" }).boundingBox())!;
  await page.mouse.dblclick(words.x + 30, words.y + 12);
  await page.waitForFunction(() => document.activeElement?.classList.contains("text-edit"), null, { timeout: 10_000 });
  await page.keyboard.press("End");
  await page.keyboard.type(", image 7");
  await page.mouse.click(free.x + free.width / 2, free.y + 8);
  await page.waitForTimeout(800);
  const edited = JSON.parse(readFileSync(join(board, "pages", "main", "cards", "text-1", "card.json"), "utf8")) as { text?: string };
  check("double-clicking a text block edits it", edited.text === "Notes on the band, image 7", JSON.stringify(edited.text));

  const brokenTitle = (await page.locator("[data-card=broken] .card-title").boundingBox())!;
  await page.mouse.click(brokenTitle.x + 30, brokenTitle.y + brokenTitle.height / 2);
  await page.keyboard.press("Delete");
  await page.waitForFunction(() => ![...document.querySelectorAll(".card-title")].some((t) => t.textContent?.includes("broken")), null, { timeout: 10_000 });
  check("Delete removes the selected card from the board", !existsSync(join(board, "pages", "main", "cards", "broken")));

  await page.getByRole("button", { name: "Hide pages" }).click();
  await page.waitForTimeout(400);
  check("the pages panel collapses", !(await page.locator(".rail").isVisible()));
  await page.getByRole("button", { name: "Show pages" }).click();
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "New page" }).click();
  await page.locator(".rail-input").fill("Second");
  await page.keyboard.press("Enter");
  await page.locator(".rail-row", { hasText: "Second" }).waitFor({ timeout: 10_000 });
  check("a page added in the panel is on the board", JSON.parse(readFileSync(join(board, "board.json"), "utf8")).pages.includes("second"));
  await page.locator(".rail-row", { hasText: "Main" }).click();
  await page.waitForTimeout(300);

  await page.getByRole("button", { name: "Show comments" }).click();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const tableTitle = (await page.locator("[data-card=table] .card-title").boundingBox())!;
  await page.mouse.click(tableTitle.x + 60, tableTitle.y + 60);
  await page.locator(".composer textarea").fill("is this right?");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector(".composer"), null, { timeout: 30_000 });
  await page.waitForTimeout(800);
  const listed = (await (await fetch(`${base}/api/comments`)).json()) as { id: string; cards: string[]; region: number[]; thread: { shot?: string }[] }[];
  const tableCard = JSON.parse(readFileSync(join(board, "pages", "main", "cards", "table", "card.json"), "utf8")) as { x: number; y: number; w: number; h: number };
  check("Enter pressed twice sends the comment once", listed.length === 1, `${listed.length} comments`);
  check("a single click with the comment tool takes the whole card", JSON.stringify(listed[0]?.region) === JSON.stringify([tableCard.x, tableCard.y, tableCard.w, tableCard.h]) && listed[0]?.cards.join() === "table", `${JSON.stringify(listed[0]?.region)} ${listed[0]?.cards}`);
  check("the comment has a screenshot", !!listed[0]?.thread[0]?.shot);
  check("a sent comment draws no box until it is opened", (await page.locator(".comment-box").count()) === 0);
  await page.locator(".thread-press").first().click();
  await page.waitForTimeout(300);
  check("opening the comment in the panel draws its box", (await page.locator(".comment-box").count()) === 1);
  for (let i = 0; i < 50 && !watched; i++) await new Promise((r) => setTimeout(r, 100));
  check("tabula watch prints the user's comment", watched.includes("is this right?"));

  await page.getByRole("tab", { name: "Board" }).click();
  const task = (await page.locator(".task").first().boundingBox())!;
  const held = (await page.locator("section.column[aria-label='Held']").boundingBox())!;
  await page.mouse.move(task.x + 30, task.y + 15);
  await page.mouse.down();
  await page.mouse.move(task.x + 40, task.y + 30, { steps: 4 });
  await page.mouse.move(held.x + 40, held.y + 20, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const afterDrag = (await (await fetch(`${base}/api/comments`)).json()) as { status: string }[];
  check("dragging a task to Held parks it", afterDrag[0]?.status === "held", afterDrag[0]?.status);
  const queue = (await (await fetch(`${base}/api/queue`)).json()) as unknown[];
  check("a held comment leaves the agents' queue", queue.length === 0, `${queue.length} in queue`);

  await page.locator("section.column[aria-label='Done'] .column-head").click();
  await page.waitForTimeout(200);
  check("a board column collapses from its header", (await page.locator("section.column[aria-label='Done'] .column-head").getAttribute("aria-expanded")) === "false");
  await page.getByRole("tab", { name: "Comments" }).click();
  await page.getByLabel("Comment on this page").fill("the whole page looks off");
  await page.locator(".thread-list > .comment-input .comment-send").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".thread")].some((t) => t.textContent?.includes("the whole page looks off")), null, { timeout: 30_000 });
  const pageWide = ((await (await fetch(`${base}/api/comments`)).json()) as { region: unknown; thread: { text: string; shot?: string }[] }[]).find((c) => c.thread[0]?.text === "the whole page looks off");
  check("the send button sends a comment on the whole page", !!pageWide && pageWide.region === null, JSON.stringify(pageWide?.region));
  check("a whole-page comment has a screenshot of the page", !!pageWide?.thread[0]?.shot);
  await page.locator(".thread-press", { hasText: "the whole page looks off" }).click();
  await page.getByLabel("Reply").fill("and the chart axis");
  await page.getByLabel("Reply").press("Enter");
  await page.waitForFunction(() => [...document.querySelectorAll(".message")].some((m) => m.textContent?.includes("and the chart axis")), null, { timeout: 30_000 });
  check("the shared input sends a reply", true);

  await page.reload();
  await page.locator("[data-card=table] .card-table td").first().waitFor({ timeout: 20_000 });
  check("after a reload the value and outputs are the server's", (await page.locator("[data-card=table] .card-table td").first().textContent()) === "7");

  const { secret } = (await (await fetch(`${origin}/api/read-only`)).json()) as { secret: string };
  const viewer = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  viewer.on("pageerror", (error) => errors.push(String(error)));
  await viewer.goto(`${origin}/${secret}/${token}/`);
  await viewer.locator("[data-card=table] .card-table td").first().waitFor({ timeout: 20_000 });
  check("the read-only address shows the board", (await viewer.locator("[data-card=table] .card-table td").first().textContent()) === "7");
  check("the read-only page offers only Select and Hand", (await viewer.locator(".toolbar .icon-button[aria-pressed]").count()) === 2 && (await viewer.locator(".read-only-mark").count()) === 1);
  check("its slider is disabled", await viewer.locator(".control-card input[type=range]").first().isDisabled());
  check("it has no comment input", (await viewer.getByLabel("Comment on this page").count()) === 0);
  const before = ((await (await fetch(`${base}/api/board`)).json()) as { pages: { cards: { id: string; x: number }[] }[] }).pages[0]!.cards.find((c) => c.id === "dot")!.x;
  const dot = (await viewer.locator("[data-card=dot] .card-title").boundingBox())!;
  await viewer.mouse.move(dot.x + 40, dot.y + 10);
  await viewer.mouse.down();
  await viewer.mouse.move(dot.x + 240, dot.y + 110, { steps: 8 });
  await viewer.mouse.up();
  await viewer.waitForTimeout(600);
  const after = ((await (await fetch(`${base}/api/board`)).json()) as { pages: { cards: { id: string; x: number }[] }[] }).pages[0]!.cards.find((c) => c.id === "dot")!.x;
  check("dragging a card on the read-only page moves nothing", before === after, `${before} -> ${after}`);
  const write = await fetch(`${origin}/${secret}/${token}/api/pages/main/variables/n`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: 3 }) });
  check("a write through the read-only address is refused", write.status === 403);
  const direct = (await (await fetch(`${origin}/api/read-only/direct`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ host: "127.0.0.2" }) })).json()) as { host: string; port: number };
  const at = `http://127.0.0.2:${direct.port}`;
  const statusOf = (url: string) => new Promise<number>((done, fail) => get(url, (res) => (res.resume(), done(res.statusCode ?? 0))).on("error", fail));
  const [home, open, hidden] = await Promise.all([statusOf(`${at}/`), statusOf(`${at}/${token}/api/board`), statusOf(`${at}/${secret}/${token}/api/board`)]);
  check("the direct listener answers only the secret address", home === 404 && open === 404 && hidden === 200, `${home} ${open} ${hidden}`);
  const linked = spawnSync(TABULA, ["link", "--board", board], { encoding: "utf8", env: { ...process.env, SSH_CONNECTION: "10.0.0.9 5000 127.0.0.2 22" } });
  check("tabula link prints the read-only address on the ssh address", linked.stdout.includes(`http://127.0.0.2:${direct.port}/${secret}/${token}/`), linked.stdout.trim() || linked.stderr.trim());
  await viewer.close();
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  check("the browser run finished", false, (error as Error).message.split("\n")[0]);
} finally {
  await browser.close();
  watcher.kill();
  const stopped = spawnSync(TABULA, ["stop", "--board", board], { encoding: "utf8" });
  check("tabula stop stops the server", stopped.status === 0 && stopped.stdout.includes("stopped"), stopped.stdout.trim());
  if (!failures) rmSync(dir, { recursive: true, force: true });
  else process.stdout.write(`board kept for a look: ${board}\n`);
}
process.exit(failures ? 1 : 0);
