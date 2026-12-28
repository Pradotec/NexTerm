import { expect, type Page } from "@playwright/test";

/** Placeholder of the command-palette search input (en locale). */
const PALETTE_PLACEHOLDER = "Search sessions, folders, actions…";

/**
 * Load the app in demo mode and wait until the populated shell is interactive.
 * `?demo` seeds the mock backend with demo folders/sessions so the sidebar tree
 * is non-empty and views have data to render.
 */
export async function gotoDemo(page: Page) {
  await page.goto("/?demo");
  // The sidebar nav is part of every layout's shell; its presence means React
  // has mounted and settings have loaded (appearance is applied).
  await expect(page.getByRole("navigation").first()).toBeVisible();
  // Demo sessions populate the tree — wait for at least one to confirm seeding.
  await expect(page.getByRole("treeitem").first()).toBeVisible();
}

/** Open the command palette with its global shortcut and return the input locator. */
export async function openPalette(page: Page) {
  await page.keyboard.press("Control+Shift+P");
  const input = page.getByPlaceholder(PALETTE_PLACEHOLDER);
  await expect(input).toBeVisible();
  return input;
}

/**
 * Open the palette, filter to an action by its visible label, and invoke it.
 * cmdk renders each row with role="option".
 */
export async function runPaletteAction(page: Page, label: string) {
  const input = await openPalette(page);
  await input.fill(label);
  const option = page.getByRole("option").filter({ hasText: label }).first();
  await expect(option).toBeVisible();
  await option.click();
  // The palette closes on select; make sure it's gone before the caller continues.
  await expect(input).toBeHidden();
}
