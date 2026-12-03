import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeFolderPermissions, FolderLevels, pcFolderAsks, serverFolderKey } from "./folder-levels.ts";

const file = () => join(mkdtempSync(join(tmpdir(), "omb-levels-")), "folder-levels.json");

describe("folder levels", () => {
  it("changes nothing until a level is picked: lent folders and the robot's own folders stay free", () => {
    const levels = new FolderLevels(file());
    expect(levels.pc("f1")).toBe("full");
    expect(levels.server("/home/maus/projetos")).toBe("full");
    expect(levels.serverRules(["/home/maus/projetos"])).toEqual([]);
    expect(levels.pcAsks()).toBe(false);
  });

  it("keeps the picks across a restart and lists added and working folders once", () => {
    const path = file();
    const levels = new FolderLevels(path);
    levels.setPc("f1", "ask");
    expect(levels.add("/home/maus/projetos/")).toBe("/home/maus/projetos");
    levels.setServer("/home/maus/projetos", "full");
    const again = new FolderLevels(path);
    expect(again.pc("f1")).toBe("ask");
    expect(again.pcAsks()).toBe(true);
    expect(again.serverFolders([{ path: "/srv/loja", name: "Tecnoa" }, "/home/maus/projetos"])).toEqual([
      { path: "/srv/loja", name: "Tecnoa", level: "full" },
      { path: "/home/maus/projetos", name: "projetos", level: "full" },
    ]);
    expect(again.serverRules(["/srv/loja"])).toEqual([{ path: "/home/maus/projetos", level: "full" }]);
  });

  it("takes only absolute paths", () => {
    expect(serverFolderKey("projetos")).toBeNull();
    expect(serverFolderKey("/a/../b//")).toBe("/b");
    expect(new FolderLevels(file()).add("relativo")).toBeNull();
  });

  it("asks on the PC only before a change in an Asks folder", () => {
    expect(pcFolderAsks("ask", "write_file")).toBe(true);
    expect(pcFolderAsks("ask", "read_file")).toBe(false);
    expect(pcFolderAsks("ask", "copy_files")).toBe(true);
    expect(pcFolderAsks("full", "copy_files")).toBe(false);
    expect(pcFolderAsks("full", "delete_file")).toBe(false);
    expect(pcFolderAsks("off", "write_file")).toBe(false);
  });

  it("turns server folders into Claude rules: free reads and edits, or none at all", () => {
    expect(claudeFolderPermissions([{ path: "/srv/loja", level: "full" }, { path: "/root/segredo", level: "off" }, { path: "/srv/x", level: "ask" }])).toEqual({
      allow: ["Read(//srv/loja/**)", "Edit(//srv/loja/**)", "Write(//srv/loja/**)", "MultiEdit(//srv/loja/**)", "NotebookEdit(//srv/loja/**)", "Glob(//srv/loja/**)", "Grep(//srv/loja/**)"],
      deny: ["Read(//root/segredo/**)", "Edit(//root/segredo/**)", "Write(//root/segredo/**)", "MultiEdit(//root/segredo/**)", "NotebookEdit(//root/segredo/**)", "Glob(//root/segredo/**)", "Grep(//root/segredo/**)"],
      additionalDirectories: ["/srv/loja", "/srv/x"],
    });
  });
});

describe("a shared_computer ask", () => {
  it("carries its folder and action for the shield, and nothing for other tools", async () => {
    const { sharedFolderAsk } = await import("./drivers/claude.ts");
    expect(sharedFolderAsk("mcp__agents__shared_computer", { folder_id: "f1", action: "write_file", path: "a" })).toEqual({ sharedFolder: { folderId: "f1", action: "write_file" } });
    expect(sharedFolderAsk("mcp__agents__shared_computer", { action: "run_command" })).toEqual({ sharedFolder: { action: "run_command" } });
    expect(sharedFolderAsk("Edit", { file_path: "/x" })).toEqual({});
  });
});
