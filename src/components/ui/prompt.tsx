import { useEffect, useState } from "react";
import { create } from "zustand";
import { Dialog, DialogBody, DialogContent, DialogFooter } from "./dialog";
import { Button } from "./button";
import { Input, Label } from "./input";
import { useT } from "@/lib/i18n";

type Request =
  | {
      type: "text";
      title: string;
      label: string;
      initial: string;
      placeholder?: string;
      confirmLabel?: string;
      selectStem?: boolean;
      password?: boolean;
      message?: string;
      validate?: (v: string) => string | null;
      resolve: (v: string | null) => void;
    }
  | {
      type: "confirm";
      title: string;
      message: string;
      confirmLabel?: string;
      danger?: boolean;
      resolve: (v: boolean) => void;
    };

const usePrompt = create<{ req: Request | null }>(() => ({ req: null }));

/** In-app text prompt (window.prompt is not reliable inside desktop webviews). */
export function promptText(opts: {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  confirmLabel?: string;
  selectStem?: boolean;
  password?: boolean;
  message?: string;
  validate?: (v: string) => string | null;
}): Promise<string | null> {
  return new Promise((resolve) =>
    usePrompt.setState({ req: { type: "text", initial: "", ...opts, resolve } }),
  );
}

export function confirmDialog(opts: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => usePrompt.setState({ req: { type: "confirm", ...opts, resolve } }));
}

export function PromptHost() {
  const t = useT();
  const req = usePrompt((s) => s.req);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (req?.type === "text") {
      setValue(req.initial);
      setError(null);
    }
  }, [req]);

  const close = (result: string | boolean | null) => {
    if (!req) return;
    usePrompt.setState({ req: null });
    if (req.type === "text") req.resolve(typeof result === "string" ? result : null);
    else req.resolve(result === true);
  };

  if (!req) return null;
  if (req.type === "confirm") {
    return (
      <Dialog open onOpenChange={(o) => !o && close(false)}>
        <DialogContent title={req.title} className="w-[440px]">
          <DialogBody>
            <p className="whitespace-pre-line text-fg-2">{req.message}</p>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => close(false)}>
              {t("prompt.cancel")}
            </Button>
            <Button variant={req.danger ? "danger" : "default"} autoFocus onClick={() => close(true)}>
              {req.confirmLabel ?? t("prompt.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Dialog open onOpenChange={(o) => !o && close(null)}>
      <DialogContent title={req.title} className="w-[440px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const v = req.password ? value : value.trim();
            const err = !v ? t("prompt.required", { label: req.label }) : (req.validate?.(v) ?? null);
            if (err) {
              setError(err);
              return;
            }
            close(v);
          }}
        >
          <DialogBody>
            {req.message && <p className="mb-2 whitespace-pre-line text-[0.85rem] text-fg-2">{req.message}</p>}
            <Label htmlFor="nx-prompt">{req.label}</Label>
            <Input
              id="nx-prompt"
              autoFocus
              type={req.password ? "password" : "text"}
              className="mt-1.5"
              value={value}
              placeholder={req.placeholder}
              onFocus={(e) => {
                if (req.selectStem) {
                  const dot = e.target.value.lastIndexOf(".");
                  e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
                } else e.target.select();
              }}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
            />
            {error && <p className="mt-1.5 text-[0.82rem] text-error">{error}</p>}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => close(null)}>
              {t("prompt.cancel")}
            </Button>
            <Button type="submit">{req.confirmLabel ?? t("prompt.ok")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
