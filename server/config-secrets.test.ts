import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { containsPlainSecret, forgetConfigSecretKey, isSealed, openConfigSecrets, sealConfigSecrets } from "./config-secrets.ts";

const key = randomBytes(32).toString("base64");
const env = { OMB_CONFIG_KEY: key } as NodeJS.ProcessEnv;

const sample = {
  language: "pt-br",
  anthropic: { key: "sk-ant-secret", url: "https://proxy.example" },
  composio: { apiKey: "cmp-secret", userId: "me" },
  instances: { openaiCompat: { driver: "openai-compat", config: { key: "k1", apiKeyEnv: "OPENAI_COMPAT_API_KEY" }, environment: { OPENAI_COMPAT_API_KEY: "k2" } } },
  mcpServers: { github: { command: "gh-mcp", env: { GITHUB_TOKEN: "ghp_x" }, headers: { Authorization: "vault:abc" } } },
  tts: { key: "", fishKey: "fish-secret" },
};

afterEach(() => forgetConfigSecretKey());

describe("config secrets", () => {
  it("seals credentials and nothing else", () => {
    const sealed = sealConfigSecrets(sample, env);
    expect(isSealed(sealed.anthropic.key)).toBe(true);
    expect(sealed.anthropic.url).toBe("https://proxy.example");
    expect(isSealed(sealed.composio.apiKey)).toBe(true);
    expect(sealed.composio.userId).toBe("me");
    expect(sealed.instances.openaiCompat.config.apiKeyEnv).toBe("OPENAI_COMPAT_API_KEY");
    expect(sealed.instances.openaiCompat.driver).toBe("openai-compat");
    expect(isSealed(sealed.instances.openaiCompat.environment.OPENAI_COMPAT_API_KEY)).toBe(true);
    expect(isSealed(sealed.mcpServers.github.env.GITHUB_TOKEN)).toBe(true);
    expect(sealed.mcpServers.github.headers.Authorization).toBe("vault:abc");
    expect(sealed.tts.key).toBe("");
    expect(sealed.language).toBe("pt-br");
    expect(JSON.stringify(sealed)).not.toContain("secret");
    expect(containsPlainSecret(sealed)).toBe(false);
  });

  it("opens back to the same settings", () => {
    expect(openConfigSecrets(sealConfigSecrets(sample, env), env)).toEqual(sample);
  });

  it("does not seal twice", () => {
    const once = sealConfigSecrets(sample, env);
    expect(sealConfigSecrets(once, env)).toEqual(once);
  });

  it("refuses sealed settings without the key, and with a wrong key", () => {
    const sealed = sealConfigSecrets(sample, env);
    forgetConfigSecretKey();
    expect(() => openConfigSecrets(sealed, {} as NodeJS.ProcessEnv)).toThrow(/no config key/);
    forgetConfigSecretKey();
    expect(() => openConfigSecrets(sealed, { OMB_CONFIG_KEY: randomBytes(32).toString("hex") } as NodeJS.ProcessEnv)).toThrow(/could not be opened/);
  });

  it("keeps plain text without a key unless sealing is required", () => {
    expect(sealConfigSecrets(sample, {} as NodeJS.ProcessEnv)).toBe(sample);
    forgetConfigSecretKey();
    expect(() => sealConfigSecrets(sample, { OMB_REQUIRE_SEALED_CONFIG: "1" } as NodeJS.ProcessEnv)).toThrow(/No config key/);
  });
});
