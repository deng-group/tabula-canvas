/**
 * The end-to-end check: a fresh board in a temporary folder, built only through the CLI, then driven in headless
 * Chromium. Run with `bun test/e2e.ts`; it prints one line per check and exits 1 on any failure.
 */
import { spawn, spawnSync } from "node:child_process";
import { get } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

async function until(test: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return test();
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
writeFileSync(join(dir, "tall.py"), `import json, os, sys\nr = json.load(sys.stdin)\nopen(os.path.join(r["out_dir"], "t.html"), "w").write('<body style="margin:8px">' + "".join(f"<p>line {i}</p>" for i in range(20)) + '</body>')\nprint(json.dumps({"html": "t.html"}))\n`);
writeFileSync(join(dir, "broken.py"), `import sys\nsys.exit("this card is broken on purpose")\n`);

const runStatus = spawnSync(TABULA, ["new", board, "--title", "E2E"], { encoding: "utf8" });
check("tabula new makes a board", runStatus.status === 0, runStatus.stderr);
const madeBoard = JSON.parse(readFileSync(join(board, "board.json"), "utf8")) as { grid?: { columns: number } };
check("a new board is on the page grid", madeBoard.grid?.columns === 12, JSON.stringify(madeBoard.grid));
// The checks below were written for free placement; this board drops its grid to keep them, and the grid has its own board further down.
delete madeBoard.grid;
writeFileSync(join(board, "board.json"), JSON.stringify(madeBoard, null, 2));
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
tabula("card", "add", "long", "--title", "Long table", "--script", join(dir, "long.py"), "--x", "1100", "--y", "0", "--w", "300", "--h", "260", "--fixed");
tabula("card", "add", "drag", "--title", "Drag", "--script", join(dir, "drag.py"), "--x", "1100", "--y", "300", "--w", "300", "--h", "200");
tabula("card", "add", "broken", "--script", join(dir, "broken.py"), "--x", "340", "--y", "560", "--w", "260", "--h", "120");
writeFileSync(
  join(dir, "viewer.py"),
  `import json, os, sys\nr = json.load(sys.stdin)\nopen(os.path.join(r["out_dir"], "viewer.html"), "w").write('<body style="margin:0;height:100vh"><div id="host" style="width:100%;height:100%"></div><b id="wheel">0</b> <b id="right">0</b><script>let w = 0, r = 0; const c = document.createElement("canvas"); c.width = 300; c.height = 170; c.style.cssText = "width:100%;height:100%;display:block"; document.getElementById("host").attachShadow({ mode: "open" }).append(c); c.addEventListener("wheel", e => { e.preventDefault(); document.getElementById("wheel").textContent = ++w }, { passive: false }); c.addEventListener("pointermove", e => { if (e.buttons === 2) document.getElementById("right").textContent = ++r }); c.addEventListener("contextmenu", e => e.preventDefault())</script></body>')\nprint(json.dumps({"html": "viewer.html"}))\n`,
);


const refused = spawnSync(TABULA, ["var", "set", "n", "99", "--board", board], { encoding: "utf8" });
check("an out-of-range value is refused by name", refused.status === 2 && refused.stderr.includes("runs from 0 to 20"), refused.stderr.trim());

const watcher = spawn(TABULA, ["watch", "--once", "--board", board], { stdio: ["ignore", "pipe", "pipe"] });
let watched = "";
watcher.stdout.on("data", (chunk: Buffer) => (watched += chunk.toString()));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
// No page warms all its cards by default; the checks below of posters, sleep and measuring also say so explicitly for their pages.
const coolPages = (token: string, pages: string[]) => {
  const off: Record<string, boolean> = {};
  for (const id of pages) off[id] = false;
  return `localStorage.setItem("tabula.warm.${token}", ${JSON.stringify(JSON.stringify(off))})`;
};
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
    const root = document.querySelector('.chart-reference');
    const mark = root?.querySelector("line, path, polyline");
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
  check("every HTML card of a page is live by default", (await page.locator("[data-card=live] iframe").count()) === 1 && (await page.locator("[data-card=drag] iframe").count()) === 1);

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
  const longBody = (await page.locator("[data-card=long] .card-table-wrap").boundingBox())!;
  await page.mouse.move(longBody.x + longBody.width / 2, longBody.y + longBody.height / 2);
  const camBefore = await cameraNow();
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(400);
  const camAfter = await cameraNow();
  const scrolledBefore = await page.locator("[data-card=long] .card-table-wrap").evaluate((el) => el.scrollTop);
  check("a two-finger scroll over a card moves the canvas, not the card", camAfter.y !== camBefore.y && scrolledBefore === 0, `camera y ${camBefore.y} -> ${camAfter.y}, scrollTop ${scrolledBefore}`);
  const longNow = (await page.locator("[data-card=long] .card-table-wrap").boundingBox())!;
  await page.mouse.click(longNow.x + longNow.width / 2, longNow.y + 40);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(400);
  const scrolled = await page.locator("[data-card=long] .card-table-wrap").evaluate((el) => el.scrollTop);
  check("after a click into the card, the scroll is the card's", scrolled > 0 && (await page.locator("[data-card=long].active").count()) === 1, `scrollTop ${scrolled}`);
  await page.keyboard.press("Escape");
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
  await page.getByRole("button", { name: "Fit all cards" }).click();
  await page.waitForTimeout(400);
  const frameBefore = await camera();
  const dragNow = (await page.locator("[data-card=drag] iframe").boundingBox())!;
  await page.mouse.move(dragNow.x + dragNow.width / 2, dragNow.y + dragNow.height / 2);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  const frameAfter = await camera();
  check("a scroll over an HTML card's frame moves the canvas", frameAfter.y !== frameBefore.y, `${JSON.stringify(frameBefore)} -> ${JSON.stringify(frameAfter)}`);
  check("the browser page never scrolls", (await page.evaluate(() => scrollY + scrollX)) === 0);
  const pinchFrom = (await camera()).z;
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -60);
  await page.keyboard.up("Control");
  await page.waitForTimeout(300);
  check("a pinch (ctrl + wheel) zooms the canvas", (await camera()).z > pinchFrom, `${pinchFrom} -> ${(await camera()).z}`);
  const cameraBeforeViewer = await camera();
  tabula("card", "add", "viewer", "--title", "Viewer", "--script", join(dir, "viewer.py"), "--x", "1100", "--y", "760", "--w", "300", "--h", "200", "--fixed");
  await page.locator("[data-card=viewer]").waitFor({ timeout: 20_000 });
  await page.evaluate(() => void (window as unknown as { __TABULA_EDITOR__: { centerOnPoint(p: { x: number; y: number }, o: object): void } }).__TABULA_EDITOR__.centerOnPoint({ x: 1250, y: 860 }, { immediate: true }));
  await page.waitForTimeout(400);
  const viewerFrame = page.frameLocator("[data-card=viewer] iframe");
  const viewerBox = (await page.locator("[data-card=viewer] .card-body").boundingBox())!;
  await page.mouse.move(viewerBox.x + viewerBox.width / 2, viewerBox.y + viewerBox.height / 2);
  await viewerFrame.locator("#wheel").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(400);
  const viewerCamera = await camera();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  check("a scroll over a smart card's drawing is the card's, and the board stays", (await camera()).y === viewerCamera.y && Number(await viewerFrame.locator("#wheel").textContent()) >= 2, `camera y ${viewerCamera.y} -> ${(await camera()).y}, card wheels ${await viewerFrame.locator("#wheel").textContent()}`);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(viewerBox.x + viewerBox.width / 2 + 60, viewerBox.y + viewerBox.height / 2 + 30, { steps: 8 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(300);
  check("a right-button drag over a smart card's drawing (a canvas in a shadow root, as cavitas draws) is the card's, and the board stays", (await camera()).x === viewerCamera.x && Number(await viewerFrame.locator("#right").textContent()) >= 4, `camera x ${viewerCamera.x} -> ${(await camera()).x}, card moves ${await viewerFrame.locator("#right").textContent()}`);
  const panelWasOpen = (await page.locator(".panel-toggle[aria-expanded=true]").count()) === 1;
  if (!panelWasOpen) await page.locator(".panel-toggle").click();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Smart cards keep the right-button drag" }).uncheck();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const releasedFrom = await camera();
  await page.mouse.move(viewerBox.x + viewerBox.width / 2, viewerBox.y + viewerBox.height / 2);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(viewerBox.x + viewerBox.width / 2 + 60, viewerBox.y + viewerBox.height / 2 + 30, { steps: 8 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(300);
  check("with the right-button drag released in the settings, it pans the board over a smart card", (await camera()).x !== releasedFrom.x, `camera x ${releasedFrom.x} -> ${(await camera()).x}`);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Smart cards keep the right-button drag" }).check();
  await page.keyboard.press("Escape");
  if (!panelWasOpen) await page.locator(".panel-toggle").click();
  tabula("card", "rm", "viewer");
  await page.evaluate((c) => void (window as unknown as { __TABULA_EDITOR__: { setCamera(c: object, o: object): void } }).__TABULA_EDITOR__.setCamera(c, { immediate: true }), { x: cameraBeforeViewer.x, y: cameraBeforeViewer.y, z: cameraBeforeViewer.z });
  await page.waitForTimeout(400);
  const pageZoomHeld = (selector: string) =>
    page.evaluate((s) => {
      const target = document.querySelector(s);
      if (!target) return `no ${s}`;
      return target.dispatchEvent(new WheelEvent("wheel", { deltaY: -60, ctrlKey: true, bubbles: true, cancelable: true })) ? "reached the browser" : "held";
    }, selector);
  const frameZoomHeld = () =>
    page.frameLocator("[data-card=drag] iframe").locator("body").evaluate((body) => (body.dispatchEvent(new WheelEvent("wheel", { deltaY: -60, ctrlKey: true, bubbles: true, cancelable: true })) ? "reached the browser" : "held"));
  const heldBefore = [await pageZoomHeld(".tl-canvas"), await pageZoomHeld(".rail"), await pageZoomHeld(".side-panel"), await frameZoomHeld()];
  const longCard = (await page.locator("[data-card=long] .card-body").boundingBox())!;
  await page.mouse.click(longCard.x + 20, longCard.y + 20);
  const heldActiveBody = await pageZoomHeld("[data-card=long] .card-body td");
  await page.keyboard.press("Escape");
  const dragAgain = (await page.locator("[data-card=drag] iframe").boundingBox())!;
  await page.mouse.click(dragAgain.x + 20, dragAgain.y + 20);
  const heldActiveFrame = await frameZoomHeld();
  await page.keyboard.press("Escape");
  const zoomHeld = [...heldBefore, heldActiveBody, heldActiveFrame];
  check("ctrl + wheel never zooms the browser page: canvas, rail, panel, a frame, an active card, an active frame", zoomHeld.every((h) => h === "held"), zoomHeld.join(", "));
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

  // Cavitas's pane opens in one frame — its own filmstrip (cavitas-open-2..4.png) shows frames 2–4 identical, and
  // Panel.tsx says "nothing here is transitioned". The pane floats over the full-bleed canvas, so an instant flip
  // cannot move the camera; the transition-duration is read off the stylesheet, not guessed.
  const panelMotion = await page.evaluate(() => {
    const read = (sel: string) => {
      const el = document.querySelector(sel);
      const style = el ? getComputedStyle(el) : null;
      return style ? { duration: style.transitionDuration } : null;
    };
    return { rail: read(".rail"), panel: read(".side-panel") };
  });
  check("the pages panel opens instantly, as cavitas's does", (panelMotion.rail?.duration ?? "").trim() === "0s", JSON.stringify(panelMotion.rail));
  check("the comments panel opens instantly, as cavitas's does", (panelMotion.panel?.duration ?? "").trim() === "0s", JSON.stringify(panelMotion.panel));

  // No native grey tooltips anywhere: nothing carries a DOM title attribute.
  const titled = await page.evaluate(() => [...document.querySelectorAll("[title]")].map((el) => el.outerHTML.slice(0, 160)));
  check("no element has a title attribute", titled.length === 0, titled.join(" | "));

  // Copy page reference puts a sentence naming the tabula board and page, with its <token>/<page> link, on the clipboard.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const mainRow = page.locator(".rail-row-wrap", { hasText: "Main" });
  await mainRow.hover();
  await mainRow.getByRole("button", { name: "Copy page reference" }).click();
  const clipped = await page.evaluate(() => navigator.clipboard.readText());
  check("Copy page reference puts a short line with the board id and page id on the clipboard", clipped.startsWith(`tabula page ${token}/main: "Main"`) && clipped.includes(`board id ${token}, page id main`) && clipped.includes("tabula outline --page main") && clipped.length < 160, clipped);

  // The home button goes to the workspace home, and the board is reached again after.
  await page.getByRole("button", { name: "Back to the workspace home" }).click();
  await page.locator(".home").waitFor({ timeout: 10_000 });
  check("the home button goes to the workspace home", new URL(page.url()).pathname === "/", page.url());
  await page.goto(`${base}/`);
  await page.locator("[data-card=table] .card-table td").first().waitFor({ timeout: 20_000 });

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
  await page.mouse.click(tableTitle.x + 60, tableTitle.y + 40);
  await page.locator(".composer textarea").fill("is this right?");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const sentAt = Date.now();
  await page.waitForFunction(() => !document.querySelector(".composer"), null, { timeout: 30_000 });
  const shownAfter = await page.waitForFunction(() => [...document.querySelectorAll(".thread")].some((t) => t.textContent?.includes("is this right?")), null, { timeout: 30_000 }).then(() => Date.now() - sentAt);
  check("a sent comment shows in the panel at once, before its screenshot", shownAfter < 500, `${shownAfter} ms`);
  await page.waitForTimeout(800);
  const listed = (await (await fetch(`${base}/api/comments`)).json()) as { id: string; cards: string[]; region: number[]; thread: { shot?: string }[] }[];
  const tableCard = JSON.parse(readFileSync(join(board, "pages", "main", "cards", "table", "card.json"), "utf8")) as { x: number; y: number; w: number; h: number };
  check("Enter pressed twice sends the comment once", listed.length === 1, `${listed.length} comments`);
  check("a single click with the comment tool takes the whole card", JSON.stringify(listed[0]?.region) === JSON.stringify([tableCard.x, tableCard.y, tableCard.w, tableCard.h]) && listed[0]?.cards.join() === "table", `${JSON.stringify(listed[0]?.region)} ${listed[0]?.cards}`);
  let shotLanded = !!listed[0]?.thread[0]?.shot;
  for (let i = 0; i < 60 && !shotLanded; i++) {
    await page.waitForTimeout(500);
    const again = (await (await fetch(`${base}/api/comments`)).json()) as { thread: { shot?: string }[] }[];
    shotLanded = !!again[0]?.thread[0]?.shot;
  }
  check("the comment has a screenshot, taken after the send was answered", shotLanded);
  check("a sent comment draws no box until it is opened", (await page.locator(".comment-box").count()) === 0);
  await page.locator(".thread-press").first().click();
  await page.waitForTimeout(300);
  check("opening the comment in the panel draws its box", (await page.locator(".comment-box").count()) === 1);
  for (let i = 0; i < 50 && !watched; i++) await new Promise((r) => setTimeout(r, 100));
  check("tabula watch prints the user's comment", watched.includes("is this right?"));

  await page.getByRole("tab", { name: "Board" }).click();
  await page.waitForTimeout(400);
  // No subtitles and no count indicators in the panels: no count badge on a tab or queue, no "N replies", and no
  // section header or tab whose text carries a number.
  const counts = await page.evaluate(() => {
    const badges = document.querySelectorAll(".count, .column-count, .thread-more").length;
    const heads = [...document.querySelectorAll(".column-head, .panel-tabs .pill, .rail-label")].map((el) => el.textContent ?? "").filter((t) => /\d/.test(t));
    return { badges, heads };
  });
  check("no section header or tab carries a count", counts.badges === 0 && counts.heads.length === 0, JSON.stringify(counts));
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
  await page.locator(".comments-foot .comment-send").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".thread")].some((t) => t.textContent?.includes("the whole page looks off")), null, { timeout: 30_000 });
  let pageWide: { region: unknown; thread: { text: string; shot?: string }[] } | undefined;
  for (let i = 0; i < 60 && !pageWide?.thread[0]?.shot; i++) {
    if (i) await page.waitForTimeout(500);
    pageWide = ((await (await fetch(`${base}/api/comments`)).json()) as { region: unknown; thread: { text: string; shot?: string }[] }[]).find((c) => c.thread[0]?.text === "the whole page looks off");
  }
  check("the send button sends a comment on the whole page", !!pageWide && pageWide.region === null, JSON.stringify(pageWide?.region));
  check("a whole-page comment has a screenshot of the page", !!pageWide?.thread[0]?.shot);
  await page.locator(".thread-press", { hasText: "the whole page looks off" }).click();
  await page.getByLabel("Reply").fill("and the chart axis");
  await page.getByLabel("Reply").press("Enter");
  await page.waitForFunction(() => [...document.querySelectorAll(".message")].some((m) => m.textContent?.includes("and the chart axis")), null, { timeout: 30_000 });
  check("the shared input sends a reply", true);

  writeFileSync(join(board, "references.bib"), "@article{smith2020, title={A band}, author={Smith, Jane}, year={2020}, journal={J. Tests}}\n");
  tabula("text", "add", "notes", "--page", "main", "--text", "# Notes\n- one [@smith2020, p. 2]\n  - nested $E_\\mathrm{a}$\n\nSee [the table](main/table).", "--x", "0", "--y", "900", "--w", "400");
  tabula("card", "add", "tall", "--page", "main", "--script", join(dir, "tall.py"), "--x", "1500", "--y", "0", "--w", "300", "--h", "100");
  tabula("text", "add", "under", "--page", "main", "--text", "under the tall card", "--below", "tall");
  tabula("card", "add", "pop", "--page", "main", "--title", "Popout", "--script", join(dir, "tall.py"), "--collapsed", "--x", "1500", "--y", "-200", "--w", "300");
  tabula("button", "add", "go", "--page", "main", "--label", "Go to the table", "--link", "main/table", "--x", "1850", "--y", "0");
  await page.waitForFunction(() => document.querySelector(".cite")?.textContent === "(Smith, 2020, p. 2)", null, { timeout: 20_000 }).catch(() => undefined);
  check("a citation shows its author and year, the page and its reference", (await page.locator(".cite").first().textContent()) === "(Smith, 2020, p. 2)" && ((await page.locator("ol.references").first().textContent()) ?? "").includes("A band"), (await page.locator(".cite").first().textContent()) ?? "");
  check("Markdown renders nested lists and math", (await page.locator(".markdown li li").count()) === 1 && (await page.locator(".markdown .katex").count()) >= 1);
  const tallCard = () => JSON.parse(readFileSync(join(board, "pages", "main", "cards", "tall", "card.json"), "utf8")) as { h: number; y: number };
  const underCard = () => JSON.parse(readFileSync(join(board, "pages", "main", "cards", "under", "card.json"), "utf8")) as { y: number };
  await page.getByRole("button", { name: "Fit all cards" }).click();
  for (let i = 0; i < 80 && tallCard().h < 300; i++) await page.waitForTimeout(250);
  check("a card takes the height of its content", tallCard().h > 300, `h ${tallCard().h}`);
  check("the card below it moves down to keep its gap", underCard().y === tallCard().y + tallCard().h + 24, `under y ${underCard().y}, tall bottom ${tallCard().y + tallCard().h}`);
  writeFileSync(join(dir, "shown.py"), "def square(n):\n    return n * n\n");
  tabula("code", "add", "listing", "--page", "main", "--file", join(dir, "shown.py"), "--x", "2700", "--y", "0", "--w", "420");
  const cameraBeforeCode = await page.evaluate(() => (window as unknown as { __TABULA_EDITOR__: { getCamera(): { x: number; y: number; z: number } } }).__TABULA_EDITOR__.getCamera());
  await page.evaluate(() => void (window as unknown as { __TABULA_EDITOR__: { centerOnPoint(p: { x: number; y: number }, o: object): void } }).__TABULA_EDITOR__.centerOnPoint({ x: 2900, y: 60 }, { immediate: true }));
  const codeShown = await page.locator(".code-card .hljs-keyword").first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
  check("a code card shows its file highlighted, under the file's name", codeShown && (await page.locator(".code-card .code-caption").first().textContent()) === "shown.py" && ((await page.locator(".code-card code").first().textContent()) ?? "").includes("def square"), (await page.locator(".code-card").first().textContent().catch(() => "none")) ?? "");
  const codeGrew = await until(() => (JSON.parse(readFileSync(join(board, "pages", "main", "cards", "listing", "card.json"), "utf8")) as { h: number }).h > 60, 8000);
  check("a code card takes the height of its code", codeGrew, String((JSON.parse(readFileSync(join(board, "pages", "main", "cards", "listing", "card.json"), "utf8")) as { h: number }).h));
  await page.waitForTimeout(400);
  const codeBox = (await page.locator(".code-card pre").first().boundingBox())!;
  const firstWord = (await page.locator(".code-card .hljs-keyword").first().boundingBox())!;
  await page.mouse.click(codeBox.x + codeBox.width - 10, firstWord.y + firstWord.height / 2);
  const pickedByMargin = await page.evaluate(() => (window as unknown as { __TABULA_EDITOR__: { getSelectedShapeIds(): string[] } }).__TABULA_EDITOR__.getSelectedShapeIds());
  check("a click on a code card beside its text selects the card", pickedByMargin.length === 1 && pickedByMargin[0]!.endsWith("listing"), JSON.stringify(pickedByMargin));
  await page.mouse.move(firstWord.x + 1, firstWord.y + firstWord.height / 2);
  await page.mouse.down();
  await page.mouse.move(codeBox.x + codeBox.width - 10, codeBox.y + codeBox.height - 8, { steps: 8 });
  await page.mouse.up();
  const selectedCode = await page.evaluate(() => getSelection()?.toString() ?? "");
  check("a drag over a code card selects its text, and the card stays put", selectedCode.includes("square") && /"x": 2700/.test(readFileSync(join(board, "pages", "main", "cards", "listing", "card.json"), "utf8")), JSON.stringify(selectedCode));
  writeFileSync(join(dir, "shown.py"), "def cube(n):\n    return n * n * n\n");
  check("a code card follows its file", await page.waitForFunction(() => document.querySelector(".code-card code")?.textContent?.includes("def cube"), null, { timeout: 10_000 }).then(() => true, () => false));
  check("outline names a code card", /listing\s+code/.test(tabula("outline")));
  tabula("card", "rm", "listing", "--page", "main");
  await page.evaluate((c) => void (window as unknown as { __TABULA_EDITOR__: { setCamera(c: object, o: object): void } }).__TABULA_EDITOR__.setCamera(c, { immediate: true }), { x: cameraBeforeCode.x, y: cameraBeforeCode.y, z: cameraBeforeCode.z });
  await page.waitForTimeout(300);
  const popTitle = (await page.locator("[data-card=pop] .card-title").boundingBox())!;
  await page.mouse.click(popTitle.x + 30, popTitle.y + popTitle.height / 2);
  await page.locator("[data-card=pop] .popout iframe").waitFor({ timeout: 10_000 });
  check("a collapsed card opens its output over the board on a click", true);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check("Escape closes it", (await page.locator("[data-card=pop] .popout").count()) === 0);
  const go = (await page.locator(".button-face").boundingBox())!;
  await page.mouse.click(go.x + 20, go.y + go.height / 2);
  await page.waitForTimeout(600);
  check("a button goes to its link and the address names the card", page.url().includes("card=table"), page.url());
  await page.goBack();
  await page.waitForTimeout(400);
  check("Back returns from the jump", !page.url().includes("card=table"), page.url());
  await page.keyboard.press("Control+k");
  await page.locator(".search-field").fill("Notes");
  await page.locator(".search-hit").first().waitFor({ timeout: 10_000 });
  check("search finds a card by its words", ((await page.locator(".search-hit-title").first().textContent()) ?? "").length > 0);
  await page.keyboard.press("Escape");
  const under = JSON.parse(readFileSync(join(board, "pages", "main", "cards", "under", "card.json"), "utf8")) as { x: number; y: number; w: number; h: number };
  await page.evaluate((p) => void (window as unknown as { __TABULA_EDITOR__: { centerOnPoint(p: { x: number; y: number }, o: object): void } }).__TABULA_EDITOR__.centerOnPoint(p, { immediate: true }), { x: under.x + under.w / 2, y: under.y + under.h / 2 });
  await page.waitForTimeout(300);
  const underBox = (await page.locator(".text-words", { hasText: "under the tall card" }).boundingBox())!;
  await page.mouse.click(underBox.x + 20, underBox.y + 8);
  await page.keyboard.press("Delete");
  await page.waitForFunction(() => ![...document.querySelectorAll(".text-words")].some((t) => t.textContent?.includes("under the tall card")), null, { timeout: 10_000 });
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => [...document.querySelectorAll(".text-words")].some((t) => t.textContent?.includes("under the tall card")), null, { timeout: 10_000 }).catch(() => undefined);
  check("Ctrl+Z brings a deleted card back from the trash", existsSync(join(board, "pages", "main", "cards", "under", "card.json")));
  tabula("card", "add", "broken2", "--page", "main", "--script", join(dir, "broken.py"), "--x", "2200", "--y", "0", "--w", "200");
  await page.waitForTimeout(1500);
  const outline = tabula("outline");
  check("tabula outline lists every card in one line", outline.includes("tall") && outline.includes("button") && outline.includes("collapsed"), outline.split("\n").length + " lines");
  const checked = spawnSync(TABULA, ["check", "--board", board], { encoding: "utf8" });
  check("tabula check names each problem with its fix", checked.stdout.includes("failed") && checked.stdout.includes("fix:"), checked.stdout.split("\n")[0]);
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ pages: [{ id: "plan", title: "Plan", cards: [{ id: "a", text: "first" }, { id: "b", text: "second", below: "a" }], arrows: [{ from: "a", to: "b" }] }] }));
  const applied = JSON.parse(tabula("apply", join(dir, "plan.json"))) as { made: string[] };
  check("tabula apply builds a page in one call", applied.made.length === 2 && tabula("outline").includes("arrow a-to-b"), JSON.stringify(applied));


  tabula("page", "add", "grp", "--title", "Grouping");
  tabula("text", "add", "ga", "--page", "grp", "--text", "alpha", "--x", "0", "--y", "0", "--w", "300");
  tabula("text", "add", "gb", "--page", "grp", "--text", "beta", "--x", "400", "--y", "0", "--w", "300");
  tabula("text", "add", "gc", "--page", "grp", "--text", "gamma", "--x", "0", "--y", "200", "--w", "300");
  tabula("text", "add", "gd", "--page", "grp", "--text", "delta", "--x", "400", "--y", "200", "--w", "300");
  const groupsOf = (pageId: string) => (JSON.parse(readFileSync(join(board, "pages", pageId, "page.json"), "utf8")) as { groups?: Record<string, { cards: string[]; title?: string }> }).groups ?? {};
  const cardAt = (pageId: string, id: string) => JSON.parse(readFileSync(join(board, "pages", pageId, "cards", id, "card.json"), "utf8")) as { x: number; y: number };

  const added = JSON.parse(tabula("group", "add", "pair", "ga,gb", "--page", "grp", "--title", "Pair")) as { id: string };
  check("tabula group add writes the group into the page file", added.id === "pair" && groupsOf("grp").pair?.cards.join() === "ga,gb" && groupsOf("grp").pair?.title === "Pair", JSON.stringify(groupsOf("grp")));
  const grouped = tabula("outline", "--page", "grp");
  check("tabula outline shows each card's group and the group", grouped.includes("group pair") && grouped.includes("group pair: ga, gb"), grouped.split("\n").filter((l) => l.includes("group")).join(" | "));
  check("tabula show includes the groups", (JSON.parse(tabula("show")) as { pages: { id: string; groups?: object }[] }).pages.find((p) => p.id === "grp")?.groups !== undefined);
  tabula("group", "move", "pair", "--x", "100", "--y", "50", "--page", "grp");
  check("tabula group move shifts every member by the same offset", cardAt("grp", "ga").x === 100 && cardAt("grp", "ga").y === 50 && cardAt("grp", "gb").x === 500 && cardAt("grp", "gb").y === 50, JSON.stringify([cardAt("grp", "ga"), cardAt("grp", "gb")]));
  tabula("group", "move", "pair", "--x", "0", "--y", "0", "--page", "grp");
  tabula("group", "add", "other", "gb,gc", "--page", "grp");
  check("a card put in a new group leaves its old one, which dissolves below two cards", Object.keys(groupsOf("grp")).join() === "other", JSON.stringify(groupsOf("grp")));
  tabula("group", "rm", "other", "--page", "grp");
  check("tabula group rm ungroups and leaves the cards", Object.keys(groupsOf("grp")).length === 0 && existsSync(join(board, "pages", "grp", "cards", "gb", "card.json")));
  tabula("group", "add", "trio", "ga,gb,gc", "--page", "grp");
  tabula("card", "rm", "gc", "--page", "grp");
  check("removing a card takes it out of its group", groupsOf("grp").trio?.cards.join() === "ga,gb", JSON.stringify(groupsOf("grp")));
  tabula("card", "rm", "gb", "--page", "grp");
  check("a group left with one card dissolves", Object.keys(groupsOf("grp")).length === 0);
  tabula("text", "add", "gb", "--page", "grp", "--text", "beta", "--x", "400", "--y", "0", "--w", "300");
  tabula("text", "add", "gc", "--page", "grp", "--text", "gamma", "--x", "0", "--y", "200", "--w", "300");

  const planCards = [{ id: "a", text: "one" }, { id: "b", text: "two", below: "a" }, { id: "c", text: "three", below: "b" }, { id: "d", text: "four", below: "c" }];
  writeFileSync(join(dir, "groups-plan.json"), JSON.stringify({ pages: [{ id: "gplan", title: "Group plan", cards: planCards, groups: [{ id: "ab", cards: ["a", "b"], title: "First two" }, { id: "cd", cards: ["c", "d"] }] }] }));
  tabula("apply", join(dir, "groups-plan.json"));
  check("tabula apply makes the groups of a plan", Object.keys(groupsOf("gplan")).join() === "ab,cd" && groupsOf("gplan").ab?.title === "First two", JSON.stringify(groupsOf("gplan")));
  writeFileSync(join(dir, "groups-plan2.json"), JSON.stringify({ pages: [{ id: "gplan", title: "Group plan", cards: planCards, groups: [{ id: "ab", cards: ["a", "b"] }] }] }));
  tabula("apply", join(dir, "groups-plan2.json"));
  check("without --prune a plan leaves the groups it does not list", Object.keys(groupsOf("gplan")).join() === "ab,cd", JSON.stringify(groupsOf("gplan")));
  tabula("apply", join(dir, "groups-plan2.json"), "--prune");
  check("--prune removes the groups the plan no longer lists", Object.keys(groupsOf("gplan")).join() === "ab", JSON.stringify(groupsOf("gplan")));

  const gp = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  gp.on("pageerror", (error) => errors.push(String(error)));
  await gp.goto(`${base}/?page=grp`);
  await gp.locator(".text-words", { hasText: "alpha" }).waitFor({ timeout: 20_000 });
  await gp.getByRole("button", { name: "Fit all cards" }).click();
  await gp.waitForTimeout(500);
  const selectedCount = () => gp.evaluate(() => (window as unknown as { __TABULA_EDITOR__: { getSelectedShapeIds(): string[] } }).__TABULA_EDITOR__.getSelectedShapeIds().length);
  const wordsOf = (text: string) => gp.locator(".text-words", { hasText: text });
  const centre = async (text: string) => {
    const box = (await wordsOf(text).boundingBox())!;
    return { x: box.x + 30, y: box.y + 12 };
  };
  const clickWord = async (text: string, modifiers: "Shift"[] = []) => {
    const at = await centre(text);
    for (const key of modifiers) await gp.keyboard.down(key);
    await gp.mouse.click(at.x, at.y);
    for (const key of modifiers) await gp.keyboard.up(key);
  };
  const clickEmpty = async () => {
    const at = await gp.evaluate(() => (window as unknown as { __TABULA_EDITOR__: { pageToScreen(p: { x: number; y: number }): { x: number; y: number } } }).__TABULA_EDITOR__.pageToScreen({ x: 850, y: 420 }));
    await gp.mouse.click(at.x, at.y);
  };

  await clickWord("alpha");
  await clickWord("beta", ["Shift"]);
  check("two cards selected show a Group button", (await selectedCount()) === 2 && (await gp.getByRole("button", { name: "Group", exact: true }).count()) === 1 && (await gp.getByRole("button", { name: "Ungroup" }).count()) === 0);
  await gp.keyboard.press("Control+g");
  check("Ctrl+G groups the selected cards", await until(() => Object.values(groupsOf("grp")).some((g) => g.cards.join() === "ga,gb")), JSON.stringify(groupsOf("grp")));
  await clickEmpty();
  check("a click on empty canvas clears the selection", (await selectedCount()) === 0);
  await clickWord("alpha");
  check("a click on one member selects the whole group", (await selectedCount()) === 2, String(await selectedCount()));
  check("a selected group shows an Ungroup button and no Group button", (await gp.getByRole("button", { name: "Ungroup" }).count()) === 1 && (await gp.getByRole("button", { name: "Group", exact: true }).count()) === 0);

  const groupBefore = [cardAt("grp", "ga"), cardAt("grp", "gb")];
  const from = await centre("alpha");
  await gp.waitForTimeout(600);
  await gp.mouse.move(from.x, from.y);
  await gp.mouse.down();
  await gp.mouse.move(from.x + 90, from.y + 60, { steps: 10 });
  await gp.mouse.up();
  await until(() => cardAt("grp", "ga").x !== groupBefore[0]!.x && cardAt("grp", "gb").x !== groupBefore[1]!.x, 5000);
  await gp.waitForTimeout(400);
  const groupAfter = [cardAt("grp", "ga"), cardAt("grp", "gb")];
  const shifts = [groupAfter[0]!.x - groupBefore[0]!.x, groupAfter[0]!.y - groupBefore[0]!.y, groupAfter[1]!.x - groupBefore[1]!.x, groupAfter[1]!.y - groupBefore[1]!.y];
  check("dragging one member moves every member by the same offset", shifts[0]! > 20 && shifts[1]! > 10 && shifts[0] === shifts[2] && shifts[1] === shifts[3], shifts.join(" "));
  await gp.keyboard.press("Control+z");
  check("one undo puts the whole dragged group back", await until(() => cardAt("grp", "ga").x === groupBefore[0]!.x && cardAt("grp", "gb").x === groupBefore[1]!.x), JSON.stringify([cardAt("grp", "ga"), cardAt("grp", "gb")]));

  await gp.waitForTimeout(500);
  const inside = await centre("alpha");
  await gp.mouse.dblclick(inside.x, inside.y);
  await gp.waitForTimeout(300);
  const editingText = await gp.evaluate(() => document.activeElement?.classList.contains("text-edit") ?? false);
  check("a double-click on a member enters the group and selects that member alone", (await selectedCount()) === 1 && !editingText, `${await selectedCount()} selected, editing ${editingText}`);
  await clickWord("beta");
  check("inside the group another member is selected on its own", (await selectedCount()) === 1);
  await gp.keyboard.press("Escape");
  check("Escape leaves the group with the whole group selected", (await selectedCount()) === 2, String(await selectedCount()));
  await clickEmpty();

  await clickWord("alpha");
  await gp.getByRole("button", { name: "Ungroup" }).click();
  check("the Ungroup button takes the group apart", await until(() => Object.keys(groupsOf("grp")).length === 0));
  await gp.keyboard.press("Control+z");
  check("undo of Ungroup brings the group back", await until(() => Object.keys(groupsOf("grp")).length === 1));
  await gp.keyboard.press("Control+Shift+z");
  check("redo of Ungroup takes it apart again", await until(() => Object.keys(groupsOf("grp")).length === 0));
  await gp.waitForTimeout(400);
  await clickEmpty();
  await clickWord("alpha");
  await clickWord("gamma", ["Shift"]);
  await gp.getByRole("button", { name: "Group", exact: true }).click();
  check("the Group button groups the selected cards", await until(() => Object.values(groupsOf("grp")).some((g) => g.cards.join() === "ga,gc")), JSON.stringify(groupsOf("grp")));
  await gp.keyboard.press("Control+z");
  check("undo of Group removes the group", await until(() => Object.keys(groupsOf("grp")).length === 0));
  await gp.keyboard.press("Control+Shift+z");
  check("redo of Group makes it again", await until(() => Object.keys(groupsOf("grp")).length === 1));
  await gp.waitForTimeout(400);
  await gp.keyboard.press("Control+Shift+g");
  check("Ctrl+Shift+G ungroups the selected group", await until(() => Object.keys(groupsOf("grp")).length === 0), JSON.stringify(groupsOf("grp")));

  tabula("group", "add", "kept", "ga,gb", "--page", "grp");
  await gp.reload();
  await wordsOf("alpha").waitFor({ timeout: 20_000 });
  await gp.getByRole("button", { name: "Fit all cards" }).click();
  await gp.waitForTimeout(500);
  await clickWord("beta");
  check("a group written by the CLI selects as one after a reload", (await selectedCount()) === 2, String(await selectedCount()));
  await gp.keyboard.press("Delete");
  check("Delete on a selected group deletes its members", await until(() => !existsSync(join(board, "pages", "grp", "cards", "ga")) && !existsSync(join(board, "pages", "grp", "cards", "gb"))) && Object.keys(groupsOf("grp")).length === 0);
  await gp.keyboard.press("Control+z");
  check("undo of the delete brings back the cards and their group", await until(() => existsSync(join(board, "pages", "grp", "cards", "ga", "card.json")) && existsSync(join(board, "pages", "grp", "cards", "gb", "card.json")) && groupsOf("grp").kept?.cards.length === 2), JSON.stringify(groupsOf("grp")));

  const titleOnDisk = () => (JSON.parse(readFileSync(join(board, "board.json"), "utf8")) as { title: string }).title;
  await gp.locator(".rail-title").dblclick();
  await gp.getByLabel("Board title").fill("E2E renamed");
  await gp.keyboard.press("Enter");
  check("double-clicking the board title edits it and Enter saves it", await until(() => titleOnDisk() === "E2E renamed"), titleOnDisk());
  await gp.locator(".rail-title-row").hover();
  await gp.getByRole("button", { name: "Rename the board" }).click();
  await gp.getByLabel("Board title").fill("Dropped");
  await gp.keyboard.press("Escape");
  await gp.waitForTimeout(300);
  check("Escape cancels a board rename", titleOnDisk() === "E2E renamed" && (await gp.locator(".rail-title").textContent()) === "E2E renamed");
  await gp.locator(".rail-title-row").hover();
  await gp.getByRole("button", { name: "Rename the board" }).click();
  await gp.getByLabel("Board title").fill("   ");
  await gp.keyboard.press("Enter");
  await gp.locator(".problem").waitFor({ timeout: 5_000 });
  check("an empty board title is refused with the server's message", titleOnDisk() === "E2E renamed" && ((await gp.locator(".problem").textContent()) ?? "").includes("cannot be empty"), (await gp.locator(".problem").textContent()) ?? "");
  await gp.locator(".rail-title-row").hover();
  await gp.getByRole("button", { name: "Rename the board" }).click();
  await gp.getByLabel("Board title").fill("E2E");
  await gp.getByLabel("Board title").blur();
  check("leaving the field saves the board title", await until(() => titleOnDisk() === "E2E"), titleOnDisk());

  const pageTitleOnDisk = () => (JSON.parse(readFileSync(join(board, "pages", "grp", "page.json"), "utf8")) as { title: string }).title;
  const groupingRow = gp.locator(".rail-row-wrap", { hasText: "Grouping" });
  await groupingRow.hover();
  await gp.getByRole("button", { name: "Rename page Grouping", exact: true }).click();
  await gp.getByLabel("Page title").fill("Grouped");
  await gp.keyboard.press("Enter");
  check("the pencil on a page row renames the page", await until(() => pageTitleOnDisk() === "Grouped"), pageTitleOnDisk());
  await gp.locator(".rail-row-wrap", { hasText: "Grouped" }).locator(".rail-row").click();
  await gp.keyboard.press("F2");
  await gp.getByLabel("Page title").fill("Grouping");
  await gp.keyboard.press("Enter");
  check("F2 renames the current page", await until(() => pageTitleOnDisk() === "Grouping"), pageTitleOnDisk());
  await gp.keyboard.press("F2");
  await gp.getByLabel("Page title").fill("");
  await gp.keyboard.press("Enter");
  await gp.locator(".problem").waitFor({ timeout: 5_000 });
  check("an empty page title is refused with the server's message", pageTitleOnDisk() === "Grouping" && ((await gp.locator(".problem").textContent()) ?? "").includes("cannot be empty"));
  await gp.close();

  tabula("page", "add", "thr", "--title", "Threads");
  for (const [id, x, y] of [["ta", 0, 0], ["tb", 0, 100], ["tc", 400, 0], ["td", 400, 300]] as const) tabula("text", "add", id, "--page", "thr", "--text", id, "--x", String(x), "--y", String(y), "--w", "300", "--h", "60");
  tabula("group", "add", "g1", "ta,tb", "--page", "thr");
  tabula("thread", "add", "t1", "--title", "One", "--page", "thr");
  tabula("thread", "add", "t2", "--title", "Two", "--page", "thr");
  const threadsOf = (pageId: string) => (JSON.parse(readFileSync(join(board, "pages", pageId, "page.json"), "utf8")) as { threads?: { id: string; title: string; groups: string[] }[] }).threads ?? [];
  const order = (pageId: string) => threadsOf(pageId).map((t) => `${t.id}:${t.groups.join("+")}`).join(" ");
  check("a thread added to a page adopts its groups and loose cards into the last thread", order("thr") === "t1:g1+tc+td t2:", order("thr"));
  tabula("card", "set", "tc", "--thread", "t2", "--page", "thr");
  check("a card in no group goes to a thread as a group of one", order("thr") === "t1:g1+td t2:tc", order("thr"));
  check("threads lay out side by side: the second starts one thread width and a gap to the right", cardAt("thr", "tc").x === 348 && cardAt("thr", "tc").y === 44 && cardAt("thr", "td").x === 0 && cardAt("thr", "td").y === 228, JSON.stringify([cardAt("thr", "tc"), cardAt("thr", "td")]));
  const tree = tabula("outline", "--page", "thr");
  check("tabula outline shows thread, group and card", tree.includes('thread t1 "One"') && tree.includes("    group g1") && tree.includes("      ta ") && tree.includes("    td "), tree);
  tabula("text", "add", "late", "--page", "thr", "--text", "late", "--x", "900", "--y", "900", "--w", "300", "--h", "60");
  check("a card added to a threaded page without a place is adopted at the foot of the last thread", order("thr") === "t1:g1+td t2:tc+late" && cardAt("thr", "late").x === 348 && cardAt("thr", "late").y === 128, order("thr") + " " + JSON.stringify(cardAt("thr", "late")));
  tabula("card", "rm", "late", "--page", "thr");
  const refusedMove = spawnSync(TABULA, ["card", "set", "td", "--x", "5", "--page", "thr", "--board", board], { encoding: "utf8" });
  check("a laid-out card's x is refused with the command that moves it", refusedMove.status === 2 && refusedMove.stderr.includes("--thread"), refusedMove.stderr.trim());
  tabula("card", "set", "ta", "--h", "200", "--page", "thr");
  check("a card growing inside a group pushes its group and the groups below it in its thread, and no other thread", cardAt("thr", "tb").y === 284 && cardAt("thr", "td").y === 368 && cardAt("thr", "tc").y === 44, JSON.stringify([cardAt("thr", "tb"), cardAt("thr", "td"), cardAt("thr", "tc")]));
  tabula("card", "set", "ta", "--w", "500", "--page", "thr");
  check("a group that widens its thread shifts the threads to the right", cardAt("thr", "tc").x === 548 && cardAt("thr", "td").x === 0, JSON.stringify([cardAt("thr", "tc"), cardAt("thr", "td")]));
  tabula("card", "set", "ta", "--w", "300", "--h", "60", "--page", "thr");
  tabula("thread", "move", "t2", "--first", "--page", "thr");
  check("tabula thread move reorders the threads and the layout follows", order("thr") === "t2:tc t1:g1+td" && cardAt("thr", "tc").x === 0 && cardAt("thr", "ta").x === 348, order("thr"));
  tabula("thread", "move", "t2", "--after", "t1", "--page", "thr");
  tabula("thread", "set", "t2", "--title", "Second", "--page", "thr");
  check("tabula thread set renames a thread", threadsOf("thr").find((t) => t.id === "t2")?.title === "Second");
  const checkedThr = spawnSync(TABULA, ["check", "--board", board], { encoding: "utf8" });
  check("tabula check reports no overlap between groups laid out by threads", !checkedThr.stdout.split("\n").some((l) => l.includes("overlap") && l.includes("thr/")), checkedThr.stdout.split("\n").filter((l) => l.includes("thr/")).join(" | "));

  writeFileSync(join(dir, "threads-plan.json"), JSON.stringify({ pages: [{ id: "tplan", title: "Thread plan", cards: [{ id: "a", text: "one" }, { id: "b", text: "two", below: "a" }, { id: "c", text: "three", below: "b" }], threads: [{ id: "x", title: "X", groups: ["a", "b"] }, { id: "y", title: "Y", groups: ["c"] }] }] }));
  tabula("apply", join(dir, "threads-plan.json"));
  check("tabula apply makes the threads of a plan, in the plan's order", order("tplan") === "x:a+b y:c" && threadsOf("tplan")[0]?.title === "X", order("tplan"));
  writeFileSync(join(dir, "threads-plan2.json"), JSON.stringify({ pages: [{ id: "tplan", title: "Thread plan", cards: [{ id: "a", text: "one" }, { id: "b", text: "two" }, { id: "c", text: "three" }], threads: [{ id: "z", title: "Z", groups: ["c", "a", "b"] }] }] }));
  tabula("apply", join(dir, "threads-plan2.json"));
  check("without --prune a plan leaves the threads it does not list", order("tplan") === "z:c+a+b x: y:", order("tplan"));
  tabula("apply", join(dir, "threads-plan2.json"), "--prune");
  check("--prune removes the threads the plan no longer lists", order("tplan") === "z:c+a+b", order("tplan"));

  tabula("page", "add", "stk", "--title", "Stack");
  for (const [id, y] of [["sx", 0], ["sy", 100], ["sz", 200]] as const) tabula("text", "add", id, "--page", "stk", "--text", id, "--x", "0", "--y", String(y), "--w", "300");
  tabula("stack", "set", "col", "sx,sy,sz", "--page", "stk");
  tabula("card", "set", "sx", "--y", "600", "--page", "stk");
  tabula("card", "set", "sy", "--h", "120", "--page", "stk");
  const stacked = ["sx", "sy", "sz"].map((id) => cardAt("stk", id).y);
  check("a stack keeps its stored order when its head card is moved: members stay below it", stacked[0]! === 600 && stacked[1]! > stacked[0]! && stacked[2]! > stacked[1]!, stacked.join(" "));
  check("the stack's order is stored in the page file", (JSON.parse(readFileSync(join(board, "pages", "stk", "page.json"), "utf8")) as { stacks: { col: { cards: string[] } } }).stacks.col.cards.join() === "sx,sy,sz");

  tabula("page", "add", "far", "--title", "Far");
  tabula("text", "add", "near", "--page", "far", "--text", "near", "--x", "0", "--y", "0", "--w", "300");
  tabula("text", "add", "remote", "--page", "far", "--text", "one\n\ntwo\n\nthree\n\nfour\n\nfive\n\nsix", "--x", "6000", "--y", "6000", "--w", "300");
  const settled = spawnSync(TABULA, ["settle", "--page", "far", "--board", board], { encoding: "utf8" });
  check("tabula settle measures a card far outside the viewport", settled.status === 0 && (JSON.parse(readFileSync(join(board, "pages", "far", "cards", "remote", "card.json"), "utf8")) as { h: number }).h > 150, `h ${(JSON.parse(readFileSync(join(board, "pages", "far", "cards", "remote", "card.json"), "utf8")) as { h: number }).h} ${settled.stderr.trim()}`);

  tabula("page", "add", "thd", "--title", "Drag");
  for (const [id, x, y, text] of [["da", 0, 0, "alpha"], ["db", 0, 100, "beta"], ["dc", 400, 0, "gamma"], ["dd", 400, 300, "delta"]] as const) tabula("text", "add", id, "--page", "thd", "--text", text, "--x", String(x), "--y", String(y), "--w", "300", "--h", "60");
  tabula("group", "add", "dg", "da,db", "--page", "thd");
  tabula("thread", "add", "u1", "--title", "Left", "--page", "thd");
  tabula("thread", "add", "u2", "--title", "Right", "--page", "thd");
  tabula("card", "set", "dc", "--thread", "u2", "--page", "thd");
  const td = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  td.on("pageerror", (error) => errors.push(String(error)));
  await td.goto(`${base}/?page=thd`);
  await td.locator(".text-words", { hasText: "alpha" }).waitFor({ timeout: 20_000 });
  await td.locator(".thread-header").first().waitFor({ timeout: 20_000 });
  await td.getByRole("button", { name: "Fit all cards" }).click();
  await td.waitForTimeout(500);
  const editorOf = <T,>(fn: string, ...args: unknown[]) => td.evaluate(({ fn, args }) => ((window as unknown as { __TABULA_EDITOR__: Record<string, (...a: unknown[]) => unknown> }).__TABULA_EDITOR__[fn] as (...a: unknown[]) => unknown)(...args), { fn, args }) as Promise<T>;
  const shapeY = (card: string) => td.evaluate((id) => (window as unknown as { __TABULA_EDITOR__: { getShape(id: string): { y: number } } }).__TABULA_EDITOR__.getShape(id).y, `shape:thd__${card}`);
  check("a thread's header is drawn above its column", (await td.locator(".thread-header").count()) === 2 && ((await td.locator(".thread-header").first().textContent()) ?? "").includes("Left"));
  const alpha = (await td.locator(".text-words", { hasText: "alpha" }).boundingBox())!;
  await td.mouse.click(alpha.x + 30, alpha.y + 12);
  await td.waitForTimeout(600);
  const deltaBefore = await shapeY("dd");
  const target = await editorOf<{ x: number; y: number }>("pageToScreen", { x: 348 + 100, y: 44 + 60 + 40 });
  await td.mouse.move(alpha.x + 30, alpha.y + 12);
  await td.mouse.down();
  await td.mouse.move(target.x, target.y, { steps: 12 });
  await td.waitForTimeout(900);
  const deltaDuring = await shapeY("dd");
  check("while a group is dragged out of a thread, the groups below it slide up", deltaDuring < deltaBefore - 50, `${deltaBefore} -> ${deltaDuring}`);
  await td.mouse.up();
  check("dropping a group in another thread saves the new place", await until(() => order("thd") === "u1:dd u2:dc+dg"), order("thd"));
  await td.waitForTimeout(500);
  check("after the drop the cards stand where the layout puts them", cardAt("thd", "dd").y === 44 && cardAt("thd", "da").x === 348, JSON.stringify([cardAt("thd", "dd"), cardAt("thd", "da")]));
  await td.keyboard.press("Alt+ArrowLeft");
  check("Alt+Left moves the selected group to the previous thread", await until(() => order("thd") === "u1:dd+dg u2:dc"), order("thd"));
  await td.waitForTimeout(600);
  await td.keyboard.press("Alt+ArrowUp");
  check("Alt+Up moves it up within its thread", await until(() => order("thd") === "u1:dg+dd u2:dc"), order("thd"));
  await td.waitForTimeout(600);
  await td.keyboard.press("Alt+ArrowRight");
  check("Alt+Right moves it to the next thread", await until(() => order("thd") === "u1:dd u2:dg+dc"), order("thd"));
  await td.waitForTimeout(600);
  await td.keyboard.press("Alt+ArrowDown");
  check("Alt+Down moves it down within its thread", await until(() => order("thd") === "u1:dd u2:dc+dg"), order("thd"));
  await td.keyboard.press("Control+z");
  check("undo of a move puts the group back where it was", await until(() => order("thd") === "u1:dd u2:dg+dc"), order("thd"));
  await td.waitForTimeout(300);
  await td.keyboard.press("Escape");
  const rightHeader = (await td.locator(".thread-header", { hasText: "Right" }).boundingBox())!;
  const leftHeader = (await td.locator(".thread-header", { hasText: "Left" }).boundingBox())!;
  await td.mouse.click(rightHeader.x + 20, rightHeader.y + 10);
  await td.waitForTimeout(600);
  await td.mouse.move(rightHeader.x + 20, rightHeader.y + 10);
  await td.mouse.down();
  await td.mouse.move(leftHeader.x - 10, leftHeader.y + 10, { steps: 12 });
  await td.waitForTimeout(500);
  await td.mouse.up();
  check("dragging a thread header past another reorders the threads", await until(() => order("thd") === "u2:dg+dc u1:dd"), order("thd"));
  await td.close();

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

  // A workspace with two boards: the copied <token>/<page> link navigates across boards.
  const wsDir = mkdtempSync(join(tmpdir(), "tabula-ws-"));
  const wsRoot = join(wsDir, "lab");
  check("tabula init makes a workspace", spawnSync(TABULA, ["init", wsRoot, "--title", "Lab"], { encoding: "utf8" }).status === 0);
  spawnSync(TABULA, ["new", join(wsRoot, "boards", "alpha"), "--title", "Alpha"], { encoding: "utf8" });
  spawnSync(TABULA, ["new", join(wsRoot, "boards", "beta"), "--title", "Beta"], { encoding: "utf8" });
  const served = spawnSync(TABULA, ["serve", wsRoot], { encoding: "utf8" });
  check("the workspace serves", served.status === 0, served.stderr.trim());
  const wsPort = (JSON.parse(readFileSync(join(wsRoot, ".tabula", "server.json"), "utf8")) as { port: number }).port;
  const wsOrigin = `http://127.0.0.1:${wsPort}`;
  const alphaDir = join(wsRoot, "boards", "alpha");
  const betaDir = join(wsRoot, "boards", "beta");
  const tokenAlpha = (JSON.parse(readFileSync(join(alphaDir, "board.json"), "utf8")) as { token: string }).token;
  const tokenBeta = (JSON.parse(readFileSync(join(betaDir, "board.json"), "utf8")) as { token: string }).token;
  spawnSync(TABULA, ["page", "add", "one", "--title", "One", "--board", alphaDir], { encoding: "utf8" });
  spawnSync(TABULA, ["page", "add", "b", "--title", "Beta", "--board", betaDir], { encoding: "utf8" });
  spawnSync(TABULA, ["button", "add", "go", "--page", "b", "--label", "To alpha", "--link", `${tokenAlpha}/one`, "--board", betaDir], { encoding: "utf8" });
  const cross = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  cross.on("pageerror", (error) => errors.push(String(error)));
  await cross.goto(`${wsOrigin}/${tokenBeta}/`);
  await cross.locator(".button-face").waitFor({ timeout: 20_000 });
  await cross.locator(".button-face").click();
  await cross.waitForURL((url) => url.pathname.includes(`/${tokenAlpha}/`) && url.searchParams.get("page") === "one", { timeout: 10_000 });
  check("a <token>/<page> link on another board navigates there", true, cross.url());
  await cross.close();
  spawnSync(TABULA, ["page", "add", "two", "--title", "Two", "--board", alphaDir], { encoding: "utf8" });
  spawnSync(TABULA, ["page", "add", "three", "--title", "Three", "--board", alphaDir], { encoding: "utf8" });
  const sorter = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  sorter.on("pageerror", (error) => errors.push(String(error)));
  await sorter.goto(`${wsOrigin}/${tokenAlpha}/?page=one`);
  await sorter.locator(".rail-row-wrap").nth(2).waitFor({ timeout: 20_000 });
  const firstRow = (await sorter.locator(".rail-row-wrap").nth(0).boundingBox())!;
  const lastRow = (await sorter.locator(".rail-row-wrap").nth(2).boundingBox())!;
  await sorter.mouse.move(firstRow.x + 30, firstRow.y + firstRow.height / 2);
  await sorter.mouse.down();
  for (let step = 1; step <= 10; step++) await sorter.mouse.move(firstRow.x + 30, firstRow.y + firstRow.height / 2 + ((lastRow.y - firstRow.y + 4) * step) / 10);
  await sorter.waitForTimeout(250);
  const liftedRow = await sorter.locator(".rail-row-wrap.lifted").boundingBox();
  check("a dragged page row follows the pointer", !!liftedRow && Math.abs(liftedRow.y - lastRow.y) < 12, `${firstRow.y} -> ${liftedRow?.y}`);
  await sorter.mouse.up();
  await sorter.waitForFunction(() => document.querySelectorAll(".rail-row-wrap")[2]?.textContent === "One", null, { timeout: 5_000 });
  const savedOrder = (JSON.parse(readFileSync(join(alphaDir, "board.json"), "utf8")) as { pages: string[] }).pages;
  check("dropping a page row saves the new page order", savedOrder.join(",") === "two,three,one", savedOrder.join(","));
  await sorter.waitForTimeout(600);
  const copyShut = await sorter.locator(".panel-copy").boundingBox();
  await sorter.locator(".panel-toggle").click();
  await sorter.waitForTimeout(300);
  const copyOpen = await sorter.locator(".panel-copy").boundingBox();
  check("the right panel opens from its toggle", (await sorter.locator(".panel-toggle").getAttribute("aria-expanded")) === "true" && (await sorter.locator(".panel-lock").count()) === 1, `expanded ${await sorter.locator(".panel-toggle").getAttribute("aria-expanded")}, locks ${await sorter.locator(".panel-lock").count()}, stored ${await sorter.evaluate(() => localStorage.getItem("tabula.panel"))}`);
  await sorter.getByRole("button", { name: "Read only" }).click();
  await sorter.waitForTimeout(300);
  const lockedState = await sorter.evaluate(() => ({ toolbar: document.querySelectorAll(".toolbar").length, readonly: (window as unknown as { __TABULA_EDITOR__: { getInstanceState(): { isReadonly: boolean } } }).__TABULA_EDITOR__.getInstanceState().isReadonly, newPage: [...document.querySelectorAll(".rail-row")].some((row) => row.textContent === "New page") }));
  check("Read only hides the tool row and locks the canvas and the page list", lockedState.toolbar === 0 && lockedState.readonly && !lockedState.newPage, JSON.stringify(lockedState));
  await sorter.getByRole("button", { name: "Read only" }).click();
  await sorter.waitForTimeout(300);
  const unlockedState = await sorter.evaluate(() => ({ toolbar: document.querySelectorAll(".toolbar").length, readonly: (window as unknown as { __TABULA_EDITOR__: { getInstanceState(): { isReadonly: boolean } } }).__TABULA_EDITOR__.getInstanceState().isReadonly }));
  check("Read only switched off brings the tool row back and unlocks the canvas", unlockedState.toolbar === 1 && !unlockedState.readonly, JSON.stringify(unlockedState));
  check("the right panel's Copy page reference shows open and shut, in one place", !!copyShut && !!copyOpen && copyShut.x === copyOpen.x && copyShut.y === copyOpen.y, `${JSON.stringify(copyShut)} ${JSON.stringify(copyOpen)}`);
  await sorter.close();
  spawnSync(TABULA, ["stop", wsRoot], { encoding: "utf8" });
  rmSync(wsDir, { recursive: true, force: true });


  {
  // Posters: 42 WebGL iframe cards on one page. The poster paints blue and the live frame red (it sees "run=" in its address), so a screenshot says which of the two it shows.
  const glHtml = "<body style=\"margin:0\"><canvas id=\"c\" width=\"300\" height=\"160\" style=\"width:100%;height:100%;display:block\"></canvas><script>\nvar live = location.search.indexOf(\"run=\") >= 0;\nvar c = document.getElementById(\"c\");\nvar gl = c.getContext(\"webgl\", {preserveDrawingBuffer: true});\nvar colour = live ? [0.86, 0.16, 0.16] : [0.16, 0.16, 0.86];\nif (gl) { gl.clearColor(colour[0], colour[1], colour[2], 1); gl.clear(gl.COLOR_BUFFER_BIT); }\nelse { var g = c.getContext(\"2d\"); g.fillStyle = live ? \"#dc2a2a\" : \"#2a2adc\"; g.fillRect(0, 0, 300, 160); }\naddEventListener(\"message\", function (e) { if (e.data && e.data.board === \"snapshot\") parent.postMessage({board: \"snapshot\", png: c.toDataURL()}, \"*\"); });\n</script></body>";
  const glScript = (extra: string) => `import json, os, sys\nr = json.load(sys.stdin)\nopen(os.path.join(r["out_dir"], "gl.html"), "w").write(${JSON.stringify(glHtml + extra)})\nprint(json.dumps({"html": "gl.html"}))\n`;
  writeFileSync(join(dir, "gl.py"), glScript(""));
  writeFileSync(join(dir, "gl2.py"), glScript("<!-- changed -->"));
  tabula("page", "add", "gl", "--title", "GL");
  for (let i = 0; i < 42; i++) tabula("card", "add", `gl-${i}`, "--page", "gl", "--script", join(dir, "gl.py"), "--x", String((i % 7) * 340), "--y", String(Math.floor(i / 7) * 260), "--w", "300", "--h", "200", "--fixed");
  const posterFiles = () => {
    const cache = join(board, ".tabula", "cache");
    const found: string[] = [];
    for (const name of existsSync(cache) ? readdirSync(cache) : []) for (const file of readdirSync(join(cache, name))) if (file === "poster-298x171.png") found.push(join(cache, name, file));
    return found;
  };
  check("the server renders a poster for each of 42 WebGL cards", await until(() => posterFiles().length >= 42, 120_000), `${posterFiles().length} posters`);
  const pngMagic = async (url: string) => {
    const res = await fetch(url);
    const bytes = new Uint8Array(await res.arrayBuffer());
    return res.status === 200 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? bytes.length : 0;
  };
  check("a poster is served as a PNG", (await pngMagic(`${base}/posters/gl/gl-5.png`)) > 100);
  const pixelOf = async (file: string, x: number, y: number) => {
    const probe = await browser.newPage();
    const data = `data:image/png;base64,${readFileSync(file).toString("base64")}`;
    const rgb = await probe.evaluate(async ({ data, x, y }) => {
      const image = new Image();
      image.src = data;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return [...context.getImageData(x, y, 1, 1).data.slice(0, 3)];
    }, { data, x, y });
    await probe.close();
    return rgb;
  };
  const redder = (rgb: number[]) => rgb[0]! > 150 && rgb[2]! < 100;
  const bluer = (rgb: number[]) => rgb[2]! > 150 && rgb[0]! < 100;
  writeFileSync(join(dir, "gl-embed.html"), glHtml);
  tabula("card", "add", "gl-embed", "--page", "gl", "--html", join(dir, "gl-embed.html"), "--x", "0", "--y", "1600", "--w", "300", "--h", "200", "--fixed");
  check("a static HTML card gets a poster too", (await pngMagic(`${base}/posters/gl/gl-embed.png`)) > 100 && existsSync(join(board, ".tabula", "posters")));
  const posterOne = join(dir, "poster-gl-5.png");
  writeFileSync(posterOne, new Uint8Array(await (await fetch(`${base}/posters/gl/gl-5.png`)).arrayBuffer()));
  check("the poster is a picture of the card's own HTML", bluer(await pixelOf(posterOne, 40, 40)), JSON.stringify(await pixelOf(posterOne, 40, 40)));

  const glp = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  await glp.addInitScript(coolPages(token, ["gl"]));
  glp.on("pageerror", (error) => errors.push(String(error)));
  const glCamera = (x: number, y: number) => glp.evaluate(({ x, y }) => void (window as unknown as { __TABULA_EDITOR__: { setCamera(c: { x: number; y: number; z: number }, o: object): void } }).__TABULA_EDITOR__.setCamera({ x, y, z: 1 }, { immediate: true }), { x, y });
  await glp.goto(`${base}/?page=gl`);
  await glp.locator("[data-card=gl-0]").waitFor({ timeout: 30_000 });
  await glCamera(300, 100);
  await glp.waitForTimeout(1200);
  const frames = () => glp.locator("[data-card^=gl-] iframe").count();
  const loadedPosters = () => glp.evaluate(() => [...document.querySelectorAll<HTMLImageElement>(".card-poster")].filter((img) => img.complete && img.naturalWidth > 0).length);
  check("untouched cards on screen warm up a few at a time, the rest showing posters", (await frames()) >= 1 && (await frames()) <= 6 && (await loadedPosters()) >= 12, `${await frames()} frames, ${await loadedPosters()} posters`);
  check("a card far outside the viewport mounts neither frame nor poster", (await glp.locator("[data-card=gl-41] .card-poster, [data-card=gl-41] iframe").count()) === 0);
  const sizeBefore = (await glp.locator("[data-card=gl-0] .card-body").boundingBox())!;
  const at = (await glp.locator("[data-card=gl-0] .card-body").boundingBox())!;
  await glp.mouse.move(at.x + 60, at.y + 60);
  await glp.locator("[data-card=gl-0] iframe").waitFor({ timeout: 5_000 });
  await glp.waitForTimeout(300);
  const sizeLive = (await glp.locator("[data-card=gl-0] .card-body").boundingBox())!;
  check("hovering a card mounts its live frame", (await glp.locator("[data-card=gl-0] iframe").count()) === 1);
  check("the poster and the live frame are the same size in the same place", JSON.stringify(sizeBefore) === JSON.stringify(sizeLive) && !!(await glp.locator("[data-card=gl-0] iframe").boundingBox()) && Math.abs((await glp.locator("[data-card=gl-0] iframe").boundingBox())!.width - sizeLive.width) < 1, JSON.stringify([sizeBefore, sizeLive]));
  await glp.mouse.move(1390, 790);
  await glCamera(300, -1300);
  await glp.waitForFunction(() => document.querySelectorAll("[data-card=gl-0] iframe").length === 0, null, { timeout: 6_000 });
  await glCamera(300, 100);
  await glp.waitForTimeout(600);
  check("a card that left the screen returns to its poster", (await glp.locator("[data-card=gl-0] .card-poster").count()) === 1);
  const kept = (await glp.locator("[data-card=gl-0] .card-poster").getAttribute("src")) ?? "";
  check("the frame's own snapshot becomes the poster until the output changes", kept.startsWith("data:image/png"), kept.slice(0, 30));
  await glp.mouse.move(at.x + 60, at.y + 60);
  await glp.locator("[data-card=gl-0] iframe").waitFor({ timeout: 5_000 });
  await glp.mouse.click(at.x + 60, at.y + 60);
  await glp.waitForTimeout(2500);
  check("a card clicked into keeps its live frame", (await glp.locator("[data-card=gl-0] iframe").count()) === 1 && (await glp.locator("[data-card=gl-0].active").count()) === 1);
  await glp.keyboard.press("Escape");
  await glp.mouse.move(1390, 790);
  await glCamera(-1500, -1000);
  await glp.waitForTimeout(1500);
  check("after panning, the cards now on screen show posters", (await glp.locator("[data-card=gl-41] .card-poster").count()) === 1 && (await glp.evaluate(() => { const img = document.querySelector<HTMLImageElement>("[data-card=gl-41] .card-poster"); return !!img && img.complete && img.naturalWidth > 0; })));
  check("after panning, the cards left behind drop theirs", (await glp.locator("[data-card=gl-0] .card-poster, [data-card=gl-0] iframe").count()) === 0);
  // A frame that keeps no buffer of its own and answers no snapshot: red inside the board, blue when the server renders it alone for its poster.
  writeFileSync(join(dir, "gl-quiet.html"), "<body style=\"margin:0\"><canvas id=\"c\" width=\"600\" height=\"374\" style=\"width:100%;height:100%;display:block\"></canvas><script>\nvar c = document.getElementById(\"c\");\nvar gl = c.getContext(\"webgl\");\nvar framed = window.parent !== window;\nif (gl) { gl.clearColor(framed ? 0.86 : 0.16, 0.16, framed ? 0.16 : 0.86, 1); gl.clear(gl.COLOR_BUFFER_BIT); }\n</script></body>");
  tabula("card", "add", "gl-quiet", "--page", "gl", "--html", join(dir, "gl-quiet.html"), "--x", "0", "--y", "2000", "--w", "600", "--h", "400", "--fixed");
  await glp.waitForTimeout(800);
  await glp.mouse.move(1350, 780);
  await glCamera(100, -1900);
  const warmed = await glp.locator("[data-card=gl-quiet] iframe").waitFor({ timeout: 3_000 }).then(() => true, () => false);
  check("a large card in view goes live without the pointer touching it", warmed);
  await glp.waitForTimeout(800);
  const quietAt = (await glp.locator("[data-card=gl-quiet] .card-body").boundingBox())!;
  await glp.mouse.move(quietAt.x + 100, quietAt.y + 100);
  await glp.locator("[data-card=gl-quiet] iframe").waitFor({ timeout: 5_000 });
  await glp.mouse.move(1350, 780);
  await glp.waitForTimeout(3000);
  check("a large card in view stays live after the pointer leaves it", (await glp.locator("[data-card=gl-quiet] iframe").count()) === 1);
  await glCamera(100, -6000);
  const quietSlept = await glp.waitForFunction(() => document.querySelectorAll("[data-card=gl-quiet] iframe").length === 0, null, { timeout: 6_000 }).then(() => true, () => false);
  check("a large card out of view goes back to its poster", quietSlept);
  await glp.evaluate(() => void (window as unknown as { __TABULA_EDITOR__: { setCamera(c: { x: number; y: number; z: number }, o: object): void } }).__TABULA_EDITOR__.setCamera({ x: 400, y: -900, z: 0.4 }, { immediate: true }));
  await glp.waitForTimeout(1200);
  const quietPoster = (await glp.locator("[data-card=gl-quiet] .card-poster").getAttribute("src")) ?? "";
  const quietPixel = await glp.evaluate(async (data) => {
    const image = new Image();
    image.src = data;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(20, 20, 1, 1).data.slice(0, 3)];
  }, quietPoster);
  check("a card put to sleep takes a picture of its live view as its poster", quietPoster.startsWith("data:image/png") && redder(quietPixel), `${quietPoster.slice(0, 30)} ${JSON.stringify(quietPixel)}`);
  await glCamera(-1500, -1000);
  await glp.getByRole("button", { name: "Fit all cards" }).click();
  await glp.waitForTimeout(1500);
  check("zoomed out far enough that cards are small, no frame is mounted", (await frames()) === 0 && (await loadedPosters()) >= 30, `${await frames()} frames, ${await loadedPosters()} posters`);
  const smallBox = (await glp.locator("[data-card=gl-8] .card-body").boundingBox())!;
  await glp.mouse.move(smallBox.x + 10, smallBox.y + 10);
  await glp.waitForTimeout(500);
  check("a small card stays a poster even under the pointer", (await frames()) === 0, `card ${Math.round(smallBox.width)} px wide`);
  if ((await glp.locator(".panel-toggle[aria-expanded=true]").count()) === 0) await glp.locator(".panel-toggle").click();
  await glp.getByRole("button", { name: "Settings" }).click();
  check("the setting reads off on a page turned cool", !(await glp.getByRole("switch", { name: "Warm up every card on this page" }).isChecked()));
  await glp.getByRole("switch", { name: "Warm up every card on this page" }).check();
  const allWarm = await glp.waitForFunction(() => document.querySelectorAll("[data-card^=gl-] iframe").length >= 42, null, { timeout: 30_000 }).then(() => true, () => false);
  check("the panel's setting warms up every card on the page, small or off screen", allWarm, `${await frames()} frames`);
  await glp.getByRole("switch", { name: "Warm up every card on this page" }).uncheck();
  await glp.keyboard.press("Escape");
  const cooled = await glp.waitForFunction(() => document.querySelectorAll("[data-card^=gl-] iframe").length === 0, null, { timeout: 15_000 }).then(() => true, () => false);
  check("turning the setting off lets them sleep again", cooled, `${await frames()} frames`);
  await glp.close();

  const before = posterFiles().length;
  tabula("card", "set", "gl-3", "--page", "gl", "--script", join(dir, "gl2.py"));
  check("a new output makes the server render a new poster", await until(() => posterFiles().length > before, 30_000), `${before} -> ${posterFiles().length}`);

  const settled = spawnSync(TABULA, ["settle", "--page", "gl", "--board", board], { encoding: "utf8", env: { ...process.env, TABULA_PYTHON: PYTHON } });
  check("tabula settle still works on the page of 42 frames", settled.status === 0, settled.stderr.trim() || settled.stdout.trim());
  const shotOut = JSON.parse(spawnSync(TABULA, ["shot", "--page", "gl", "--card", "gl-0", "--board", board], { encoding: "utf8", env: { ...process.env, TABULA_PYTHON: PYTHON } }).stdout) as { shot: string };
  const shotSize = readFileSync(shotOut.shot).length;
  const shotPixel = await pixelOf(shotOut.shot, 120, 120);
  check("tabula shot shows the live frame, not the poster", shotSize > 1000 && redder(shotPixel), JSON.stringify(shotPixel));

  }
  {
  // The page grid: a board made by tabula new, agents refused on overlap, tabula space, reflow inside a section, check, migrate-grid.
  const gridBoard = join(dir, "grid-board");
  spawnSync(TABULA, ["new", gridBoard, "--title", "Grid"], { encoding: "utf8" });
  const gt = (...args: string[]) => spawnSync(TABULA, [...args, "--board", gridBoard], { encoding: "utf8", env: { ...process.env, TABULA_PYTHON: PYTHON } });
  gt("serve");
  const gridCard = (pageId: string, id: string) => JSON.parse(readFileSync(join(gridBoard, "pages", pageId, "cards", id, "card.json"), "utf8")) as { x: number; y: number; w: number; h: number; placed?: string };
  writeFileSync(join(dir, "grid-plan.json"), JSON.stringify({ pages: [{ id: "g", title: "Grid", cards: [{ id: "a", text: "first", x: 5, y: 3, w: 350, h: 197, fixed: true }] }] }));
  gt("apply", join(dir, "grid-plan.json"));
  check("an agent's off-grid box is stored on the grid, its width a standard span", JSON.stringify(gridCard("g", "a")) .includes('"x":12,"y":0,"w":336,"h":200'), JSON.stringify(gridCard("g", "a")));
  const onTop = gt("text", "add", "b", "--page", "g", "--text", "second", "--x", "40", "--y", "40", "--w", "360");
  check("a card added on top of another is refused, naming both, the nearest free cell and the space command", onTop.status === 2 && onTop.stderr.includes("b would overlap a") && onTop.stderr.includes("--x") && onTop.stderr.includes("tabula space"), onTop.stderr.trim());
  writeFileSync(join(dir, "grid-plan2.json"), JSON.stringify({ pages: [{ id: "g", title: "Grid", cards: [{ id: "a", x: 12, y: 300 }, { id: "c", text: "third", x: 12, y: 0, w: 360, h: 200, fixed: true }] }] }));
  const passing = gt("apply", join(dir, "grid-plan2.json"));
  check("a plan may pass through an overlap on its way to a clean end", passing.status === 0, passing.stderr.trim());
  writeFileSync(join(dir, "grid-plan3.json"), JSON.stringify({ pages: [{ id: "cols", title: "Columns", cards: [
    { id: "left", text: "L", x: 12, y: 0, w: 456, h: 200, fixed: true },
    { id: "mid", text: "M", x: 492, y: 0, w: 456, h: 200, fixed: true },
    { id: "right", text: "R", x: 972, y: 0, w: 456, h: 200, fixed: true },
    { id: "under", text: "U", x: 492, y: 400, w: 456, h: 80, fixed: true },
  ] }] }));
  gt("apply", join(dir, "grid-plan3.json"));
  gt("space", "--at", "mid", "--right", "4", "--page", "cols");
  check("space --at <middle> --right 4 moves the right column only, by four columns", gridCard("cols", "right").x === 1452 && gridCard("cols", "mid").x === 492 && gridCard("cols", "left").x === 12 && gridCard("cols", "under").x === 492, JSON.stringify([gridCard("cols", "left").x, gridCard("cols", "mid").x, gridCard("cols", "right").x, gridCard("cols", "under").x]));
  gt("space", "--at", "row:30", "--down", "5", "--page", "cols");
  check("space --at row:R --down N moves everything below the line by N rows", gridCard("cols", "under").y === 440 && gridCard("cols", "mid").y === 0, JSON.stringify([gridCard("cols", "under").y, gridCard("cols", "mid").y]));
  writeFileSync(join(dir, "grid-plan4.json"), JSON.stringify({ pages: [{ id: "sec", title: "Sections", cards: [
    { id: "s1", section: true, title: "One", x: 12, y: 0, w: 696, h: 800 },
    { id: "s2", section: true, title: "Two", x: 732, y: 0, w: 696, h: 800 },
    { id: "viewer", text: "viewer", x: 12, y: 40, w: 696, h: 400, fixed: true },
    { id: "below", text: "below the viewer", x: 12, y: 464, w: 696, h: 80, fixed: true },
    { id: "beside", text: "in the next section", x: 732, y: 464, w: 696, h: 80, fixed: true },
  ] }] }));
  gt("apply", join(dir, "grid-plan4.json"));
  gt("card", "set", "viewer", "--h", "240", "--page", "sec");
  check("a card that shrinks moves the cards of its own section only", gridCard("sec", "below").y === 304 && gridCard("sec", "beside").y === 464, JSON.stringify([gridCard("sec", "below").y, gridCard("sec", "beside").y]));
  gt("section", "set", "s2", "--x", "1452", "--page", "sec");
  check("moving a section with the CLI moves its cards", gridCard("sec", "beside").x === 1452, String(gridCard("sec", "beside").x));
  writeFileSync(join(dir, "grid-plan5.json"), JSON.stringify({ pages: [{ id: "cut", title: "Cut", cards: [
    { id: "notes", text: Array.from({ length: 14 }, (_, i) => `line ${i}`).join("\n\n"), x: 12, y: 0, w: 360, h: 40 },
    { id: "blocker", text: "right below", x: 12, y: 64, w: 360, h: 40, fixed: true },
  ] }] }));
  gt("apply", join(dir, "grid-plan5.json"));
  gt("settle", "--page", "cut");
  const cutCheck = gt("check");
  check("a card with no room to grow stays, and check reports it cut off with the space command", gridCard("cut", "notes").h === 40 && cutCheck.stdout.includes("cut-off") && cutCheck.stdout.includes("tabula space --at notes --down"), cutCheck.stdout.split("\n").filter((l) => l.includes("notes")).join(" | "));
  const room = /tabula space --at notes --down (\d+)/.exec(cutCheck.stdout)?.[1] ?? "40";
  gt("space", "--at", "notes", "--down", room, "--page", "cut");
  check("once space is made, the cut-off card grows into it", await until(() => gridCard("cut", "notes").h > 40, 8000), String(gridCard("cut", "notes").h));
  const gbase = `http://127.0.0.1:${(JSON.parse(readFileSync(join(gridBoard, ".tabula", "server.json"), "utf8")) as { port: number }).port}/${(JSON.parse(readFileSync(join(gridBoard, "board.json"), "utf8")) as { token: string }).token}`;
  const gp2 = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  gp2.on("pageerror", (error) => errors.push(String(error)));
  await gp2.goto(`${gbase}/?page=cols`);
  await gp2.locator(".text-words", { hasText: "M" }).first().waitFor({ timeout: 20_000 });
  await gp2.getByRole("button", { name: "Fit all cards" }).click();
  await gp2.waitForTimeout(800);
  const leftBox = (await gp2.locator(".text-words", { hasText: /^\s*L\s*$/ }).boundingBox())!;
  const midBox = (await gp2.locator(".text-words", { hasText: /^\s*M\s*$/ }).boundingBox())!;
  await gp2.mouse.click(leftBox.x + leftBox.width / 2, leftBox.y + 6);
  await gp2.waitForTimeout(600);
  await gp2.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 6);
  await gp2.mouse.down();
  await gp2.mouse.move(midBox.x + 40, midBox.y + 30, { steps: 12 });
  await gp2.mouse.up();
  check("the user's drag snaps to the grid and may overlap; the card is marked user-placed", await until(() => gridCard("cols", "left").placed === "user", 5000) && (gridCard("cols", "left").x - 12) % 120 === 0 && gridCard("cols", "left").y % 8 === 0, JSON.stringify(gridCard("cols", "left")));
  const userCheck = gt("check");
  check("check lists the user's overlap apart, not as a defect", userCheck.stdout.includes("placed by the user, not defects") && (userCheck.stdout.includes("left and mid overlap") || userCheck.stdout.includes("mid and left overlap")), userCheck.stdout.split("\n").filter((l) => l.includes("overlap")).join(" | "));
  await gp2.close();
  const freeBoard = join(dir, "free-board");
  spawnSync(TABULA, ["new", freeBoard, "--title", "Free"], { encoding: "utf8" });
  const freeJson = JSON.parse(readFileSync(join(freeBoard, "board.json"), "utf8")) as Record<string, unknown>;
  delete freeJson.grid;
  writeFileSync(join(freeBoard, "board.json"), JSON.stringify(freeJson));
  const ft = (...args: string[]) => spawnSync(TABULA, [...args, "--board", freeBoard], { encoding: "utf8", env: { ...process.env, TABULA_PYTHON: PYTHON } });
  ft("serve");
  writeFileSync(join(dir, "free-plan.json"), JSON.stringify({ pages: [{ id: "f", title: "Free", cards: [
    { id: "p", text: "p", x: 0, y: 50, w: 300, h: 100, fixed: true },
    { id: "q", text: "q", x: 324, y: 54, w: 300, h: 100, fixed: true },
    { id: "r", text: "r", x: 702, y: 50, w: 300, h: 100, fixed: true },
    { id: "far", text: "far", x: 3000, y: 2000, w: 300, h: 100, fixed: true },
    { id: "zone", section: true, title: "Zone", x: 0, y: 300, w: 400, h: 300 },
    { id: "half", text: "half in", x: 300, y: 400, w: 300, h: 100, fixed: true },
  ] }] }));
  ft("apply", join(dir, "free-plan.json"));
  const freeCheck = ft("check").stdout;
  const count = (kind: string) => freeCheck.split("\n").filter((l) => l.startsWith(kind)).length;
  check("check reports a near miss, an uneven gap, a card across a section and one off-screen line per page", count("near-miss") >= 1 && freeCheck.includes("q and r are 78 apart") && count("crosses-section") === 1 && count("off-screen") === 1, freeCheck.split("\n").filter((l) => /^(near-miss|gap|crosses|off-screen)/.test(l)).join(" | "));
  const migrated = JSON.parse(ft("migrate-grid").stdout) as { moved: number; unplaced: string[] };
  const afterMigrate = ft("check").stdout;
  check("migrate-grid puts the board on the grid and reports what it could not place", migrated.moved > 0 && !afterMigrate.includes("off-grid") && !afterMigrate.includes("near-miss") && (JSON.parse(readFileSync(join(freeBoard, "board.json"), "utf8")) as { grid?: unknown }).grid !== undefined, `${JSON.stringify(migrated)} ${afterMigrate.split("\n").filter((l) => /off-grid|near-miss/.test(l)).join(" | ")}`);
  ft("stop");
  gt("stop");
  }
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  check("the browser run finished", false, (error as Error).message.split("\n").slice(0, 6).join(" | "));
} finally {
  await browser.close();
  watcher.kill();
  const stopped = spawnSync(TABULA, ["stop", "--board", board], { encoding: "utf8" });
  check("tabula stop stops the server", stopped.status === 0 && stopped.stdout.includes("stopped"), stopped.stdout.trim());
  if (!failures) rmSync(dir, { recursive: true, force: true });
  else process.stdout.write(`board kept for a look: ${board}\n`);
}
process.exit(failures ? 1 : 0);
