import { test, expect } from "@playwright/test";
import { gotoDemo, runPaletteAction } from "./helpers";

// Spec 5 — code-split views render through their lazy/Suspense boundary.
// Each of these is a separate JS chunk loaded on first open; this only works in a
// real browser (jsdom can't resolve dynamic import() chunks from dist/).
const VIEWS: { action: string; heading: string }[] = [
  { action: "Go to mounted drives", heading: "Mounted Drives" },
  { action: "Go to snippets", heading: "Snippets" },
  { action: "Go to audit log", heading: "Audit Log" },
  { action: "Go to network tools", heading: "Network tools" },
];

test.describe("lazy views", () => {
  for (const { action, heading } of VIEWS) {
    test(`opens ${heading}`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));

      await gotoDemo(page);
      await runPaletteAction(page, action);

      await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
      expect(pageErrors, `errors opening ${heading}: ${pageErrors.join(" | ")}`).toEqual([]);
    });
  }
});
