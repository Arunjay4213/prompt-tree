import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import { useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ModelInfo } from "../../shared/api";
import { chooseCombineModel, chooseModel, selectAgentModels, selectModels, toggleModelTicked, useCombineModel, useStore } from "../store";
import { modelName } from "../text";
import { MENU_CONTENT } from "./Menu";
import { ICON, Tip } from "./ui";

// The models in their providers' order, one group per provider.
function byProvider(models: ModelInfo[]): [string, ModelInfo[]][] {
  const groups = new Map<string, ModelInfo[]>();
  for (const m of models) groups.set(m.providerName, [...(groups.get(m.providerName) ?? []), m]);
  return [...groups];
}

const ROW = "flex h-[34px] cursor-pointer items-center gap-2 rounded-cell px-2 text-[13.5px] text-fg outline-none select-none data-[highlighted]:bg-surface";

// The model the next message uses: a ghost button with the model name that opens a menu of the
// available models, grouped by provider, the current one checked. Hidden when the server offers
// one model or none. `className` sets the button's room in its row (it truncates the name).
// several: the composer's and the start box's picker, where more than one model can be ticked (the
// box on a row, or Space). A click on a row's name still picks only that model.
// combine: the Output tab's picker, which picks the model for Combine only and leaves the ticks alone.
// scope "agent": only the models that answer project conversations (the coding agent's).
export function ModelPicker({
  className = "",
  several = false,
  combine = false,
  scope = "all",
}: {
  className?: string;
  several?: boolean;
  combine?: boolean;
  scope?: "all" | "agent";
}) {
  const models = useStore(useShallow(scope === "agent" ? selectAgentModels : selectModels));
  const choice = useStore((s) => s.modelChoice);
  const combineChoice = useCombineModel((s) => s.combine);
  // Whether the pointer went down on a row's box: then the row ticks instead of picking.
  const onBox = useRef(false);
  // Why the person's Claude Code cannot answer (not found, not logged in), shown under the models.
  const claudeNote = useStore((s) => (s.health.kind === "ready" && !combine ? s.health.health.claudeCode : undefined));
  if (models.length < (claudeNote ? 1 : 2) || choice.kind === "none") return null;
  const ticked = choice.kind === "chosen" ? [choice.id] : choice.ids;
  const combineId = combineChoice.kind === "chosen" && models.some((m) => m.id === combineChoice.id) ? combineChoice.id : null;
  const primary = combine && combineId !== null ? combineId : ticked[0]!;
  const current = models.find((m) => m.id === primary);
  const many = several && choice.kind === "several";
  const label = many ? `${ticked.length} models` : modelName(primary);
  const tip = combine
    ? `Model for Combine: ${current ? `${current.providerName} ${current.name}` : modelName(primary)}`
    : many
    ? `The next message goes to each: ${ticked.map(modelName).join(", ")}`
    : current
      ? `Model for the next message: ${current.providerName} ${current.name}`
      : "Model for the next message";

  return (
    <Menu.Root>
      <Tip content={tip}>
        <Menu.Trigger asChild>
          <button
            type="button"
            data-testid="model-picker"
            aria-label={many ? `Models: ${ticked.map(modelName).join(", ")}` : `Model: ${modelName(primary)}`}
            className={`inline-flex h-[30px] min-w-0 shrink items-center gap-1.5 rounded-cell px-2 text-[13px] font-medium text-fg transition-colors duration-150 ease-out-expo hover:bg-surface data-[state=open]:bg-surface ${className}`}
          >
            <span className="min-w-0 truncate">{label}</span>
            <ChevronDown {...ICON} className="shrink-0 text-muted" />
          </button>
        </Menu.Trigger>
      </Tip>
      <Menu.Portal>
        <Menu.Content align="start" sideOffset={6} collisionPadding={8} data-testid="model-menu" className={MENU_CONTENT}>
          {several && <p className="px-2 pt-2 pb-1 text-[12.5px] leading-[1.4] text-muted">Tick several to send the next message to each of them, one card per model.</p>}
          {byProvider(models).map(([provider, items], i) => (
            <Menu.Group key={provider}>
              {(i > 0 || several) && <Menu.Separator className="mx-1 my-1 h-px bg-line-soft" />}
              <Menu.Label className="label-sm px-2 pt-2 pb-1">{provider}</Menu.Label>
              {items[0]?.provider === "claude-code" && (
                <p data-testid="claude-code-note" className="max-w-[260px] px-2 pb-1 text-[12.5px] leading-[1.4] text-pretty text-muted">
                  Your own Claude Code, on your Claude plan. Each answer starts a claude process, so it begins a few seconds later than with an API key.
                </p>
              )}
              {several ? (
                items.map((m) => {
                  const on = ticked.includes(m.id);
                  return (
                    <Menu.Item
                      key={m.id}
                      data-testid={`model-option-${m.id}`}
                      aria-checked={on}
                      role="menuitemcheckbox"
                      className={ROW}
                      onKeyDown={(e) => {
                        if (e.key !== " ") return;
                        e.preventDefault();
                        toggleModelTicked(m.id);
                      }}
                      onSelect={(e) => {
                        if (onBox.current) {
                          onBox.current = false;
                          e.preventDefault(); // the menu stays open for more ticks
                          toggleModelTicked(m.id);
                        } else chooseModel(m.id);
                      }}
                    >
                      <Tip content={on ? "Untick: the next message does not go to this model" : "Tick: the next message also goes to this model"}>
                        <span
                          data-testid={`model-tick-${m.id}`}
                          onPointerDown={() => (onBox.current = true)}
                          onPointerLeave={() => (onBox.current = false)}
                          className="-m-1 flex shrink-0 p-1"
                        >
                          <span aria-hidden className={`check-mark ${on ? "check-mark-fg" : ""}`}>
                            {on && <Check size={12} strokeWidth={2} />}
                          </span>
                        </span>
                      </Tip>
                      <span className="min-w-0 truncate">{m.name}</span>
                    </Menu.Item>
                  );
                })
              ) : (
                <Menu.RadioGroup value={primary} onValueChange={combine ? chooseCombineModel : chooseModel}>
                  {items.map((m) => (
                    <Menu.RadioItem key={m.id} value={m.id} data-testid={`model-option-${m.id}`} className={ROW}>
                      <span className="flex w-4 shrink-0 justify-center">
                        <Menu.ItemIndicator>
                          <Check {...ICON} />
                        </Menu.ItemIndicator>
                      </span>
                      <span className="min-w-0 truncate">{m.name}</span>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              )}
            </Menu.Group>
          ))}
          {claudeNote && (
            <Menu.Group>
              <Menu.Separator className="mx-1 my-1 h-px bg-line-soft" />
              <Menu.Label className="label-sm px-2 pt-2 pb-1">Claude Code</Menu.Label>
              <p data-testid="claude-code-unavailable" className="max-w-[260px] px-2 pb-2 text-[12.5px] leading-[1.4] text-pretty text-muted">
                {claudeNote.reason}
              </p>
            </Menu.Group>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
