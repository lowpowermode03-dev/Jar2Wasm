import { describe, it, expect } from "vitest";
import { unzipSync } from "fflate";
import { runSample, analyzeSample } from "./helpers";
import { buildOutputProject, zipOutputProject, outputSummary } from "../lib/output";
import { analyzePackage } from "../lib/analyze";
import { sampleBytes } from "./helpers";

const FIXED = "2026-01-01T00:00:00.000Z";

describe("output project generation", () => {
  it("strategy B (bytecode translation) produces a runnable web project", async () => {
    const r = await runSample("hello.jar");
    const project = buildOutputProject({
      report: r.report,
      strategy: "B",
      coverage: r.coverage,
      translated: r.translated,
      wasmBytes: r.wasm,
      complexity: { level: "Low", reasons: [] },
      generatedAt: FIXED,
    });
    for (const p of ["index.html", "runtime/runtime.js", "wasm/application.wasm", "src/main.js", "config/runtime.json", "diagnostics/compatibility-report.json", "README.md", "package.json"]) {
      expect(project.files.has(p), `missing ${p}`).toBe(true);
    }
    const zip = zipOutputProject(project);
    const unzipped = unzipSync(zip);
    // (determinism + timezone regression covered by the dedicated tests below)
    expect(Object.keys(unzipped)).toContain("wasm/application.wasm");
    expect(new TextDecoder().decode(unzipped["wasm/application.wasm"].subarray(0, 4))).toBe("\0asm");
    // deterministic: same input -> identical bytes
    expect(zipOutputProject(project)).toEqual(zip);
    expect(outputSummary(project).length).toBe(project.files.size);
  });

  it("strategy C (existing WASM) repackages the original module verbatim", async () => {
    const report = await analyzeSample("wasm-app.zip");
    const asset = report.wasmAssets[0];
    const wasmBytes = report.files.get(asset.path)!;
    const project = buildOutputProject({
      report,
      strategy: "C",
      wasmBytes,
      complexity: { level: "Low", reasons: [] },
      generatedAt: FIXED,
    });
    expect(project.files.has("index.html")).toBe(true);
    expect(project.files.has("diagnostics/compatibility-report.json")).toBe(true);
    const found = [...project.files.values()].find((v) => v instanceof Uint8Array && v.length === wasmBytes.length);
    expect(found).toBeDefined();
  });

  it("strategy D (assisted porting) emits a migration plan and never a fake runnable app", async () => {
    const report = await analyzePackage("project.zip", sampleBytes("project.zip"));
    const project = buildOutputProject({
      report,
      strategy: "D",
      complexity: { level: "High", reasons: ["Source-only project: no compiled classes"] },
      generatedAt: FIXED,
    });
    expect(project.files.has("MIGRATION_PLAN.md")).toBe(true);
    expect(project.files.has("wasm/application.wasm")).toBe(false);
    const plan = String(project.files.get("MIGRATION_PLAN.md"));
    expect(plan.length).toBeGreaterThan(200);
  });
});

describe("deterministic zip mtime (timezone regression)", () => {
  // fflate converts the mtime with LOCAL date fields. The old default
  // (1980-01-01T00:00:00Z) is still Dec 1979 west of UTC, so every Americas
  // user hit "[error] date not in range 1980-2099" when downloading a
  // generated project. The fixed mtime must be in-range in local time
  // everywhere and byte-identical across timezones.
  it("zips without throwing under America/New_York and matches UTC bytes", async () => {
    const r = await runSample("hello.jar");
    const project = buildOutputProject({
      report: r.report,
      strategy: "B",
      coverage: r.coverage,
      translated: r.translated,
      wasmBytes: r.wasm,
      complexity: { level: "Low", reasons: [] },
      generatedAt: FIXED,
    });
    const prevTz = process.env.TZ;
    try {
      delete process.env.TZ;
      const utcBytes = zipOutputProject(project);
      process.env.TZ = "America/New_York";
      // sanity: the regression condition really holds in this timezone
      expect(new Date("1980-01-01T00:00:00Z").getFullYear()).toBe(1979);
      const nyBytes = zipOutputProject(project);
      expect(nyBytes).toEqual(utcBytes);
      process.env.TZ = "Pacific/Kiritimati"; // UTC+14, the other extreme
      expect(zipOutputProject(project)).toEqual(utcBytes);
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }
  });
});
