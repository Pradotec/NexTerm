import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Clock, Copy, Keyboard, ListOrdered, Plus, Save, SquareTerminal, Trash2, Workflow } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/ipc";
import { toAppError } from "@/lib/errors";
import { qk, useMacros } from "@/hooks/useData";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { EmptyState, Kbd } from "@/components/ui/misc";
import { Card, PageHeader } from "@/components/ui/page";
import { confirmDialog } from "@/components/ui/prompt";
import { cn, shortcutLabel } from "@/lib/utils";
import { t, useT } from "@/lib/i18n";
import { SHORTCUTS, keysFor, type ShortcutId } from "@/lib/shortcuts";
import { ExecRunner } from "@/features/multi-exec/ExecRunner";
import type { Macro, MacroInput, MacroStep, StepCondition } from "@/types";

const PROTOCOLS = [
  { value: "ssh", label: "SSH" },
  { value: "local", label: "Local" },
  { value: "telnet", label: "Telnet" },
  { value: "rlogin", label: "Rlogin" },
  { value: "serial", label: "Serial" },
];

const blank = (): MacroInput => ({ name: "", description: "", shortcut: null, protocols: ["ssh"], steps: [{ kind: "command", value: "" }] });

/** Validates a macro the same way the backend does, for instant feedback. */
export function validateMacro(m: MacroInput, others: Macro[], id: string | null): string | null {
  if (!m.name.trim()) return t("macro.errName");
  if (!m.steps.length) return t("macro.errNoSteps");
  if (m.steps.length > 200) return t("macro.errMaxSteps");
  for (const [i, s] of m.steps.entries()) {
    if (s.kind === "command" && !s.value.trim()) return t("macro.errStepEmpty", { n: i + 1 });
    if (s.kind === "delay") {
      const n = Number(s.value);
      if (!Number.isInteger(n) || n < 0 || n > 600_000) return t("macro.errDelay", { n: i + 1 });
    }
  }
  if (m.shortcut) {
    if (!/^(Ctrl\+)?(Alt\+)?(Shift\+)?[A-Z0-9]$/.test(m.shortcut) || !/Ctrl|Alt/.test(m.shortcut))
      return t("macro.errShortcut");
    if ((Object.keys(SHORTCUTS) as ShortcutId[]).some((id) => keysFor(id).toLowerCase() === m.shortcut!.toLowerCase()))
      return t("macro.errShortcutUsed", { sc: m.shortcut });
    const clash = others.find((o) => o.id !== id && o.shortcut === m.shortcut);
    if (clash) return t("macro.errShortcutClash", { sc: m.shortcut, name: clash.name });
  }
  return null;
}

