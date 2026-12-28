import { test, expect } from "@playwright/test";
import { gotoDemo, runPaletteAction } from "./helpers";

// Spec 3 — Settings: switching design/layout updates <html>, language swaps labels.
test.describe("settings", () => {
  test.beforeEach(async ({ page }) => {
    await gotoDemo(page);
    await runPaletteAction(page, "Open settings");
    await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  });

  test("switching a Design updates data-design on the root", async ({ page }) => {
    const html = page.locator("html");
    await page.getByRole("radio", { name: "Design Midnight" }).click();
    await expect(html).toHaveAttribute("data-design", "midnight");
    // Switch to another design to prove it is live, not a one-off.
    await page.getByRole("radio", { name: "Design Forest" }).click();
    await expect(html).toHaveAttribute("data-design", "forest");
  });

  test("switching a Layout updates data-layout on the root", async ({ page }) => {
    const html = page.locator("html");
    await page.getByRole("radio", { name: "Layout Classic" }).click();
    await expect(html).toHaveAttribute("data-layout", "classic");
    await page.getByRole("radio", { name: "Layout Focus" }).click();
    await expect(html).toHaveAttribute("data-layout", "focus");
  });

  test("toggling language en/fr swaps a UI label", async ({ page }) => {
    const lang = page.getByLabel("appearance.language");
    await lang.selectOption("fr");
    // The Settings heading is localized: "Settings" -> "Paramètres".
    await expect(page.getByRole("heading", { name: "Paramètres", level: 1 })).toBeVisible();
    await lang.selectOption("en");
    await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  });
});
