import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Ban, Check, FolderLock, FolderOpen, FolderPlus, Hand, Monitor, Server, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "@/state/api";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { ApprovalMode } from "../../shared/approval-mode";
import { approvalMenu } from "./ComposerPlusMenu";
import { ConfirmDialog } from "./ConfirmDialog";
import { SidebarPopoverMenu, type SidebarMenuItem } from "./SidebarPopoverMenu";
import type { ApprovalChoice } from "./thread-approval";

/** A folder on one computer: the bot doesn't see it, asks before changing anything there, or works there freely. */
export type FolderLevel = "off" | "ask" | "full";

export interface ShieldFolder {
  id: string;
  name: string;
  path: string;
  level: FolderLevel;
  /** The PC lends it for reading only: no level here lets a bot change it. */
  readOnly?: boolean;
}

/** One computer the bots use: his own (lent to the server) or the bots' own (the server). */
export interface ShieldPlace {
  id: string;
  kind: "pc" | "server";
  name: string;
  online: boolean;
  folders: ShieldFolder[];
  onSetLevel(folderId: string, level: FolderLevel): void;
  onAdd?(): void;
}

const check = <Check size={15} className="shrink-0 text-accent" aria-hidden="true" />;
const LEVELS: Array<{ level: FolderLevel; Icon: typeof Hand }> = [
  { level: "off", Icon: Ban },
  { level: "ask", Icon: Hand },
  { level: "full", Icon: ShieldAlert },
];

/** The level's color on the shield: asking is calm, free work stands out. */
function tone(mode: ApprovalMode): string {
  if (mode === "full") return "text-warning";
  if (mode === "auto" || mode === "edits") return "text-accent";
  return "text-ink-secondary";
}

/** A place's folders. `opens` false: the place's heading is already above (the robot's PC starts with the chat's level). */
function folderItems(place: ShieldPlace, opens = true): SidebarMenuItem[] {
  return place.folders.map((folder, index): SidebarMenuItem => {
    const LevelIcon = folder.level === "off" ? FolderLock : FolderOpen;
    return {
      key: `folder:${place.id}:${folder.id}`,
      heading: opens && index === 0 ? t(place.kind === "pc" ? "shield.pc" : "shield.server", { name: place.name }) : undefined,
      separatorBefore: index === 0,
      label: folder.name,
      // Where the folder is, in every row: the robot's computer (the server) or his PC.
      subtitle: t(place.kind === "pc" ? "shield.onPc" : "shield.onServer", { level: folder.readOnly && folder.level !== "off" ? t("shield.readOnly", { level: t(`shield.level.${folder.level}`) }) : t(`shield.level.${folder.level}`) }),
      title: folder.path,
      icon: <LevelIcon size={16} />,
      onSelect: () => {},
      submenu: LEVELS.map(({ level, Icon }) => ({
        key: `folder:${place.id}:${folder.id}:${level}`,
        label: t(`shield.level.${level}`),
        note: t(`shield.levelNote.${level}`),
        icon: <Icon size={16} />,
        active: folder.level === level,
        trailing: folder.level === level ? check : undefined,
        onSelect: () => place.onSetLevel(folder.id, level),
      })),
    } satisfies SidebarMenuItem;
  }).concat(place.onAdd ? [{
    key: `folder:${place.id}:add`,
    heading: !opens || place.folders.length ? undefined : t(place.kind === "pc" ? "shield.pc" : "shield.server", { name: place.name }),
    separatorBefore: !place.folders.length,
    label: t(place.kind === "pc" ? "shield.addPc" : "shield.addServer"),
    icon: <FolderPlus size={16} />,
    onSelect: place.onAdd,
  }] : []);
}

/**
 * The composer's shield, on the PC and the phone: how the bot acts in this chat, and what it may do in each folder of
 * his PC and of the server. Closed it shows only the level; everything else waits in its menu.
 */
