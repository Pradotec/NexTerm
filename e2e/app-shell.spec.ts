import { test, expect } from "@playwright/test";
import { gotoDemo } from "./helpers";

// Spec 1 — the app shell renders against the mock backend.
test.describe("app shell", () => {
  test("renders sidebar, session tree and appearance attributes", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    await gotoDemo(page);

    // The sidebar (navigation) is present in the default Studio layout.
    await expect(page.getByRole("navigation").first()).toBeVisible();

    // Demo data seeded the session tree with multiple hosts.
    const tree = page.getByRole("tree").first();
    await expect(tree).toBeVisible();
    await expect(page.getByRole("treeitem").first()).toBeVisible();
    await expect(page.getByText("web-01").first()).toBeVisible();

    // The appearance engine wrote design/layout/theme onto <html>.
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-theme", /light|dark/);
    await expect(html).toHaveAttribute("data-layout", "studio");
    await expect(html).toHaveAttribute("data-design", /.+/);

    expect(pageErrors, `unexpected page errors: ${pageErrors.join(" | ")}`).toEqual([]);
  });
});
