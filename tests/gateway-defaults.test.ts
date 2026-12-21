import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  defaultConfig, normalizeConfig, serializeConfig, parseConfig, CONFIG_PRESETS,
} from "../lib/config";
import {
  HOSTED_SOCKET_GATEWAY_URL, HOSTED_SOCKET_GATEWAY_TOKEN, LOCAL_SOCKET_GATEWAY_URL,
  isHostedSocketGateway, socketGatewayMode,
} from "../lib/gateway";
import { runConversion } from "../lib/pipeline";
import { JAR2WASM_VERSION } from "../lib/backends";
import { UPDATES, updateCounts, latestUpdate } from "../lib/updates";
import { sampleBytes } from "./helpers";

// ---------------------------------------------------------------------------
// 1.1.0: the hosted socket gateway is the default for everyone, with a
// clear custom/off override — and the update log cannot drift from the
// shipped version or from CHANGELOG.md.

function runtimeJsonOf(files: Map<string, string | Uint8Array>): any {
  const raw = files.get("config/runtime.json");
  if (typeof raw !== "string") throw new Error("config/runtime.json missing or not text");
  return JSON.parse(raw);
}

describe("hosted gateway defaults (for everyone)", () => {
  it("defaultConfig carries the hosted gateway, on", () => {
    const cfg = defaultConfig();
    expect(cfg.socketGateway).toBe(HOSTED_SOCKET_GATEWAY_URL);
    expect(cfg.socketGatewayToken).toBe(HOSTED_SOCKET_GATEWAY_TOKEN);
    expect(cfg.socketGatewayEnabled).toBe(true);
    expect(socketGatewayMode(cfg)).toBe("hosted");
    expect(isHostedSocketGateway(cfg.socketGateway)).toBe(true);
    expect(isHostedSocketGateway(LOCAL_SOCKET_GATEWAY_URL)).toBe(false);
  });

  it("configs with no gateway fields at all get the hosted default", () => {
    for (const input of [{}, { limits: {} }, { bestEffort: true }]) {
      const { config, errors } = normalizeConfig(input);
      expect(errors).toEqual([]);
      expect(config.socketGateway).toBe(HOSTED_SOCKET_GATEWAY_URL);
      expect(config.socketGatewayToken).toBe(HOSTED_SOCKET_GATEWAY_TOKEN);
      expect(config.socketGatewayEnabled).toBe(true);
    }
  });

  it("an old saved config (pre-gateway-defaults) migrates to hosted on import", () => {
    // Shape produced by serializeConfig before 1.1.0 for a user who never
    // touched Networking: no socketGateway keys at all.
    const legacy = JSON.stringify({ limits: defaultConfig().limits });
    const { config, errors } = parseConfig(legacy);
    expect(errors).toEqual([]);
    expect(config.socketGateway).toBe(HOSTED_SOCKET_GATEWAY_URL);
    expect(socketGatewayMode(config)).toBe("hosted");
  });

  it("a custom gateway is preserved and gets no token unless supplied", () => {
    const local = normalizeConfig({ socketGateway: "http://127.0.0.1:8787/" });
    expect(local.config.socketGateway).toBe(LOCAL_SOCKET_GATEWAY_URL);
    expect(local.config.socketGatewayToken).toBeUndefined();
    expect(socketGatewayMode(local.config)).toBe("custom");

    const own = normalizeConfig({ socketGateway: "https://gw.example.com/api/gw/", socketGatewayToken: "mine" });
    expect(own.config.socketGateway).toBe("https://gw.example.com/api/gw");
    expect(own.config.socketGatewayToken).toBe("mine");
    expect(socketGatewayMode(own.config)).toBe("custom");
  });

  it("explicit Off clears gateway + token and round-trips through JSON", () => {
    const off = normalizeConfig({
      socketGatewayEnabled: false,
      socketGateway: HOSTED_SOCKET_GATEWAY_URL,
      socketGatewayToken: HOSTED_SOCKET_GATEWAY_TOKEN,
    });
    expect(off.config.socketGatewayEnabled).toBe(false);
    expect(off.config.socketGateway).toBeUndefined();
    expect(off.config.socketGatewayToken).toBeUndefined();
    expect(socketGatewayMode(off.config)).toBe("off");

    const roundTripped = parseConfig(serializeConfig(off.config));
    expect(roundTripped.errors).toEqual([]);
    expect(roundTripped.config.socketGatewayEnabled).toBe(false);
    expect(roundTripped.config.socketGateway).toBeUndefined();
    expect(socketGatewayMode(roundTripped.config)).toBe("off");
  });

  it("hosted default round-trips through JSON", () => {
    const { config, errors } = parseConfig(serializeConfig(defaultConfig()));
    expect(errors).toEqual([]);
    expect(config.socketGateway).toBe(HOSTED_SOCKET_GATEWAY_URL);
    expect(config.socketGatewayToken).toBe(HOSTED_SOCKET_GATEWAY_TOKEN);
    expect(config.socketGatewayEnabled).toBe(true);
  });

  it("invalid gateway/token values are reported and fall back safely", () => {
    const badScheme = normalizeConfig({ socketGateway: "ftp://gw.example.com" });
    expect(badScheme.config.socketGateway).toBe(HOSTED_SOCKET_GATEWAY_URL);
    expect(badScheme.errors.some((e) => e.includes("socketGateway"))).toBe(true);

    const badEnabled = normalizeConfig({ socketGatewayEnabled: "yes" });
    expect(badEnabled.config.socketGatewayEnabled).toBe(true);
    expect(badEnabled.errors.some((e) => e.includes("socketGatewayEnabled"))).toBe(true);
  });

  it("every preset is valid and carries a working gateway selection", () => {
    for (const preset of CONFIG_PRESETS) {
      const { config, errors } = normalizeConfig(preset.config);
      expect(errors).toEqual([]);
      expect(config.socketGateway).toBeTruthy();
      expect(config.socketGatewayEnabled).toBe(true);
    }
  });

  it("pipeline with NO config at all bakes the hosted gateway into the generated project", async () => {
    const result = await runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"), strategy: "B",
      onEvent: () => undefined,
    });
    const runtimeJson = runtimeJsonOf(result.project.files);
    expect(runtimeJson.socketGateway).toBe(HOSTED_SOCKET_GATEWAY_URL);
    expect(runtimeJson.socketGatewayToken).toBe(HOSTED_SOCKET_GATEWAY_TOKEN);
  });

  it("pipeline with an explicit Off config bakes no gateway", async () => {
    const result = await runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"), strategy: "B",
      config: normalizeConfig({ socketGatewayEnabled: false }).config,
      onEvent: () => undefined,
    });
    const runtimeJson = runtimeJsonOf(result.project.files);
    expect(runtimeJson.socketGateway).toBeUndefined();
    expect(runtimeJson.socketGatewayToken).toBeUndefined();
  });

  it("pipeline with a custom local gateway keeps it (no hosted token attached)", async () => {
    const result = await runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"), strategy: "B",
      config: normalizeConfig({ socketGateway: LOCAL_SOCKET_GATEWAY_URL }).config,
      onEvent: () => undefined,
    });
    const runtimeJson = runtimeJsonOf(result.project.files);
    expect(runtimeJson.socketGateway).toBe(LOCAL_SOCKET_GATEWAY_URL);
    expect(runtimeJson.socketGatewayToken).toBeUndefined();
  });

  it("pipeline logs the resolved gateway", async () => {
    const logs: string[] = [];
    await runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"), strategy: "B",
      onEvent: (e) => { if (e.type === "log") logs.push(e.message); },
    });
    expect(logs.some((l) => l.includes("Socket gateway:") && l.includes("hosted default"))).toBe(true);
  });
});

