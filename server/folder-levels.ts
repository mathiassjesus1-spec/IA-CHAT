// The composer's shield: what bots may do in each folder of the person's PC (the folders it lends) and of this server.
// "off": out of reach. "ask": the conversation's own level decides, and on the PC a change waits for a yes. "full": the
// bot reads and changes files there without asking. Nothing here is set by default, so the app behaves as before until
// the person picks a level.
import { existsSync, readFileSync } from "node:fs";
import { basename, isAbsolute, normalize } from "node:path";
import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";

export const FOLDER_LEVELS = ["off", "ask", "full"] as const;
export type FolderLevel = (typeof FOLDER_LEVELS)[number];

const level = z.enum(FOLDER_LEVELS);
const saved = z.object({
  /** This server's folders, by absolute path. */
  server: z.record(z.string(), level).default({}),
  /** The PC's lent folders, by their lent folder id. */
  pc: z.record(z.string(), level).default({}),
  /** Folders of this server the person added to the shield. */
  added: z.array(z.string()).default([]),
});
type Saved = z.infer<typeof saved>;

export const MAX_ADDED_FOLDERS = 40;

/** A server path as the shield keeps it: absolute, normalized, no trailing slash. Null when it isn't one. */
export function serverFolderKey(path: unknown): string | null {
  if (typeof path !== "string") return null;
  const trimmed = path.trim();
  if (!trimmed || trimmed.length > 1_000 || !isAbsolute(trimmed) || trimmed.includes("\0")) return null;
  const clean = normalize(trimmed);
  return clean.length > 1 ? clean.replace(/[\\/]+$/, "") : clean;
}

/** On the PC, what a shared_computer action in a folder at `level` does: go ahead, or wait for the person's yes. An
 * "off" folder goes ahead to the computer, which refuses it with a reason (sharedComputerScopeRefusal's neighbour). */
const PC_READS = new Set(["list_files", "read_file"]);
export function pcFolderAsks(level: FolderLevel, action: string): boolean {
  return level === "ask" && !PC_READS.has(action);
}

/** Claude Code permission rules for this server's folders (its settings file). `//` starts an absolute path there. */
export function claudeFolderPermissions(folders: ReadonlyArray<{ path: string; level: FolderLevel }>): { allow: string[]; deny: string[]; additionalDirectories: string[] } {
  const allow: string[] = [], deny: string[] = [], additionalDirectories: string[] = [];
  for (const folder of folders) {
    const glob = `/${folder.path.startsWith("/") ? folder.path : `/${folder.path}`}/**`;
    if (folder.level === "off") deny.push(`Read(${glob})`, `Edit(${glob})`, `Write(${glob})`, `MultiEdit(${glob})`, `NotebookEdit(${glob})`, `Glob(${glob})`, `Grep(${glob})`);
    else {
      additionalDirectories.push(folder.path);
      if (folder.level === "full") allow.push(`Read(${glob})`, `Edit(${glob})`, `Write(${glob})`, `MultiEdit(${glob})`, `NotebookEdit(${glob})`, `Glob(${glob})`, `Grep(${glob})`);
    }
  }
  return { allow, deny, additionalDirectories };
}

export class FolderLevels {
  private state: Saved;
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
    this.state = FolderLevels.load(file);
  }

  private static load(file: string): Saved {
    try {
      if (existsSync(file)) return saved.parse(JSON.parse(readFileSync(file, "utf8")));
    } catch {}
    return { server: {}, pc: {}, added: [] };
  }

  private save(): void {
    writeFileAtomic(this.file, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
  }

  /** A lent PC folder's level: "full" until the person picks one, which is how lent folders worked before. */
  pc(folderId: string): FolderLevel {
    return this.state.pc[folderId] ?? "full";
  }

  /** A server folder's level: free until the person picks one. The robot's own computer can do everything there by
   * default (the chat's level still applies); a pick only narrows it. */
  server(path: string): FolderLevel {
    return this.state.server[path] ?? "full";
  }

  setPc(folderId: string, next: FolderLevel): void {
    this.state = { ...this.state, pc: { ...this.state.pc, [folderId]: next } };
    this.save();
  }

  setServer(path: string, next: FolderLevel): boolean {
    const key = serverFolderKey(path);
    if (!key) return false;
    this.state = { ...this.state, server: { ...this.state.server, [key]: next } };
    this.save();
    return true;
  }

  add(path: string): string | null {
    const key = serverFolderKey(path);
    if (!key) return null;
    if (!this.state.added.includes(key)) {
      if (this.state.added.length >= MAX_ADDED_FOLDERS) return null;
      this.state = { ...this.state, added: [...this.state.added, key] };
      this.save();
    }
    return key;
  }

  /** This server's folders the shield lists: the bots' own working folders (named after the bot) and the ones he added. */
  serverFolders(botFolders: ReadonlyArray<string | { path: string; name: string }>): Array<{ path: string; name: string; level: FolderLevel }> {
    const named = new Map<string, string>();
    for (const folder of botFolders) {
      const key = serverFolderKey(typeof folder === "string" ? folder : folder.path);
      if (key && !named.has(key)) named.set(key, typeof folder === "string" ? basename(key) || key : folder.name || basename(key) || key);
    }
    for (const key of this.state.added) if (!named.has(key)) named.set(key, basename(key) || key);
    return [...named].map(([path, name]) => ({ path, name, level: this.server(path) }));
  }

  /** The server folders with a level picked, for a turn's permission rules. */
  serverRules(botFolders: ReadonlyArray<string | { path: string; name: string }>): Array<{ path: string; level: FolderLevel }> {
    return this.serverFolders(botFolders).filter((folder) => Object.hasOwn(this.state.server, folder.path)).map(({ path, level: picked }) => ({ path, level: picked }));
  }

  /** Some lent folder waits for a yes before changes. */
  pcAsks(): boolean {
    return Object.values(this.state.pc).includes("ask");
  }
}
