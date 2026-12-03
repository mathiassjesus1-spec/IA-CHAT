import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COPY_MAX_FILES, copySharedFiles } from "./shared-copy.ts";

const pc = (files: Record<string, string>, calls: string[] = []) => async (op: { action: string; path?: string; encoding?: string }) => {
  calls.push(`${op.action}:${op.path ?? ""}`);
  if (op.action === "list_files") return { content: [{ type: "text", text: JSON.stringify({ entries: [...Object.keys(files).map((name) => ({ name, type: "file" })), { name: "sub", type: "directory" }] }) }] };
  const name = op.path!.startsWith("Fotos/") ? op.path!.slice(6) : op.path!;
  if (!(name in files)) throw new Error("No such file");
  return { content: [{ type: "text", text: JSON.stringify({ content: Buffer.from(files[name]!).toString("base64"), encoding: op.encoding, bytes: 3 }) }] };
};

describe("copySharedFiles", () => {
  it("copies a folder's images to this server, one read each, and says where", async () => {
    const target = join(mkdtempSync(join(tmpdir(), "copy-")), "do-pc");
    const calls: string[] = [];
    const out = await copySharedFiles({ computer_id: "c", folder_id: "f", path: "Fotos/", only_images: true }, pc({ "a.png": "PNG", "b.JPG": "JPG", "nota.txt": "x" }, calls), target);
    expect(calls).toEqual(["list_files:Fotos", "read_file:Fotos/a.png", "read_file:Fotos/b.JPG"]);
    expect(out.saved.map((one) => one.from)).toEqual(["Fotos/a.png", "Fotos/b.JPG"]);
    expect(readFileSync(join(target, "a.png"), "utf8")).toBe("PNG");
    expect(out.say).toContain("2 file(s)");
  });
  it("takes named paths, never writes outside the target, keeps same names apart, reports failures", async () => {
    const target = mkdtempSync(join(tmpdir(), "copy-"));
    const out = await copySharedFiles({ computer_id: "c", paths: ["../../etc/x.png", "a/x.png", "falta.png"] }, pc({ "../../etc/x.png": "1", "a/x.png": "2" }), target);
    expect(readdirSync(target).sort()).toEqual(["x (2).png", "x.png"]);
    expect(out.failed).toEqual([{ from: "falta.png", error: "No such file" }]);
  });
  it("copies at most the limit and says how many are left", async () => {
    const files = Object.fromEntries(Array.from({ length: COPY_MAX_FILES + 3 }, (_, i) => [`${i}.jpg`, "j"]));
    const out = await copySharedFiles({ computer_id: "c" }, pc(files), mkdtempSync(join(tmpdir(), "copy-")));
    expect(out.saved).toHaveLength(COPY_MAX_FILES);
    expect(out.more).toBe(3);
  });
});
