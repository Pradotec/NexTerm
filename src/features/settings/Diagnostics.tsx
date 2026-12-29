import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/ipc";
import { errorMessage } from "@/lib/errors";
import { writeClipboard } from "@/lib/clipboard";
import { useT } from "@/lib/i18n";

/** Row matching the Settings layout: a label + hint on the left, control on the right. */
function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-6 border-b border-border/60 py-3 last:border-0">
      <div className="flex-1">
        <div className="text-fg">{label}</div>
        {hint && <div className="text-[0.82rem] text-muted">{hint}</div>}
      </div>
      <div className="flex shrink-0 justify-end">{children}</div>
    </div>
  );
}

/**
 * Diagnostics & logs: copy a diagnostics bundle for a bug report, reveal the log
 * folders, and view the tail of the app's runtime log. The log viewer is lazy —
 * it fetches only when opened — and the displayed size is capped by the backend.
 */
export function DiagnosticsSettings() {
  const t = useT();
  const [log, setLog] = useState<{ name: string | null; content: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [copying, setCopying] = useState(false);

  const loadLog = async () => {
    setLoading(true);
    try {
      setLog(await api.readAppLog());
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const copyDiagnostics = async () => {
    setCopying(true);
    try {
      const text = await api.copyDiagnostics();
      await writeClipboard(text);
      toast.success(t("settings.diagnostics.copied"));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setCopying(false);
    }
  };

  return (
    <>
      <p className="pb-1 text-[0.82rem] text-muted">{t("settings.diagnostics.intro")}</p>
      <Row label={t("settings.diagnostics.copy")} hint={t("settings.diagnostics.copyHint")}>
        <Button variant="default" size="sm" disabled={copying} onClick={copyDiagnostics}>
          {t("settings.diagnostics.copy")}
        </Button>
      </Row>
      <Row label={t("settings.diagnostics.openAppLogs")} hint={t("settings.diagnostics.openAppLogsHint")}>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => api.openAppLogsFolder().catch((e) => toast.error(errorMessage(e)))}
        >
          {t("settings.diagnostics.open")}
        </Button>
      </Row>
      <Row label={t("settings.diagnostics.openSessionLogs")} hint={t("settings.diagnostics.openSessionLogsHint")}>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => api.openLogsFolder().catch((e) => toast.error(errorMessage(e)))}
        >
          {t("settings.diagnostics.open")}
        </Button>
      </Row>

      <h3 className="mt-5 text-[0.95rem] font-semibold text-fg">{t("settings.diagnostics.logViewer")}</h3>
      {log === null ? (
        <div className="py-3">
          <Button variant="secondary" size="sm" disabled={loading} onClick={loadLog}>
            {loading ? t("common.loading") : t("settings.diagnostics.showLog")}
          </Button>
        </div>
      ) : (
        <div className="pt-2">
          <div className="mb-2 flex items-center gap-2">
            <Button variant="secondary" size="sm" disabled={loading} onClick={loadLog}>
              {t("settings.diagnostics.refresh")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!log.content}
              onClick={() =>
                writeClipboard(log.content)
                  .then(() => toast.success(t("settings.diagnostics.logCopied")))
                  .catch((e) => toast.error(errorMessage(e)))
              }
            >
              {t("settings.diagnostics.copyLog")}
            </Button>
            {log.name && <span className="truncate font-mono text-[0.78rem] text-muted">{log.name}</span>}
          </div>
          <pre
            data-selectable
            aria-label={t("settings.diagnostics.logViewer")}
            className="max-h-80 overflow-auto rounded-md border border-border/60 bg-bg p-3 font-mono text-[0.78rem] leading-relaxed text-fg-2 whitespace-pre-wrap break-all"
          >
            {log.content || t("settings.diagnostics.empty")}
          </pre>
        </div>
      )}
    </>
  );
}
