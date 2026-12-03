import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { SettingRow } from "./SettingsPrimitives";

type Monitors = { monitors: Array<{ id: string; label: string; primary: boolean }>; choice: string };

/** Which monitor the PC island shows on, or none. Only in the PC app (window.ogb.ilhaPc). */
export function IlhaPcRow() {
  const ilha = window.ogb?.ilhaPc;
  const [state, setState] = useState<Monitors | null>(null);
  useEffect(() => {
    if (!ilha) return;
    let live = true;
    const load = () => void ilha.monitores().then((next) => { if (live && next) setState(next); }, () => undefined);
    load();
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
    };
  }, [ilha]);
  if (!ilha || !state) return null;
  const primary = state.monitors.find((monitor) => monitor.primary)?.id;
  const current = state.choice === "primary" ? primary : state.choice;
  const options = [
    ...state.monitors.map((monitor, index) => ({ id: monitor.primary ? "primary" : monitor.id, label: t("settings.ilhaPc.monitor", { n: index + 1 }), on: monitor.id === current })),
    { id: "off", label: t("settings.ilhaPc.off"), on: state.choice === "off" },
  ];
  const pick = (id: string) => void ilha.escolher(id).then((next) => { if (next) setState(next); }, () => undefined);
  return (
    <SettingRow title={t("settings.ilhaPc.title")} subtitle={t("settings.ilhaPc.subtitle")}>
      <div role="radiogroup" aria-label={t("settings.ilhaPc.title")} data-ilha-pc="" className="inline-flex h-7 rounded-full bg-ink/[0.06] p-0.5">
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={option.on}
            onClick={() => pick(option.id)}
            className={cn("h-6 rounded-full px-2.5 text-[13px] transition-colors", option.on ? "bg-ink/[0.12] text-ink" : "text-ink-secondary hover:text-ink")}
          >
            {option.label}
          </button>
        ))}
      </div>
    </SettingRow>
  );
}