describe("update log registry", () => {
  it("newest entry matches the shipped version; dates descend; ids/versions unique", () => {
    expect(latestUpdate().version).toBe(JAR2WASM_VERSION);
    const versions = UPDATES.map((u) => u.version);
    expect(new Set(versions).size).toBe(versions.length);
    const ids = UPDATES.map((u) => u.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let i = 1; i < UPDATES.length; i++) {
      expect(UPDATES[i - 1].date >= UPDATES[i].date).toBe(true);
    }
  });

  it("is huge and complete: many releases, every entry fleshed out", () => {
    const counts = updateCounts();
    expect(counts.releases).toBeGreaterThanOrEqual(10);
    expect(counts.highlights).toBeGreaterThanOrEqual(50);
    for (const u of UPDATES) {
      expect(u.highlights.length).toBeGreaterThanOrEqual(4);
      expect(u.summary.length).toBeGreaterThan(80);
      expect(u.tags.length).toBeGreaterThanOrEqual(2);
      expect(/^\d+\.\d+\.\d+$/.test(u.version)).toBe(true);
      expect(/^\d{4}-\d{2}-\d{2}$/.test(u.date)).toBe(true);
    }
    // The log must tell the gateway story honestly, end to end.
    const all = UPDATES.map((u) => `${u.version} ${u.title} ${u.highlights.join(" ")}`).join("\n");
    expect(all).toMatch(/best-effort/i);
    expect(all).toMatch(/hosted gateway is the default|hosted.*default for everyone/i);
    expect(all).toMatch(/ServerSocket/);
  });

  it("CHANGELOG.md mirrors every release in the registry", () => {
    const changelog = readFileSync("CHANGELOG.md", "utf8");
    for (const u of UPDATES) {
      expect(changelog).toContain(`## [${u.version}]`);
      expect(changelog).toContain(u.title);
    }
    expect(changelog).toContain("Update Log");
  });
});
