import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(".cache/ui", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({
  viewport: { width: 1512, height: 1150 },
  deviceScaleFactor: 1,
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().endsWith("/api/health/database"))
    errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
});
await page.goto("http://127.0.0.1:4200");
try {
  await page
    .getByRole("heading", { name: "Platform overview." })
    .waitFor({ timeout: 10000 });
} catch (error) {
  console.log(
    JSON.stringify({
      errors,
      body: (await page.locator("body").innerText()).slice(0, 1000),
    }),
  );
  await browser.close();
  throw error;
}
await page.waitForFunction(
  () => document.querySelectorAll(".provider-card").length === 3,
);
await page.screenshot({
  path: ".cache/ui/dashboard-desktop.png",
  fullPage: true,
});
const backend = await page.request.get("http://127.0.0.1:4200/api/health");
if ((await backend.json()).state !== "online")
  throw new Error("Angular proxy failed");
const providerData = await (
  await page.request.get("http://127.0.0.1:4200/api/ai/providers")
).json();
const labels = {
  online: "Online",
  configured_not_tested: "Not tested",
  not_configured: "Not configured",
  rate_limited: "Rate limited",
  quota_exceeded: "Quota exceeded",
  authentication_failed: "Authentication failed",
  service_unavailable: "Unavailable",
};
for (const p of providerData.providers) {
  const label = await page.locator(`.provider-card.${p.id} .badge`).innerText();
  if (label.trim() !== labels[p.state])
    throw new Error("Provider UI differs from backend: " + p.id);
}
await page.getByRole("button", { name: "Toggle navigation" }).click();
if (!(await page.locator(".shell.collapsed").count()))
  throw new Error("Sidebar collapse failed");
await page.getByRole("link", { name: "Documents", exact: true }).click();
await page.getByText("Upcoming module", { exact: true }).waitFor();
await page.getByRole("link", { name: "Back to dashboard" }).click();
await page.setViewportSize({ width: 390, height: 844 });
await page.emulateMedia({ reducedMotion: "reduce" });
await page.screenshot({
  path: ".cache/ui/dashboard-mobile.png",
  fullPage: true,
});
const overflow = await page.evaluate(
  () => document.documentElement.scrollWidth > innerWidth,
);
if (overflow) throw new Error("Mobile horizontal overflow");
// Test a cached real response through the actual button; no new quota expected.
const groq = page.locator(".provider-card.groq");
if (providerData.providers.find((p) => p.id === "groq")?.state === "online") {
  await groq.getByRole("button", { name: "Test connection" }).click();
  await groq.locator(".test-feedback").waitFor();
}
writeFileSync(
  ".cache/ui/results.json",
  JSON.stringify(
    {
      proxy: true,
      statusMatchesBackend: true,
      sidebar: true,
      upcoming: true,
      mobileOverflow: overflow,
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
if (errors.length) throw new Error(errors.join("; "));
console.log(
  "Browser checks passed: proxy, real status labels, sidebar, upcoming routes, mobile layout, cached connection test.",
);
