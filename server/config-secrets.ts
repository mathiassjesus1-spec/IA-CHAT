// Keys in config.json sealed at rest (AES-256-GCM), for a server with no operating-system keychain such as a VPS.
//
// Upstream keeps a headless server's keys as plain text in config.json (mode 0600). With a key given here every secret
// value in the file is written as `omb-sealed:v1:<iv>:<tag>:<data>` and opened again only in memory when the settings
// are parsed, so a copy of the data folder (a backup, a snapshot, a file pasted into a chat) carries no usable key.
//
// Where the key comes from, first match wins:
//   OMB_CONFIG_KEY             32 bytes as base64 or 64 hex characters (avoid: an env var is visible to the process tree)
//   OMB_CONFIG_KEY_FILE        a file holding that value (for example /etc/openmausbot/config.key, mode 0400)
//   $CREDENTIALS_DIRECTORY/omb-config-key   a systemd credential (LoadCredentialEncrypted=omb-config-key:...)
// OMB_REQUIRE_SEALED_CONFIG=1 refuses to save a key as plain text when no key could be found.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SEALED_PREFIX = "omb-sealed:v1:";

/** Property names whose string value is a credential. `apiKeyEnv` and similar name an env var, not a key. */
const SECRET_NAME = /^(?:key|token|secret|password|apiKey|accessToken|refreshToken|clientSecret|[a-z][A-Za-z]*(?:Key|Token|Secret|Password))$/;
/** Objects whose every string leaf is treated as a credential: env vars and headers handed to engines and MCP servers. */
const SECRET_BAGS = new Set(["environment", "env", "headers", "customHeaders", "providerKeys"]);

let cached: { source: string; key: Buffer | null } | undefined;

function decodeKey(raw: string, from: string): Buffer {
  const text = raw.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(text) ? Buffer.from(text, "hex") : Buffer.from(text, "base64");
  if (key.length !== 32) throw new Error(`The config key in ${from} must be 32 bytes (base64 or 64 hex characters).`);
  return key;
}

/** The sealing key, or null when this server has none (upstream behaviour: plain text). */
export function configSecretKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const source = `${env.OMB_CONFIG_KEY ?? ""}|${env.OMB_CONFIG_KEY_FILE ?? ""}|${env.CREDENTIALS_DIRECTORY ?? ""}`;
  if (cached && cached.source === source) return cached.key;
  let key: Buffer | null = null;
  if (env.OMB_CONFIG_KEY) key = decodeKey(env.OMB_CONFIG_KEY, "OMB_CONFIG_KEY");
  else if (env.OMB_CONFIG_KEY_FILE) key = decodeKey(readFileSync(env.OMB_CONFIG_KEY_FILE, "utf8"), env.OMB_CONFIG_KEY_FILE);
  else if (env.CREDENTIALS_DIRECTORY) {
    const file = join(env.CREDENTIALS_DIRECTORY, "omb-config-key");
    try { key = decodeKey(readFileSync(file, "utf8"), file); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  cached = { source, key };
  return key;
}

export function sealRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["1", "true", "yes", "on"].includes((env.OMB_REQUIRE_SEALED_CONFIG ?? "").toLowerCase());
}

export function isSealed(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(SEALED_PREFIX);
}

export function sealText(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${SEALED_PREFIX}${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${data.toString("base64")}`;
}

export function openText(sealed: string, key: Buffer): string {
  const [iv, tag, data] = sealed.slice(SEALED_PREFIX.length).split(":");
  if (!iv || !tag || data === undefined) throw new Error("A sealed value in config.json is damaged.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  try {
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    // Never quote the value: it is a credential.
    throw new Error("A sealed value in config.json could not be opened with this config key.");
  }
}

function walk(value: unknown, leaf: (text: string) => string, secret: boolean): unknown {
  if (typeof value === "string") return secret ? leaf(value) : value;
  if (Array.isArray(value)) return value.map((item) => walk(item, leaf, secret));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(value)) {
      const childSecret = secret || SECRET_BAGS.has(name) || (typeof child === "string" && SECRET_NAME.test(name) && !name.endsWith("Env"));
      out[name] = walk(child, leaf, childSecret);
    }
    return out;
  }
  return value;
}

/** A copy with every credential sealed. Values already sealed, empty strings and `vault:` pointers stay as they are. */
export function sealConfigSecrets<T>(config: T, env: NodeJS.ProcessEnv = process.env): T {
  const key = configSecretKey(env);
  if (!key) {
    if (sealRequired(env) && containsPlainSecret(config)) {
      throw Object.assign(new Error("No config key was found (OMB_CONFIG_KEY_FILE), so keys were not saved as plain text."), { status: 503 });
    }
    return config;
  }
  return walk(config, (text) => (text === "" || isSealed(text) || text.startsWith("vault:") ? text : sealText(text, key)), false) as T;
}

/** A copy with every sealed value opened. A file with sealed values and no key is refused, never read as empty. */
export function openConfigSecrets<T>(config: T, env: NodeJS.ProcessEnv = process.env): T {
  if (!containsSealed(config)) return config;
  const key = configSecretKey(env);
  if (!key) throw new Error("config.json has sealed keys but no config key was found (set OMB_CONFIG_KEY_FILE).");
  const open = (value: unknown): unknown => {
    if (isSealed(value)) return openText(value as string, key);
    if (Array.isArray(value)) return value.map(open);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, child]) => [name, open(child)]));
    return value;
  };
  return open(config) as T;
}

export function containsSealed(value: unknown): boolean {
  if (isSealed(value)) return true;
  if (Array.isArray(value)) return value.some(containsSealed);
  if (value && typeof value === "object") return Object.values(value).some(containsSealed);
  return false;
}

export function containsPlainSecret(config: unknown): boolean {
  let found = false;
  walk(config, (text) => {
    if (text !== "" && !isSealed(text) && !text.startsWith("vault:")) found = true;
    return text;
  }, false);
  return found;
}

/** Test seam: forget the key read from the environment. */
export function forgetConfigSecretKey(): void {
  cached = undefined;
}
