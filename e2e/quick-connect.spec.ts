import { test, expect } from "@playwright/test";
import { gotoDemo, runPaletteAction } from "./helpers";

// Spec 6 — the quick-connect dialog opens and validates its input.
test.describe("quick connect", () => {
  test("opens and gates Connect on a valid user@host", async ({ page }) => {
    await gotoDemo(page);

    await runPaletteAction(page, "Quick connect");
    const dialog = page.getByRole("dialog", { name: "Quick connect" });
    await expect(dialog).toBeVisible();

    const input = dialog.getByLabel("Quick connect");
    const connect = dialog.getByRole("button", { name: "Connect" });

    // Empty / invalid input: Connect stays disabled.
    await expect(connect).toBeDisabled();
    await input.fill("missing-user-host");
    await expect(connect).toBeDisabled();
    // The validation hint surfaces for a host without a username.
    await expect(dialog.getByText("Enter a username, e.g. user@host.")).toBeVisible();

    // A well-formed target enables Connect.
    await input.fill("root@prod.example.com");
    await expect(connect).toBeEnabled();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});
