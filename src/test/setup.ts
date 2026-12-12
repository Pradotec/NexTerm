import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { createElement } from "react";
import { cleanup } from "@testing-library/react";

afterEach(() => cleanup());

// jsdom lacks these browser APIs used by the UI.
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
if (!window.matchMedia) {
  window.matchMedia = (q: string) =>
    ({
      matches: false,
      media: q,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
}
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};

// Virtualized lists measure their scroll container: give elements a size.
Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });

// jsdom lays everything out at 0×0, so every pointer lands in the resize handles' hit area and
// react-resizable-panels swallows the clicks. Resizing is not under test: use plain handles.
vi.mock("react-resizable-panels", async (orig) => {
  const mod = await orig<typeof import("react-resizable-panels")>();
  return { ...mod, PanelResizeHandle: ({ className }: { className?: string }) => createElement("div", { className }) };
});
