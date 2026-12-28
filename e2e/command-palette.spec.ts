import { test, expect } from "@playwright/test";
import { gotoDemo, openPalette, runPaletteAction } from "./helpers";

// Spec 2 — the command palette opens and navigates to a view.
test.describe("command palette", () => {
  test("opens with Ctrl+Shift+P and lists actions", async ({ page }) => {
    await gotoDemo(page);
    const input = await openPalette(page);
    // Typing filters the action list.
    await input.fill("Open settings");
    await expect(page.getByRole("option").filter({ hasText: "Open settings" }).first()).toBeVisible();
    // Escape closes it.
    await page.keyboard.press("Escape");
    await expect(input).toBeHidden();
  });

  test("navigates to a view via an action", async ({ page }) => {
    await gotoDemo(page);
    await runPaletteAction(page, "Go to history");
    // The History view is code-split; its heading confirms the chunk mounted.
    await expect(page.getByRole("heading", { name: "History" }).first()).toBeVisible();
  });
});
