import { useEffect } from "react";
import { applyAppearance, useSettings } from "@/stores/settings";
import { useI18n, type LanguageSetting } from "@/lib/i18n";

/**
 * Shared app bootstrap used by BOTH the normal shell and a pop-out window:
 * loads settings, keeps the UI language and appearance in sync, and blocks the
 * webview's default context menu / reload shortcuts (this is a desktop app).
 *
 * Main-shell-only concerns (dock layout, global shortcuts, layout persistence)
 * live in the main shell, not here, so a pop-out window stays minimal.
 *
 * @param language the `appearance.language` setting value.
 */
export function useAppSetup(language: LanguageSetting) {
  useEffect(() => {
    useI18n.getState().setLanguage(language);
  }, [language]);

  useEffect(() => {
    useSettings
      .getState()
      .load()
      .catch(() => useSettings.setState({ loaded: true }));
  }, []);

  // Reapply appearance whenever any setting changes, driven by a store
  // subscription rather than a render-time `values` subscription — so appearance
  // stays in sync without re-rendering the whole shell on every settings change.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyAppearance(useSettings.getState().values, mq.matches);
    apply();
    mq.addEventListener("change", apply);
    const unsub = useSettings.subscribe(apply);
    return () => {
      mq.removeEventListener("change", apply);
      unsub();
    };
  }, []);

  // Block the webview's default context menu & reload shortcuts: this is a desktop app.
  useEffect(() => {
    const onContext = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest("input, textarea, [data-selectable]")) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r" && !e.shiftKey)) {
        if (!(e.target as HTMLElement)?.closest(".xterm")) e.preventDefault();
      }
    };
    window.addEventListener("contextmenu", onContext);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("contextmenu", onContext);
      window.removeEventListener("keydown", onKey);
    };
  }, []);
}
