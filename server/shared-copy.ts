// "copy_files" for shared_computer: brings many files (photos, mostly) from a folder his PC lends to this server at
// once, into the bot's own folder here, so the bot opens them with its Read tool (images show as images) instead of
// pulling each one through its context as base64. Each file is still one read_file on the PC, with every check that
// has (the folder lent, its shield level, the PC's own limits). The shield decides the approval: Liberado copies
// straight away, Pergunta asks once for the whole copy, Fora refuses.
import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";

export const COPY_MAX_FILES = 50;
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic", ".heif", ".avif", ".tif", ".tiff", ".svg"]);

export interface CopyRequest {
  computer_id: string;
  folder_id?: string;
  /** A folder (relative, "" for the lent folder itself) whose files to copy, when `paths` is not given. */
  path?: string;
  paths?: string[];
  only_images?: boolean;
}

type Call = (operation: { computer_id: string; action: "list_files" | "read_file"; folder_id?: string; path?: string; encoding?: "base64" }) => Promise<unknown>;

/** The JSON a PC answer carries in its first text block (or the answer itself). */
function answerJson(result: unknown): Record<string, unknown> | null {
  const block = (result as { content?: Array<{ type?: string; text?: string }> } | null)?.content?.find((one) => one?.type === "text");
  try {
    const value = block?.text !== undefined ? JSON.parse(block.text) : result;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A file name safe on this server: only the last part of the PC's path, no traversal, unique in the target. */
function safeName(path: string, used: Set<string>): string {
  const raw = basename(path.replace(/\\/g, "/")).replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/^\.+/, "").slice(0, 120) || "arquivo";
  const ext = extname(raw), stem = raw.slice(0, raw.length - ext.length);
  let name = raw;
  for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${stem} (${n})${ext}`;
  used.add(name.toLowerCase());
  return name;
}

export function isImageName(name: string): boolean {
  return IMAGE.has(extname(name).toLowerCase());
}

export async function copySharedFiles(request: CopyRequest, call: Call, target: string): Promise<{ folder: string; saved: Array<{ from: string; file: string; bytes: number }>; failed: Array<{ from: string; error: string }>; more?: number; say: string }> {
  let paths = (request.paths ?? []).filter((one) => typeof one === "string" && one.trim());
  if (!paths.length) {
    const base = (request.path ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
    const listed = answerJson(await call({ computer_id: request.computer_id, action: "list_files", folder_id: request.folder_id, path: base }));
    const entries = Array.isArray(listed?.entries) ? (listed.entries as Array<{ name?: unknown; type?: unknown }>) : [];
    const files = entries.filter((entry) => entry.type === "file" && typeof entry.name === "string" && (!request.only_images || isImageName(entry.name)))
      .map((entry) => (base ? `${base}/${String(entry.name)}` : String(entry.name)));
    paths = files;
  } else if (request.only_images) paths = paths.filter(isImageName);
  const more = Math.max(0, paths.length - COPY_MAX_FILES);
  paths = paths.slice(0, COPY_MAX_FILES);
  await mkdir(target, { recursive: true });
  const used = new Set<string>();
  const saved: Array<{ from: string; file: string; bytes: number }> = [];
  const failed: Array<{ from: string; error: string }> = [];
  for (const from of paths) {
    try {
      const read = answerJson(await call({ computer_id: request.computer_id, action: "read_file", folder_id: request.folder_id, path: from, encoding: "base64" }));
      if (typeof read?.content !== "string") throw new Error(typeof read?.error === "string" ? read.error : "The PC gave no file.");
      const data = Buffer.from(read.content, read.encoding === "utf8" ? "utf8" : "base64");
      const file = join(target, safeName(from, used));
      await writeFile(file, data, { mode: 0o600 });
      saved.push({ from, file, bytes: data.length });
    } catch (error) {
      failed.push({ from, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const say = saved.length
    ? `${saved.length} file(s) are now on this server in ${target}. Open them with your Read tool (images show as images) and send any with attach_file when asked.${more ? ` ${more} more were left out (at most ${COPY_MAX_FILES} per copy): copy them with another call.` : ""}`
    : "Nothing was copied.";
  return { folder: target, saved, failed, ...(more ? { more } : {}), say };
}