export function PermissionShield({ choice, places, iconOnly = false }: { choice: ApprovalChoice; places: readonly ShieldPlace[]; iconOnly?: boolean }) {
  const { current, note, items } = approvalMenu(choice, true);
  const levels = items.filter((item) => item.key.startsWith("approval:") && item.key !== "approval:allowlist");
  const rest = items.filter((item) => item.key === "approval:allowlist");
  const Icon = current.mode === "full" ? ShieldAlert : current.mode === "ask" ? Shield : ShieldCheck;
  // Two parts only: the robot's own PC (the server: how it acts in this chat, and its folders), then his PC.
  const server = places.find((place) => place.kind === "server");
  const menu: SidebarMenuItem[] = [
    ...levels.map((item, index) => (index === 0 ? { ...item, heading: server ? t("shield.server", { name: server.name }) : t("shield.thisChat") } : item)),
    ...(server ? folderItems(server, false) : []),
    ...places.filter((place) => place.kind === "pc").flatMap((place) => folderItems(place)),
    ...rest.map((item) => ({ ...item, separatorBefore: true })),
  ];
  return (
    <SidebarPopoverMenu
      items={menu}
      ariaLabel={t("shield.aria", { mode: current.label })}
      triggerClassName="flex shrink-0 rounded-full"
      triggerTitle={note ? `${current.label} · ${note}` : current.label}
      renderTrigger={({ open }) => (
        <span
          data-permission-shield={current.mode}
          className={cn(
            "flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full text-[13px] transition-colors",
            iconOnly ? "w-7 justify-center" : "px-2.5",
            open ? "bg-ink/[0.11] text-ink" : "text-ink-secondary hover:bg-ink/[0.06] hover:text-ink",
          )}
        >
          <Icon size={iconOnly ? 16 : 14} className={tone(current.mode)} aria-hidden="true" />
          {!iconOnly && current.chip}
          {!iconOnly && places.some((place) => place.kind === "pc" && place.online) && <Monitor size={12} className="text-ink-tertiary" aria-hidden="true" />}
          {!iconOnly && places.some((place) => place.kind === "server") && <Server size={12} className="text-ink-tertiary" aria-hidden="true" />}
        </span>
      )}
    />
  );
}

interface LevelsView {
  pc: Array<{ computerId: string; name: string; online: boolean; folders: Array<{ id: string; name: string; write: boolean; level: FolderLevel }> }>;
  server: { name: string; folders: Array<{ path: string; name: string; level: FolderLevel }> };
}

const REFRESH_MS = 30_000;
const LEVELS_CHANGED = "omb-folder-levels-changed";

/** Why lending a folder from the PC failed, in his words: main's reason without Electron's "Error invoking…" wrapper. */
export function lendProblem(failure: unknown): string {
  const raw = (failure instanceof Error ? failure.message : String(failure)).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "").trim();
  if (/entire computer or home folder/i.test(raw)) return t("shield.problem.home");
  if (/at most 20/i.test(raw)) return t("shield.problem.tooMany");
  if (/turned off on this server/i.test(raw)) return t("shield.problem.off");
  if (/main desktop window/i.test(raw)) return t("shield.problem.window");
  if (/sign-in changed/i.test(raw)) return t("shield.problem.signIn");
  return raw || t("shield.problem.other");
}

/** The computers the shield lists, from the server: the PC's lent folders and this server's folders, with their levels.
 * `dialogs` holds the box that adds a server folder. */
