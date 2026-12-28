import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/misc";
import { TriggersEditor } from "@/features/terminal/TriggersEditor";
import type { OutputTrigger } from "@/types";

/** Controlled host so the editor behaves as it does in the real forms. */
function Host({ initial = [] as OutputTrigger[] }) {
  const [value, setValue] = useState<OutputTrigger[]>(initial);
  return (
    <TooltipProvider>
      <TriggersEditor value={value} onChange={setValue} />
      <output data-testid="count">{value.length}</output>
    </TooltipProvider>
  );
}

describe("TriggersEditor", () => {
  it("adds a row, edits it, and removes it", async () => {
    const user = userEvent.setup();
    render(<Host />);

    expect(screen.getByText("No triggers yet.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add trigger" }));
    expect(screen.getByTestId("count").textContent).toBe("1");
    expect(screen.getAllByTestId("trigger-row")).toHaveLength(1);

    await user.type(screen.getByLabelText("Name"), "Deploy");
    await user.type(screen.getByLabelText("Pattern"), "FAILED");
    expect(screen.getByLabelText("Pattern")).toHaveValue("FAILED");

    await user.click(screen.getByRole("button", { name: "Remove trigger" }));
    expect(screen.getByTestId("count").textContent).toBe("0");
    expect(screen.queryByTestId("trigger-row")).not.toBeInTheDocument();
  });

  it("shows an inline error for an invalid pattern", async () => {
    const user = userEvent.setup();
    render(<Host initial={[{ name: "bad", pattern: "", action: "toast", enabled: true }]} />);

    // "*abc" is an invalid regex ("nothing to repeat") with no userEvent-special chars.
    await user.type(screen.getByLabelText("Pattern"), "*abc");
    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid/i);
  });
});
