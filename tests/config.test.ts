import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig, loadConfig, parseConfig } from "../src/config/config.js";
import { resolveConfigDir, resolveStateDir } from "../src/config/paths.js";

describe("XDG paths", () => {
  it("uses XDG_CONFIG_HOME and XDG_STATE_HOME when set", () => {
    const env = { XDG_CONFIG_HOME: "/tmp/cfg", XDG_STATE_HOME: "/tmp/state" };
    expect(resolveConfigDir(env, "/home/u")).toBe("/tmp/cfg/scrynet");
    expect(resolveStateDir(env, "/home/u")).toBe("/tmp/state/scrynet");
  });

  it("falls back to home dot-dirs when XDG vars are unset", () => {
    expect(resolveConfigDir({}, "/home/u")).toBe("/home/u/.config/scrynet");
    expect(resolveStateDir({}, "/home/u")).toBe("/home/u/.local/state/scrynet");
  });

  it("treats empty XDG values as unset", () => {
    const env = { XDG_CONFIG_HOME: "", XDG_STATE_HOME: "" };
    expect(resolveConfigDir(env, "/home/u")).toBe("/home/u/.config/scrynet");
    expect(resolveStateDir(env, "/home/u")).toBe("/home/u/.local/state/scrynet");
  });
});

describe("config", () => {
  it("returns defaults when the file does not exist", () => {
    expect(loadConfig({ XDG_CONFIG_HOME: "/tmp/nonexistent-scrynet-test" }, "/home/u")).toEqual(
      defaultConfig(),
    );
  });

  it("deep-merges partial user config over defaults", () => {
    const cfg = parseConfig({ fetch: { timeoutMs: 1200 }, headless: { enabled: false } });
    expect(cfg.fetch.timeoutMs).toBe(1200);
    expect(cfg.fetch.rateLimitPerHostMs).toBe(defaultConfig().fetch.rateLimitPerHostMs);
    expect(cfg.headless.enabled).toBe(false);
    expect(cfg.headless.thresholdChars).toBe(defaultConfig().headless.thresholdChars);
  });

  it("appends user blocklist selectors to built-in ones", () => {
    const cfg = parseConfig({ blocklist: [".my-banner"] });
    expect(cfg.blocklist).toContain(".my-banner");
    expect(cfg.blocklist.length).toBeGreaterThan(defaultConfig().blocklist.length - 1);
    expect(cfg.blocklist).toContain("[id^='google_ads']");
  });

  it("exposes the reader mirror config with defaults and overrides", () => {
    const base = defaultConfig();
    expect(base.mirror).toEqual({ enabled: true, baseUrl: "" });
    const off = parseConfig({ mirror: { enabled: false } });
    expect(off.mirror.enabled).toBe(false);
    expect(off.mirror.baseUrl).toBe("");
    const custom = parseConfig({ mirror: { baseUrl: "https://read.example/" } });
    expect(custom.mirror.baseUrl).toBe("https://read.example/");
    expect(() => parseConfig({ mirror: { baseUrl: "ftp://nope/" } })).toThrow(/mirror.baseUrl/);
  });

  it("rejects invalid config with a readable error", () => {
    expect(() => parseConfig({ fetch: { timeoutMs: "soon" } })).toThrow(/timeoutMs/);
  });

  it("rejects unknown tracking param types", () => {
    expect(() => parseConfig({ trackingParams: [42] })).toThrow(/trackingParams/);
  });

  it("reads a user config file from the XDG config dir", () => {
    const root = mkdtempSync(join(tmpdir(), "scrynet-cfg-"));
    const dir = join(root, "scrynet");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ fetch: { timeoutMs: 900 } }));
    const cfg = loadConfig({ XDG_CONFIG_HOME: root }, "/home/u");
    expect(cfg.fetch.timeoutMs).toBe(900);
  });
});
