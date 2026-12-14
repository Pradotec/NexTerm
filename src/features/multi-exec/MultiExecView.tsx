import { useState } from "react";
import { Rows3 } from "lucide-react";
import { PageHeader } from "@/components/ui/page";
import { Textarea } from "@/components/ui/input";
import { useTerminals } from "@/stores/terminals";
import { Badge } from "@/components/ui/misc";
import { useT } from "@/lib/i18n";
import { ExecRunner } from "./ExecRunner";
import { linesToSteps } from "./targets";

export function MultiExecView() {
  const t = useT();
  const [text, setText] = useState("uptime\ndf -h /");
  const sync = useTerminals((s) => s.syncInput);
  const steps = linesToSteps(text);
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<Rows3 />}
        title={t("exec.title")}
        description={t("exec.subtitle")}
        actions={sync ? <Badge color="var(--color-warning)">{t("exec.syncOn")}</Badge> : undefined}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
        <div>
          <label htmlFor="mx-commands" className="mb-1 block text-[0.82rem] font-medium text-fg-2">
            {t("exec.commandsLabel")}
          </label>
          <Textarea
            id="mx-commands"
            rows={4}
            spellCheck={false}
            className="font-mono"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("exec.commandsPlaceholder")}
          />
        </div>
        <div className="min-h-0 flex-1">
          <ExecRunner steps={steps} label={steps[0]?.value ?? ""} source="multi_exec" />
        </div>
      </div>
    </div>
  );
}
