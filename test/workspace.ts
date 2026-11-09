/**
 * The workspace check: a workspace with a project and boards, made through the CLI and the home page, driven in
 * headless Chromium. Run with `bun test/workspace.ts`; one line per check, exit 1 on any failure.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const TABULA = fileURLToPath(new URL("../bin/tabula", import.meta.url));
const root = join(mkdtempSync(join(tmpdir(), "tabula-ws-")), "work");
let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  process.stdout.write(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}\n`);
}

function tabula(args: string[], cwd = root): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(TABULA, args, { encoding: "utf8", cwd });
}

function ok(args: string[], cwd = root): string {
  const run = tabula(args, cwd);
  if (run.status !== 0) throw new Error(`tabula ${args.join(" ")} failed: ${run.stderr}`);
  return run.stdout;
}

const made = spawnSync(TABULA, ["init", root, "--title", "Lab"], { encoding: "utf8" });
check("tabula init makes a workspace", made.status === 0 && existsSync(join(root, "tabula.json")), made.stderr.trim());
ok(["serve"]);
const port = (JSON.parse(readFileSync(join(root, ".tabula", "server.json"), "utf8")) as { port: number }).port;
const origin = `http://127.0.0.1:${port}`;
const project = JSON.parse(ok(["project", "create", "NEB bands"])) as { slug: string };
check("a project is a folder with project.json", project.slug === "neb-bands" && existsSync(join(root, "boards", "neb-bands", "project.json")));
const inProject = JSON.parse(ok(["new", "--title", "CO2 hop", "--into", "neb-bands"])) as { token: string; project: string };
const loose = JSON.parse(ok(["new", "--title", "Loose board"])) as { token: string; project: string | null };
check("tabula new makes boards in and out of a project", inProject.project === "neb-bands" && loose.project === null);
const looseDir = join(root, "boards", "loose-board");
ok(["page", "add", "one", "--title", "One"], looseDir);
ok(["page", "add", "two", "--title", "Two"], looseDir);
const refused = tabula(["new", "--title", "x", "--into", "nope"]);
check("a board into a missing project is refused by name", refused.status === 2 && refused.stderr.includes("no project nope"), refused.stderr.trim().split("\n")[0]);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(String(error)));
try {
  await page.goto(`${origin}/`);
  await page.locator(".listing-row", { hasText: "NEB bands" }).waitFor({ timeout: 15_000 });
  check("the home page lists the project and the loose board", (await page.locator(".listing-row", { hasText: "Loose board" }).count()) === 1 && (await page.locator(".listing-row", { hasText: "CO2 hop" }).count()) === 0);
  await page.locator(".listing-row", { hasText: "NEB bands" }).click();
  await page.locator(".listing-row", { hasText: "CO2 hop" }).waitFor({ timeout: 10_000 });
  check("opening a project lists its boards", page.url().includes("project=neb-bands"));
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("New board title").fill("Second hop");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/[0-9a-f]{8}\/$/, { timeout: 15_000 });
  check("New board on the home page makes it in the open project and opens it", existsSync(join(root, "boards", "neb-bands", "second-hop", "board.json")));
  await page.goto(`${origin}/`);
  await page.locator(".listing-row", { hasText: "Loose board" }).hover();
  await page.locator(".listing-row", { hasText: "Loose board" }).getByRole("button", { name: "Move to a project" }).click();
  await page.getByRole("menuitem", { name: "NEB bands" }).click();
  await page.waitForTimeout(800);
  check("Move puts a board into a project, keeping its token", existsSync(join(root, "boards", "neb-bands", "loose-board", "board.json")) && (JSON.parse(readFileSync(join(root, "boards", "neb-bands", "loose-board", "board.json"), "utf8")) as { token: string }).token === loose.token);
  await page.locator(".listing-row", { hasText: "NEB bands" }).click();
  await page.locator(".listing-row", { hasText: "CO2 hop" }).hover();
  await page.locator(".listing-row", { hasText: "CO2 hop" }).getByRole("button", { name: "Archive" }).click();
  await page.waitForTimeout(800);
  check("Archive hides a board from the list", (await page.locator(".listing-row", { hasText: "CO2 hop" }).count()) === 0 && (JSON.parse(readFileSync(join(root, "boards", "neb-bands", "co2-hop", "board.json"), "utf8")) as { archived?: boolean }).archived === true);

  await page.goto(`${origin}/${loose.token}/`);
  await page.locator(".rail-row", { hasText: "Two" }).waitFor({ timeout: 15_000 });
  await page.locator(".rail-row-wrap", { hasText: "Two" }).hover();
  await page.getByRole("button", { name: "Delete page Two" }).click();
  await page.getByRole("button", { name: "Delete the page" }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll(".rail-row")].some((r) => r.textContent?.includes("Two")), null, { timeout: 10_000 });
  const boardFile = JSON.parse(readFileSync(join(root, "boards", "neb-bands", "loose-board", "board.json"), "utf8")) as { pages: string[] };
  const trash = join(root, "boards", "neb-bands", "loose-board", ".tabula", "trash");
  check("deleting a page in the panel takes it off the board and keeps it in the trash", !boardFile.pages.includes("two") && existsSync(trash) && readdirSync(trash).some((n) => n.startsWith("two-")), boardFile.pages.join(","));
  const viaCli = tabula(["page", "rm", "one"], join(root, "boards", "neb-bands", "loose-board"));
  check("tabula page rm deletes a page too", viaCli.status === 0 && !(JSON.parse(readFileSync(join(root, "boards", "neb-bands", "loose-board", "board.json"), "utf8")) as { pages: string[] }).pages.includes("one"), viaCli.stderr.trim());
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  check("the browser run finished", false, (error as Error).message.split("\n")[0]);
} finally {
  await browser.close();
  const stopped = tabula(["stop"]);
  check("tabula stop stops the workspace server", stopped.status === 0, stopped.stdout.trim());
  if (!failures) rmSync(join(root, ".."), { recursive: true, force: true });
  else process.stdout.write(`workspace kept for a look: ${root}\n`);
}
process.exit(failures ? 1 : 0);
