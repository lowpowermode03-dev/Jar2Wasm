import { describe, it, expect } from "vitest";
import { sampleBytes, analyzeSample } from "./helpers";

// Fixtures come from scripts/make-samples.mjs; runnable samples were
// verified against a real JVM oracle (expected outputs in translator.test.ts).

describe("package analysis of sample JARs/ZIPs", () => {
  it("hello.jar: main class, Java version, counts", async () => {
    const r = await analyzeSample("hello.jar");
    expect(r.kind).toBe("jar");
    expect(r.mainClass).toBe("HelloWorld");
    expect(r.javaVersion).toBe("Java 8");
    expect(r.classCount).toBe(1);
    expect(r.fileSize).toBe(sampleBytes("hello.jar").length);
    expect(r.bytecodeVersions[0]?.major).toBe(52);
  });

  it("shapes.jar: multiple classes", async () => {
    const r = await analyzeSample("shapes.jar");
    expect(r.mainClass).toBe("Main2");
    expect(r.javaVersion).toBe("Java 8");
    expect(r.classCount).toBe(3);
  });

  it("concat.jar: Java 21 bytecode (major 65)", async () => {
    const r = await analyzeSample("concat.jar");
    expect(r.javaVersion).toBe("Java 21");
    expect(r.bytecodeVersions[0]?.major).toBe(65);
  });

  it("resources.jar: non-class resources are counted", async () => {
    const r = await analyzeSample("resources.jar");
    expect(r.resourceCount).toBeGreaterThanOrEqual(2);
  });

  it("native.jar: native library + blocker findings reported", async () => {
    const r = await analyzeSample("native.jar");
    expect(r.nativeLibraries.length).toBeGreaterThanOrEqual(1);
    expect(r.nativeLibraries.join(" ")).toMatch(/\.so$/);
    const blockers = r.apiFindings.filter((f) => f.severity === "blocker");
    expect(blockers.length).toBeGreaterThanOrEqual(1);
  });

  it("wasm-app.zip: existing WASM detected and validated", async () => {
    const r = await analyzeSample("wasm-app.zip");
    expect(r.kind).toBe("zip-wasm-app");
    expect(r.wasmAssets.length).toBeGreaterThanOrEqual(1);
    const w = r.wasmAssets[0];
    expect(w.valid).toBe(true);
    expect(w.exports).toContain("memory");
  });

  it("project.zip: Maven source project detected", async () => {
    const r = await analyzeSample("project.zip");
    expect(r.kind).toBe("zip-java-project");
    expect(r.buildFiles.some((b) => b.endsWith("pom.xml"))).toBe(true);
    expect(r.sourceFiles.length).toBeGreaterThanOrEqual(1);
  });

  it("invalid.jar: garbage bytes are rejected, not silently accepted", async () => {
    await expect(analyzeSample("invalid.jar")).rejects.toThrow();
  });
});
