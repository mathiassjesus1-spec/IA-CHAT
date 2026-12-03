// The composer shield's folders: GET lists the person's lent PC folders and this server's folders with their levels;
// PUT sets one level; POST adds a folder of this server.
import { z } from "zod";
import type { RequestAuth } from "../request-auth.ts";
import type { SharedComputerStatus } from "../shared-computers.ts";
import { FOLDER_LEVELS, type FolderLevels } from "../folder-levels.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface FolderLevelRouteDeps {
  levels: FolderLevels;
  botFolders(): Array<{ path: string; name: string }>;
  computers(auth: RequestAuth): SharedComputerStatus[];
  serverName(): string;
}

const setBody = z.union([
  z.object({ place: z.literal("pc"), folderId: z.string().min(1).max(200), level: z.enum(FOLDER_LEVELS) }).strict(),
  z.object({ place: z.literal("server"), path: z.string().min(1).max(1_000), level: z.enum(FOLDER_LEVELS) }).strict(),
]);
const addBody = z.object({ path: z.string().min(1).max(1_000) }).strict();

export function createFolderLevelRoutes(deps: FolderLevelRouteDeps): RouteHandler {
  const view = (auth: RequestAuth) => ({
    pc: deps.computers(auth).map((computer) => ({
      computerId: computer.id,
      name: computer.name,
      online: computer.online,
      folders: computer.scopes.folders.map((folder) => ({ id: folder.id, name: folder.name, write: folder.write, level: deps.levels.pc(folder.id) })),
    })),
    server: { name: deps.serverName(), folders: deps.levels.serverFolders(deps.botFolders()) },
  });
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/folder-levels") return PASS;
    if (method === "GET") return json(res, 200, view(auth));
    if (method === "PUT") {
      const body = setBody.safeParse(await readBody(req));
      if (!body.success) return json(res, 400, { error: "Escolha uma pasta e um nível: Fora, Pergunta ou Liberado." });
      if (body.data.place === "pc") {
        if (!deps.computers(auth).some((computer) => computer.scopes.folders.some((folder) => folder.id === (body.data as { folderId: string }).folderId))) {
          return json(res, 404, { error: "Essa pasta não está emprestada pelo seu PC agora." });
        }
        deps.levels.setPc(body.data.folderId, body.data.level);
      } else if (!deps.levels.setServer(body.data.path, body.data.level)) {
        return json(res, 400, { error: "Use o caminho completo da pasta, começando com /." });
      }
      return json(res, 200, view(auth));
    }
    if (method === "POST") {
      const body = addBody.safeParse(await readBody(req));
      if (!body.success || !deps.levels.add(body.data.path)) return json(res, 400, { error: "Use o caminho completo da pasta, começando com /." });
      return json(res, 200, view(auth));
    }
    return json(res, 405, { error: "method not allowed" });
  };
}
