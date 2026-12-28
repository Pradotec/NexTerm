import { test, expect } from "@playwright/test";
import { gotoDemo, runPaletteAction } from "./helpers";

// Spec 4 — the session editor creates a session that appears in the tree.
test.describe("session editor", () => {
  test("create a new session and see it in the session list", async ({ page }) => {
    await gotoDemo(page);

    await runPaletteAction(page, "New SSH session");
    const dialog = page.getByRole("dialog", { name: "New session" });
    await expect(dialog).toBeVisible();

    const name = `e2e-${Date.now()}`;
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel("Host", { exact: true }).fill("e2e.example.com");
    await dialog.getByLabel("Username", { exact: true }).fill("tester");
    await dialog.getByRole("button", { name: "Create session" }).click();

    // Dialog closes and the new session shows up in the tree (mock persists in-memory).
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("treeitem").filter({ hasText: name })).toBeVisible();
  });

  test("validates a required name before saving", async ({ page }) => {
    await gotoDemo(page);

    await runPaletteAction(page, "New SSH session");
    const dialog = page.getByRole("dialog", { name: "New session" });
    await expect(dialog).toBeVisible();

    // Submit with an empty name: the dialog stays open (validation blocks it).
    await dialog.getByLabel("Host", { exact: true }).fill("no-name.example.com");
    await dialog.getByRole("button", { name: "Create session" }).click();
    await expect(dialog).toBeVisible();
  });
});