function ShortcutInput({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const tr = useT();
  const [recording, setRecording] = useState(false);
  return (
    <div className="flex gap-2">
      <button
        type="button"
        className={cn("flex h-8 flex-1 items-center rounded-md border border-border bg-bg px-2 text-left", recording && "border-accent")}
        onClick={() => setRecording(true)}
        onBlur={() => setRecording(false)}
        onKeyDown={(e) => {
          if (!recording) return;
          e.preventDefault();
          if (e.key === "Escape") return setRecording(false);
          if (e.key === "Backspace") {
            onChange(null);
            return setRecording(false);
          }
          if (!/^[a-z0-9]$/i.test(e.key)) return;
          const parts = [e.ctrlKey || e.metaKey ? "Ctrl" : null, e.altKey ? "Alt" : null, e.shiftKey ? "Shift" : null, e.key.toUpperCase()].filter(Boolean);
          onChange(parts.join("+"));
          setRecording(false);
        }}
      >
        {recording ? (
          <span className="text-accent">{tr("macro.pressKeys")}</span>
        ) : value ? (
          <Kbd>{shortcutLabel(value)}</Kbd>
        ) : (
          <span className="text-muted">{tr("macro.none")}</span>
        )}
      </button>
    </div>
  );
}

export function MacrosView() {
  const tr = useT();
  const macros = useMacros();
  const qc = useQueryClient();
  const list = useMemo(() => macros.data ?? [], [macros.data]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<MacroInput>(blank());
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (selectedId === null && list.length && !dirty) {
      const m = list[0];
      setSelectedId(m.id);
      setForm({ name: m.name, description: m.description, shortcut: m.shortcut, protocols: m.protocols, steps: m.steps });
    }
  }, [list, selectedId, dirty]);

  const select = async (m: Macro | null) => {
    if (
      dirty &&
      !(await confirmDialog({
        title: tr("macro.discardTitle"),
        message: tr("macro.discardBody"),
        confirmLabel: tr("macro.discard"),
        danger: true,
      }))
    )
      return;
    setSelectedId(m?.id ?? "new");
    setForm(m ? { name: m.name, description: m.description, shortcut: m.shortcut, protocols: m.protocols, steps: m.steps } : blank());
    setDirty(false);
  };

  const update = (patch: Partial<MacroInput>) => {
    setForm((f) => ({ ...f, ...patch }));
    setDirty(true);
  };
  const setStep = (i: number, patch: Partial<MacroStep>) => update({ steps: form.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const moveStep = (i: number, d: -1 | 1) => {
    const steps = [...form.steps];
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    [steps[i], steps[j]] = [steps[j], steps[i]];
    update({ steps });
  };

  const editingId = selectedId && selectedId !== "new" ? selectedId : null;
  const error = validateMacro(form, list, editingId);

  const save = async () => {
    if (error) return toast.error(error);
    try {
      const m = await api.saveMacro(editingId, { ...form, description: form.description?.trim() || null });
      await qc.invalidateQueries({ queryKey: qk.macros });
      setSelectedId(m.id);
      setDirty(false);
      toast.success(tr("macro.savedToast"));
    } catch (e) {
      toast.error(toAppError(e).message);
    }
  };

  const remove = async () => {
    if (!editingId) return;
    if (
      !(await confirmDialog({
        title: tr("macro.deleteTitle", { name: form.name }),
        message: tr("macro.deleteBody"),
        confirmLabel: tr("macro.delete"),
        danger: true,
      }))
    )
      return;
    await api.deleteMacro(editingId).catch((e) => toast.error(toAppError(e).message));
    await qc.invalidateQueries({ queryKey: qk.macros });
    setSelectedId(null);
    setDirty(false);
  };

  const duplicate = () => {
    setSelectedId("new");
    setForm({ ...form, name: tr("macro.copySuffix", { name: form.name }), shortcut: null });
    setDirty(true);
  };

  const runnable = !dirty && !!editingId && !error;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<Workflow />}
        title={tr("macro.title")}
        description={tr("macro.subtitle")}
        actions={
          <Button onClick={() => select(null)}>
            <Plus /> {tr("macro.new")}
          </Button>
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-[260px_1fr] gap-4 p-6">
        <Card className="min-h-0 overflow-y-auto py-1">
          {list.length === 0 && selectedId !== "new" ? (
            <EmptyState icon={<Workflow />} title={tr("macro.emptyTitle")}>
              {tr("macro.emptyBody")}
            </EmptyState>
          ) : (
            <ul>
              {selectedId === "new" && (
                <li className="mx-1 rounded bg-selected px-3 py-2 text-fg">{form.name || tr("macro.newMacro")}</li>
              )}
              {list.map((m) => (
                <li key={m.id}>
                  <button
                    className={cn("mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded px-3 py-2 text-left hover:bg-hover", m.id === selectedId && "bg-selected")}
                    onClick={() => select(m)}
                  >
                    <ListOrdered className="size-4 shrink-0 text-fg-2" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-fg">{m.name}</span>
                      <span className="block text-[0.75rem] text-muted">
                        {tr("macro.steps", { count: m.steps.length })} · {m.protocols.join(", ")}
                      </span>
                    </span>
                    {m.shortcut && <Kbd>{shortcutLabel(m.shortcut)}</Kbd>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {selectedId === null && list.length === 0 ? (
          <Card className="flex items-center justify-center">
            <EmptyState
              icon={<Workflow />}
              title={tr("macro.firstTitle")}
              action={<Button onClick={() => select(null)}>{tr("macro.newMacro")}</Button>}
            >
              {tr("macro.firstBody")}
            </EmptyState>
          </Card>
        ) : (
          <div className="grid min-h-0 grid-rows-[auto_1fr] gap-4">
            <Card className="space-y-3 p-4">
              <div className="grid grid-cols-[1fr_1fr_200px] gap-3">
                <Field label={tr("macro.name")} htmlFor="m-name">
                  <Input
                    id="m-name"
                    value={form.name}
                    onChange={(e) => update({ name: e.target.value })}
                    placeholder={tr("macro.namePlaceholder")}
                  />
                </Field>
                <Field label={tr("macro.description")} htmlFor="m-desc">
                  <Input id="m-desc" value={form.description ?? ""} onChange={(e) => update({ description: e.target.value })} />
                </Field>
                <Field label={tr("macro.shortcut")} htmlFor="m-sc">
                  <ShortcutInput value={form.shortcut} onChange={(v) => update({ shortcut: v })} />
                </Field>
              </div>
              <div className="flex items-center gap-3 text-fg-2">
                <span className="text-[0.82rem]">{tr("macro.sessionTypes")}</span>
                {PROTOCOLS.map((p) => (
                  <label key={p.value} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      className="accent-[var(--color-accent)]"
                      checked={form.protocols.includes(p.value)}
                      onChange={(e) => update({ protocols: e.target.checked ? [...form.protocols, p.value] : form.protocols.filter((x) => x !== p.value) })}
                    />
                    {p.value === "local" ? tr("macro.protoLocal") : p.label}
                  </label>
                ))}
              </div>
              <div className="space-y-1.5" data-testid="macro-steps">
                {form.steps.map((s, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-6 text-right font-mono text-[0.78rem] text-muted">{i + 1}</span>
                    <Select className="w-[120px]" aria-label={tr("macro.stepTypeAria", { n: i + 1 })} value={s.kind} onChange={(e) => setStep(i, { kind: e.target.value as MacroStep["kind"], value: e.target.value === "delay" ? "1000" : "", condition: "always" })}>
                      <option value="command">{tr("macro.kindCommand")}</option>
                      <option value="delay">{tr("macro.kindDelay")}</option>
                    </Select>
                    {s.kind === "command" ? (
                      <Select
                        className="w-[150px]"
                        aria-label={tr("macro.stepConditionAria", { n: i + 1 })}
                        value={s.condition ?? "always"}
                        onChange={(e) => setStep(i, { condition: e.target.value as StepCondition })}
                      >
                        <option value="always">{tr("macro.condAlways")}</option>
                        <option value="if_succeeded">{tr("macro.condIfOk")}</option>
                        <option value="if_failed">{tr("macro.condIfFailed")}</option>
                      </Select>
                    ) : (
                      <span className="w-[150px]" />
                    )}
                    <div className="relative flex-1">
                      {s.kind === "delay" ? <Clock className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted" /> : <SquareTerminal className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted" />}
                      <Input
                        aria-label={tr("macro.stepAria", { n: i + 1 })}
                        className="pl-7 font-mono"
                        type={s.kind === "delay" ? "number" : "text"}
                        value={s.value}
                        onChange={(e) => setStep(i, { value: e.target.value })}
                        placeholder={s.kind === "delay" ? "1000" : tr("macro.commandPlaceholder")}
                      />
                    </div>
                    <Button size="icon" variant="ghost" aria-label={tr("macro.moveUp")} onClick={() => moveStep(i, -1)} disabled={i === 0}>
                      <ArrowUp />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={tr("macro.moveDown")} onClick={() => moveStep(i, 1)} disabled={i === form.steps.length - 1}>
                      <ArrowDown />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={tr("macro.removeStep", { n: i + 1 })} onClick={() => update({ steps: form.steps.filter((_, j) => j !== i) })}>
                      <Trash2 />
                    </Button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => update({ steps: [...form.steps, { kind: "command", value: "" }] })}>
                  <Plus /> {tr("macro.addCommand")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => update({ steps: [...form.steps, { kind: "delay", value: "1000" }] })}>
                  <Clock /> {tr("macro.addWait")}
                </Button>
                <span className={cn("ml-auto text-[0.82rem]", error ? "text-warning" : "text-muted")}>
                  {error ?? (dirty ? tr("macro.unsaved") : tr("macro.saved"))}
                </span>
                {editingId && (
                  <>
                    <Button size="sm" variant="ghost" onClick={duplicate}>
                      <Copy /> {tr("macro.duplicate")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={remove}>
                      <Trash2 /> {tr("macro.delete")}
                    </Button>
                  </>
                )}
                <Button size="sm" onClick={save} disabled={!!error || !dirty}>
                  <Save /> {tr("macro.save")}
                </Button>
              </div>
            </Card>
            <div className="relative min-h-[320px]">
              {!runnable && (
                <div className="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-bg/70 text-fg-2 backdrop-blur-[1px]">
                  <Keyboard className="mr-2 size-4" /> {tr("macro.runHint")}
                </div>
              )}
              <ExecRunner steps={form.steps} label={form.name} source="macro" onRan={(n, mode) => mode === "terminals" && api.logMacroRun(form.name, n).catch(() => {})} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