export function usePermissionPlaces(): { places: ShieldPlace[]; dialogs: ReactNode } {
  const [view, setView] = useState<LevelsView | null>(null);
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () => void api<LevelsView>("/api/folder-levels").then((next) => { if (alive) setView(next); }, () => {});
    read();
    const timer = setInterval(read, REFRESH_MS);
    const onFocus = () => read();
    window.addEventListener("focus", onFocus);
    // A change made in the shield shows in the bot's settings at once, and the other way round.
    window.addEventListener(LEVELS_CHANGED, onFocus);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("focus", onFocus); window.removeEventListener(LEVELS_CHANGED, onFocus); };
  }, []);
  const send = useCallback(async (method: "PUT" | "POST", body: object) => {
    const next = await api<LevelsView>("/api/folder-levels", { method, body: JSON.stringify(body) });
    setView(next);
    window.dispatchEvent(new Event(LEVELS_CHANGED));
  }, []);
  // "Add a folder from your PC": the system folder picker lends it at once (lendComputer.addFolder). An older desktop app
  // only has `choose`, which opens its Settings instead. A refusal says why, in his words, with Try again.
  const lend = window.ogb?.lendComputer;
  const [pcProblem, setPcProblem] = useState<string | null>(null);
  const choosePc = useMemo(() => lend?.addFolder
    ? () => { setPcProblem(null); void lend.addFolder!(null).then((added) => {
      // The server hears of the new folder once the PC reconnects with it: read the levels again shortly after.
      if (added) for (const wait of [800, 2500, 6000]) setTimeout(() => window.dispatchEvent(new Event(LEVELS_CHANGED)), wait);
    }, (failure: unknown) => setPcProblem(lendProblem(failure))); }
    : lend?.choose ? () => void lend.choose!(null).catch(() => false) : undefined, [lend]);
  const places = useMemo<ShieldPlace[]>(() => {
    if (!view) return [];
    const pcs = view.pc.filter((pc) => pc.folders.length || pc.online).map((pc): ShieldPlace => ({
      id: `pc:${pc.computerId}`,
      kind: "pc",
      name: pc.name,
      online: pc.online,
      folders: pc.folders.map((folder) => ({ id: folder.id, name: folder.name, path: folder.name, level: folder.level, readOnly: !folder.write })),
      onSetLevel: (folderId, level) => void send("PUT", { place: "pc", folderId, level }).catch(() => {}),
      onAdd: choosePc,
    }));
    const server: ShieldPlace = {
      id: "server",
      kind: "server",
      name: view.server.name,
      online: true,
      folders: view.server.folders.map((folder) => ({ id: folder.path, name: folder.name, path: folder.path, level: folder.level })),
      onSetLevel: (folderPath, level) => void send("PUT", { place: "server", path: folderPath, level }).catch(() => {}),
      onAdd: () => { setPath(""); setError(null); setAdding(true); },
    };
    return [...pcs, server];
  }, [view, send, choosePc]);
  const add = () => {
    setError(null);
    void send("POST", { path: path.trim() }).then(() => setAdding(false), (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)));
  };
  const dialogs = (
    <>
    <ConfirmDialog
      open={adding}
      title={t("shield.addServer")}
      tone="neutral"
      icon={<FolderPlus size={18} />}
      confirmLabel={t("shield.add")}
      confirmDisabled={!path.trim().startsWith("/")}
      onCancel={() => setAdding(false)}
      onConfirm={add}
      body={<div className="flex flex-col gap-2">
        <span>{t("shield.addServerHint")}</span>
        <input
          autoFocus
          value={path}
          onChange={(event) => setPath(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && path.trim().startsWith("/")) add(); }}
          placeholder="/home/maus/projetos"
          spellCheck={false}
          className="h-9 w-full rounded-lg border border-ink/10 bg-inset px-3 font-mono text-[13px] text-ink outline-none focus:border-accent"
        />
        {error && <span className="text-[13px] text-danger">{error}</span>}
      </div>}
    />
    <ConfirmDialog
      open={pcProblem !== null}
      title={t("shield.pcProblem")}
      tone="neutral"
      icon={<FolderPlus size={18} />}
      confirmLabel={t("shield.tryAgain")}
      cancelLabel={t("shield.close")}
      onCancel={() => setPcProblem(null)}
      onConfirm={() => choosePc?.()}
      body={<span>{pcProblem}</span>}
    />
    </>
  );
  return { places, dialogs };
}

/**
 * The same folders and levels as the shield, in the bot's settings (Permissions): one list read from and written to the
 * server, so a change in either place shows in the other.
 */
export function FolderLevelsCard() {
  const { places, dialogs } = usePermissionPlaces();
  const ordered = [...places.filter((place) => place.kind === "server"), ...places.filter((place) => place.kind === "pc")];
  if (!ordered.length) return null;
  return (
    <div data-folder-levels="" className="rounded-xl bg-card p-4">
      <div className="text-[15px] font-medium text-ink">{t("shield.folders")}</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">{t("shield.foldersHelp")}</div>
      {ordered.map((place) => (
        <div key={place.id} className="mt-4">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink-tertiary">
            {place.kind === "pc" ? <Monitor size={13} aria-hidden="true" /> : <Server size={13} aria-hidden="true" />}
            {t(place.kind === "pc" ? "shield.pc" : "shield.server", { name: place.name })}
          </div>
          {place.folders.map((folder) => (
            <div key={folder.id} className="mt-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="truncate text-[14px] text-ink" title={folder.path}>{folder.name}</div>
                {folder.readOnly && <div className="text-[12px] text-ink-tertiary">{t("shield.readOnlyShort")}</div>}
              </div>
              <div role="radiogroup" aria-label={folder.name} className="inline-flex h-7 shrink-0 rounded-full bg-ink/[0.06] p-0.5">
                {LEVELS.map(({ level }) => (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={folder.level === level}
                    title={t(`shield.levelNote.${level}`)}
                    onClick={() => folder.level !== level && place.onSetLevel(folder.id, level)}
                    className={cn("h-6 rounded-full px-2.5 text-[13px] transition-colors", folder.level === level ? "bg-ink/[0.12] text-ink" : "text-ink-secondary hover:text-ink")}
                  >
                    {t(`shield.level.${level}`)}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {place.onAdd && (
            <button type="button" onClick={place.onAdd} className="mt-2 flex items-center gap-1.5 text-[13px] text-accent hover:underline">
              <FolderPlus size={14} aria-hidden="true" />{t(place.kind === "pc" ? "shield.addPc" : "shield.addServer")}
            </button>
          )}
        </div>
      ))}
      {dialogs}
    </div>
  );
}
