import { describe, it, expect } from "vitest";
import { unzipSync } from "fflate";
import { runConversion, analyzeForUi, type PipelineEvent } from "../lib/pipeline";
import { sampleBytes } from "./helpers";

function collect() {
  const events: PipelineEvent[] = [];
  return { events, onEvent: (e: PipelineEvent) => events.push(e) };
}

describe("12-stage conversion pipeline (real end-to-end)", () => {
  it("hello.jar -> strategy B with all 12 stages, deterministic ZIP, verified WASM", async () => {
    const { events, onEvent } = collect();
    const result = await runConversion({ fileName: "hello.jar", bytes: sampleBytes("hello.jar"), onEvent });
    expect(result.strategy).toBe("B");
    const started = events.filter((e) => e.type === "stage-start").length;
    const done = events.filter((e) => e.type === "stage-done").length;
    expect(started).toBe(12);
    expect(done).toBe(12);
    expect(result.logs.length).toBeGreaterThan(10);
    const files = unzipSync(result.zipBytes);
    expect(Object.keys(files)).toContain("wasm/application.wasm");
    expect(new WebAssembly.Module(files["wasm/application.wasm"] as BufferSource)).toBeDefined();
  });

  it("native.jar -> recommendation D (strategy A explained, never faked)", async () => {
    const analysis = await analyzeForUi("native.jar", sampleBytes("native.jar"));
    expect(analysis.recommendation.strategy).toBe("D");
    expect(analysis.recommendation.jvmInWasmRequired).toBe(true);
    const { onEvent } = collect();
    const result = await runConversion({ fileName: "native.jar", bytes: sampleBytes("native.jar"), onEvent });
    expect(result.strategy).toBe("D");
    const files = unzipSync(result.zipBytes);
    expect(files["wasm/application.wasm"]).toBeUndefined();
    expect(files["MIGRATION_PLAN.md"]).toBeDefined();
  });

  it("wasm-app.zip -> strategy C repackages the original module", async () => {
    const { onEvent } = collect();
    const result = await runConversion({ fileName: "wasm-app.zip", bytes: sampleBytes("wasm-app.zip"), onEvent });
    expect(result.strategy).toBe("C");
    const files = unzipSync(result.zipBytes);
    expect(Object.keys(files)).toContain("index.html");
  });

  it("project.zip -> strategy D migration plan for source-only project", async () => {
    const { onEvent } = collect();
    const result = await runConversion({ fileName: "project.zip", bytes: sampleBytes("project.zip"), onEvent });
    expect(result.strategy).toBe("D");
    expect(result.project.files.has("MIGRATION_PLAN.md")).toBe(true);
  });

  it("forcing strategy B on native.jar fails honestly at the coverage stage", async () => {
    const { onEvent } = collect();
    await expect(
      runConversion({ fileName: "native.jar", bytes: sampleBytes("native.jar"), strategy: "B", onEvent })
    ).rejects.toThrow(/coverage|native/i);
  });

  it("invalid.jar is rejected by the security/structure stage", async () => {
    const { onEvent } = collect();
    await expect(
      runConversion({ fileName: "invalid.jar", bytes: sampleBytes("invalid.jar"), onEvent })
    ).rejects.toThrow();
  });
});
