import { chromium } from "playwright";
const browser = await chromium.launch({ executablePath: "/home/li.fuzhi/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell" });
const page = await browser.newPage({ viewport: { width: 1200, height: 1400 } });
await page.goto("file:///tmp/claude-2029/-home-li-fuzhi/ba2859be-a731-4c97-b487-2f87789f1a6e/scratchpad/sc/page.html");
await page.waitForTimeout(8000);
await page.locator("svg.diagram").last().screenshot({ path: "/tmp/claude-2029/-home-li-fuzhi/ba2859be-a731-4c97-b487-2f87789f1a6e/scratchpad/sc/relation-scheme.png" });
await browser.close();
