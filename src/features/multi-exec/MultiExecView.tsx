import { useState } from "react";
import { Rows3 } from "lucide-react";
import { PageHeader } from "@/components/ui/page";
import { Textarea } from "@/components/ui/input";
import { useTerminals } from "@/stores/terminals";
import { Badge } from "@/components/ui/misc";
import { ExecRunner } from "./ExecRunner";
import { linesToSteps } from "./targets";

export function MultiExecView() {
  const [text, setText] = useState("uptime\ndf -h /");
  const sync = useTerminals((s) => s.syncInput);
  const steps = linesToSteps(text);
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<Rows3 />}
        title="Multi-execution"
        description="Run the same commands on several servers and compare the results side by side."
        actions={sync ? <Badge color="var(--color-warning)">Synchronized input is ON</Badge> : undefined}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
        <div>
          <label htmlFor="mx-commands" className="mb-1 block text-[0.82rem] font-medium text-fg-2">
            Commands — one per line, run in order on every selected server
          </label>
          <Textarea
            id="mx-commands"
            rows={4}
            spellCheck={false}
            className="font-mono"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="systemctl status nginx --no-pager"
          />
        </div>
        <div className="min-h-0 flex-1">
          <ExecRunner steps={steps} label={steps[0]?.value ?? ""} source="multi_exec" />
        </div>
      </div>
    </div>
  );
}
