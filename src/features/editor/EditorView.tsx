import { lazy, Suspense } from "react";
import { Loader2 } from "lucide-react";
import type { Tab } from "@/stores/workspace";

// Monaco is large: load it only when an editor tab is first opened.
const CodeEditor = lazy(() => import("./CodeEditor"));

export function EditorView({ tab, visible }: { tab: Tab; visible: boolean }) {
  if (!tab.file) return null;
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center gap-2 text-fg-2">
          <Loader2 className="size-5 animate-spin text-accent" /> Loading editor…
        </div>
      }
    >
      <CodeEditor tab={tab} file={tab.file} visible={visible} />
    </Suspense>
  );
}
