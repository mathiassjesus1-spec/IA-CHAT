import type { ReactNode } from "react";
import { personPin, type Place } from "@/lib/place";
import type { Bot, Task } from "@/state/store";
import { GoalToggle } from "./ComposerPlusMenu";
import { ModelPicker } from "./ModelPicker"; import { isPlaceId } from "@/lib/place-chat"; import { PlacedModelPill } from "./PlacedBotMenu";
import { PhonePlus } from "./PhonePlus";
import { PlaceChip } from "./PlaceChip";
import type { ApprovalChoice } from "./thread-approval";

/**
 * The start of Advanced mode's footer under the field: one + holding every tool, the model, and a chip only for what
 * this conversation changes: Work until done while it is on, a pinned place; and the permissions shield (the chat's
 * level and each folder's), always in view.
 */
export function ComposerAdvancedTools({ bot, task, locked, remoteClient, onAttach, goal, teach, approval, callBotId, onPin, shield }: {
  profile?: Bot;
  /** The bot as this conversation runs it; undefined in a room. */
  bot?: Bot;
  task?: Pick<Task, "surface" | "surfaceAuto"> | null;
  locked: boolean;
  remoteClient: boolean;
  onAttach: () => void;
  goal?: { on: boolean; onToggle: () => void; solo?: boolean };
  teach?: () => void;
  approval?: ApprovalChoice;
  callBotId?: string;
  onPin: (surface: Place | null) => void;
  shield?: ReactNode;
}) {
  const place = bot && !remoteClient ? { bot, task, disabled: Boolean(bot.busy), onPin } : undefined;
  return (
    <div data-composer-tools className="flex min-w-0 flex-wrap items-center gap-1">
      {!locked && (
        <PhonePlus quiet onAttach={onAttach} goal={goal} teach={teach} callBotId={callBotId}
          approval={approval && bot && { name: bot.name, choice: approval }} place={place} />
      )}
      {bot && (isPlaceId(bot.id) ? <PlacedModelPill bot={bot} quiet /> : <ModelPicker key={bot.threadId} bot={bot} threadId={bot.threadId} quiet />)}
      {!locked && goal?.on && <GoalToggle {...goal} />}
      {!locked && shield}
      {!locked && place && personPin(task) && <PlaceChip bot={place.bot} task={task} live={place.disabled} disabled={place.disabled} onPin={onPin} />}
    </div>
  );
}
