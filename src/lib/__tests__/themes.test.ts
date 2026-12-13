import { describe, expect, it } from "vitest";
import { DESIGNS, designById, designVariables, resolveDesign } from "@/lib/themes";

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe("designs", () => {
  it("offers seven designs with unique ids and six accents each", () => {
    expect(DESIGNS).toHaveLength(7);
    expect(new Set(DESIGNS.map((d) => d.id)).size).toBe(7);
    for (const d of DESIGNS) expect(d.accents).toHaveLength(6);
  });

  it.each(DESIGNS.map((d) => [d.name, d] as const))("%s keeps text readable", (_, d) => {
    expect(contrast(d.ui.text, d.ui.bg)).toBeGreaterThanOrEqual(7);
    expect(contrast(d.ui.text2, d.ui.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.ui.muted, d.ui.bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(d.terminal.foreground, d.ui.bg)).toBeGreaterThanOrEqual(7);
    // Every ANSI colour except "black" must stand out from the terminal background.
    d.terminal.ansi.forEach((c, i) => {
      if (i !== 0) expect(contrast(c, d.ui.bg), `${d.id} ansi ${i}`).toBeGreaterThanOrEqual(3);
    });
    expect(contrast(d.accents[0], d.ui.bg)).toBeGreaterThanOrEqual(3);
  });

  it("maps legacy values and follows the system theme", () => {
    expect(designById("dark").id).toBe("nexterm");
    expect(designById("light").id).toBe("paper");
    expect(designById("unknown").id).toBe("nexterm");
    expect(resolveDesign("ember", false, false).id).toBe("ember");
    expect(resolveDesign("ember", true, false).id).toBe("paper");
    expect(resolveDesign("ember", true, true).id).toBe("ember");
    expect(resolveDesign("system", false, true).id).toBe("nexterm");
    expect(resolveDesign("paper", true, true).id).toBe("nexterm");
    expect(designVariables(designById("midnight"))["--nx-bg"]).toBe("#0B0F1A");
  });
});
