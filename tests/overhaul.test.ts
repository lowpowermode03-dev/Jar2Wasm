import { describe, it, expect } from "vitest";
import { analyzeSample, sampleBytes, runSample } from "./helpers";
import {
  analyzeForUi, runConversion, recommendStrategy, ConversionError,
} from "../lib/pipeline";
import { buildContext } from "../lib/translator";
import { BACKENDS, backendById, selectBackend, assessTeaVm, buildInfo } from "../lib/backends";
import { classifyApi, summarizeApiSupport } from "../lib/apidb";
import {
  detectProjectStructure, parseBuildCoordinates, nestedArchiveTree, countNestedNodes,
} from "../lib/projectdetect";
import { summarizeReportLike, compareSummaries } from "../lib/compare";
import { serializableReport } from "../lib/output";
import { verifyConversion, verificationOk, verificationSummary } from "../lib/verify";
import { buildDependencyGraph } from "../lib/depgraph";
import { summarizeClass, instructionInventory } from "../lib/classinfo";
import { defaultConfig, serializeConfig, parseConfig, normalizeConfig, HARD_CAPS } from "../lib/config";
import { inspectWasmModuleDeep } from "../lib/wasminfo";
import { DEFAULT_LIMITS } from "../lib/zipinspect";

const noop = () => undefined;

describe("backend registry & selection", () => {
  it("registers native/teavm/wasm-package/jvm-wasm/report with honest availability", () => {
    expect(BACKENDS.map((b) => b.id)).toEqual(["native", "teavm", "wasm-package", "jvm-wasm", "report"]);
    expect(backendById("native").available).toBe(true);
    expect(backendById("native").strategy).toBe("B");
    const teavm = backendById("teavm");
    expect(teavm.available).toBe(false);
    expect(teavm.unavailableReason).toMatch(/cannot execute inside this browser tab/i);
    expect(backendById("jvm-wasm").available).toBe(false);
    expect(buildInfo().teavm).toMatch(/not bundled/i);
  });

  it("selects native for hello.jar, wasm-package for wasm-app.zip, report for source projects", async () => {
    const hello = await analyzeSample("hello.jar");
    const helloCtx = buildContext(hello.classes);
    const selHello = selectBackend(hello, recommendStrategy(hello, helloCtx));
    expect(selHello.primary.backend.id).toBe("native");
    expect(selHello.primary.eligible).toBe(true);

    const wasmApp = await analyzeSample("wasm-app.zip");
    const selWasm = selectBackend(wasmApp, recommendStrategy(wasmApp));
    expect(selWasm.primary.backend.id).toBe("wasm-package");

    const proj = await analyzeSample("project.zip");
    const selProj = selectBackend(proj, recommendStrategy(proj));
    expect(selProj.primary.backend.id).toBe("report");

    // TeaVM is always assessed, always unavailable here, with reasons.
    const teavm = selHello.assessments.find((a) => a.backend.id === "teavm")!;
    expect(teavm.backend.available).toBe(false);
    expect(teavm.reasons.join(" ")).toMatch(/browser build/i);
  });

  it("assessTeaVm: pure bytecode is a candidate; JNI apps are not", async () => {
    const hello = await analyzeSample("hello.jar");
    expect(assessTeaVm(hello).eligible).toBe(true);
    const native = await analyzeSample("native.jar");
    const a = assessTeaVm(native);
    expect(a.eligible).toBe(false);
    expect(a.reasons.join(" ")).toMatch(/native/i);
  });
});

describe("API compatibility database", () => {
  it("classifies with longest-prefix wins", () => {
    expect(classifyApi("java/util/ArrayList")?.native).toBe("hosted");
    expect(classifyApi("java/util/Date")?.native).toBe("unsupported");
    expect(classifyApi("java/util/concurrent/Foo")?.native).toBe("unsupported");
    expect(classifyApi("java/time/Instant")?.native).toBe("unsupported");
    expect(classifyApi("java/time/Instant")?.teavm).toBe("hosted");
    expect(classifyApi("java/lang/String")?.native).toBe("hosted");
    expect(classifyApi("java/io/ByteArrayOutputStream")?.native).toBe("hosted");
    expect(classifyApi("java/io/File")?.native).toBe("hosted");
    expect(classifyApi("java/net/URL")?.native).toBe("hosted");
    expect(classifyApi("java/awt/Point")?.native).toBe("hosted");
    expect(classifyApi("java/net/Socket")?.native).toBe("unsupported");
    expect(classifyApi("java/util/regex/Pattern")?.native).toBe("unsupported");
    expect(classifyApi("org/example/Widget")).toBeNull();
  });

  it("summarizeApiSupport counts statuses and unsupported areas", () => {
    const s = summarizeApiSupport([
      "java/util/ArrayList", "java/lang/String", "java/time/Instant", "java/io/File", "com/acme/Thing",
    ]);
    expect(s.total).toBe(5);
    expect(s.hosted).toBe(3);
    expect(s.unsupported).toBe(1);
    expect(s.unknown).toBe(1);
    expect(s.unsupportedAreas.length).toBe(1);
  });

  it("apis.jar triggers date-time, regex and serialization findings", async () => {
    const r = await analyzeSample("apis.jar");
    const cats = r.apiFindings.map((f) => f.category);
    expect(cats.some((c) => c.startsWith("Date & time"))).toBe(true);
    expect(cats.some((c) => c.startsWith("Regular expressions"))).toBe(true);
    expect(cats.some((c) => c.startsWith("Java serialization"))).toBe(true);
    expect(r.apiFindings.some((f) => f.severity === "blocker" && f.api.includes("ObjectOutputStream"))).toBe(true);
  });
});

describe("project structure detection", () => {
  it("maven-project.zip: layout, coordinates, dependency scopes", async () => {
    const r = await analyzeSample("maven-project.zip");
    expect(r.kind).toBe("zip-java-project");
    const paths = r.zip!.entries.map((e) => e.name);
    const structure = detectProjectStructure(paths);
    expect(structure.layout).toBe("maven");
    expect(structure.buildTool).toBe("maven");
    expect(structure.hasSrcMainJava).toBe(true);
    expect(structure.hasSrcMainResources).toBe(true);
    expect(structure.hasTestSources).toBe(true);
    expect(structure.packageRoots).toContain("com");

    const build = parseBuildCoordinates(r.files);
    expect(build.maven?.artifactId).toBe("demo-app");
    expect(build.maven?.version).toBe("1.2.0");
    expect(build.maven?.packaging).toBe("jar");
    expect(build.maven?.parent?.artifactId).toBe("spring-boot-starter-parent");

    const gson = r.dependencies.find((d) => d.name.includes("gson"));
    expect(gson?.version).toBe("2.10.1");
    expect(gson?.scope).toBe("compile");
    const junit = r.dependencies.find((d) => d.name.includes("junit"));
    expect(junit?.scope).toBe("test");
  });

  it("gradle-project.zip: layout, modules, toolchain, scopes", async () => {
    const r = await analyzeSample("gradle-project.zip");
    const paths = r.zip!.entries.map((e) => e.name);
    const structure = detectProjectStructure(paths);
    expect(structure.layout).toBe("gradle");
    const build = parseBuildCoordinates(r.files);
    expect(build.gradleRootName).toBe("shop");
    expect(build.gradleModules).toContain(":core");
    expect(build.gradleModules).toContain(":app");
    expect(r.javaVersion).toBe("Java 21");
    const gson = r.dependencies.find((d) => d.name.includes("gson"));
    expect(gson?.scope).toBe("implementation");
  });

  it("nested.jar: recursive inspection reaches depth 2 with main classes", async () => {
    const r = await analyzeSample("nested.jar");
    const tree = nestedArchiveTree(r.files);
    expect(countNestedNodes(tree)).toBe(3);
    const inner = tree.find((n) => n.path.endsWith("lib/inner.jar"))!;
    expect(inner.mainClass).toBe("InnerMain");
    expect(inner.classCount).toBeGreaterThanOrEqual(1);
    const deep = inner.children.find((n) => n.path.endsWith("lib/deep.jar"))!;
    expect(deep.mainClass).toBe("DeepMain");
    expect(deep.depth).toBe(1);
  });

  it("nested.jar still translates and runs (outer layer only)", async () => {
    const r = await runSample("nested.jar");
    expect(r.output).toBe("outer\n");
  });
});

describe("archive comparison", () => {
  it("diffs classes and metadata between two reports", async () => {
    const a = summarizeReportLike((await analyzeSample("hello.jar")) as unknown as Record<string, unknown>);
    const b = summarizeReportLike((await analyzeSample("loop.jar")) as unknown as Record<string, unknown>);
    const diff = compareSummaries(a, b);
    expect(diff.metadata.some((m) => m.field === "Main-Class")).toBe(true);
    expect(diff.classesAdded.length + diff.classesRemoved.length).toBeGreaterThan(0);
  });

  it("identical summaries produce an empty diff; JSON reports summarize too", async () => {
    const hello = await analyzeSample("hello.jar");
    const live = summarizeReportLike(hello as unknown as Record<string, unknown>);
    const json = summarizeReportLike(serializableReport(hello) as unknown as Record<string, unknown>);
    expect(json.classes).toEqual(live.classes);
    const diff = compareSummaries(live, json);
    expect(diff.classesAdded).toEqual([]);
    expect(diff.classesRemoved).toEqual([]);
    expect(diff.metadata).toEqual([]);
    expect(diff.depsVersionChanged).toEqual([]);
  });
});

describe("verification center", () => {
  it("hello.jar conversion passes verification", async () => {
    const result = await runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"), onEvent: noop,
    });
    expect(result.backend).toBe("native");
    expect(result.verification.length).toBeGreaterThanOrEqual(5);
    expect(verificationOk(result.verification)).toBe(true);
    expect(verificationSummary(result.verification)).toMatch(/0 failed/);
    expect(result.stageDurationsMs).toHaveLength(12);
    expect(result.toolVersions.jar2wasm).toBeTruthy();
  });

  it("strategy D artifact verifies as honestly non-executable", async () => {
    const result = await runConversion({
      fileName: "native.jar", bytes: sampleBytes("native.jar"), strategy: "D", onEvent: noop,
    });
    expect(verificationOk(result.verification)).toBe(true);
    const wasmCheck = result.verification.find((c) => c.id === "wasm-present")!;
    expect(wasmCheck.status).toBe("pass");
    expect(wasmCheck.detail).toMatch(/no \.wasm/i);
  });

  it("tampered output fails the archive-integrity check", async () => {
    const hello = await analyzeSample("hello.jar");
    const checks = verifyConversion({
      strategy: "B", report: hello, zipBytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      translatedWasm: null,
    });
    expect(checks.find((c) => c.id === "archive-integrity")?.status).toBe("fail");
    expect(verificationOk(checks)).toBe(false);
  });
});

describe("pipeline cancellation, backend guard and limits", () => {
  it("pre-cancelled conversion stops immediately", async () => {
    await expect(runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"),
      signal: { cancelled: true }, onEvent: noop,
    })).rejects.toThrowError(ConversionError);
    await expect(runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"),
      signal: { cancelled: true }, onEvent: noop,
    })).rejects.toThrow(/cancelled/i);
  });

  it("teavm backend is refused honestly instead of faked", async () => {
    await expect(runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"),
      backend: "teavm", onEvent: noop,
    })).rejects.toThrow(/not available in this browser build/i);
  });

  it("custom tiny archive limits reject at the security stage", async () => {
    await expect(runConversion({
      fileName: "hello.jar", bytes: sampleBytes("hello.jar"),
      limits: { ...DEFAULT_LIMITS, maxTotalUncompressed: 64 },
      onEvent: noop,
    })).rejects.toThrow(/security|rejected|limit/i);
  });
});

describe("WASM deep inspection, dependency graph, class inspector", () => {
  it("deep-inspects a translated module (sections, functions, memory)", async () => {
    const r = await runSample("hello.jar");
    const deep = inspectWasmModuleDeep(r.translated.wasm);
    expect(deep.valid).toBe(true);
    const names = deep.sections.map((s) => s.name);
    expect(names).toContain("memory");
    expect(names).toContain("code");
    expect(names).toContain("import");
    expect(deep.definedFunctions).toBeGreaterThan(0);
    expect(deep.importedFunctions).toBeGreaterThan(0);
    expect(deep.memoryCount).toBeGreaterThanOrEqual(1);
  });

  it("builds the dependency graph (internal shapes + external JDK refs)", async () => {
    const shapes = await analyzeSample("shapes.jar");
    const g = buildDependencyGraph(shapes.classes);
    expect(g.internalClassCount).toBe(3);
    expect(g.edges.length).toBeGreaterThan(0);
    expect(g.externalReferenceCount).toBeGreaterThan(0);

    const coll = await analyzeSample("collections.jar");
    const g2 = buildDependencyGraph(coll.classes);
    expect(g2.nodes.some((n) => n.name === "java/util/ArrayList" && !n.internal)).toBe(true);
  });

  it("summarizes classes and inventories instructions incl. native methods", async () => {
    const hello = await analyzeSample("hello.jar");
    const cf = [...hello.classes.values()][0];
    const summary = summarizeClass(cf);
    expect(summary.methods.some((m) => m.name === "main")).toBe(true);
    expect(summary.totalInstructions).toBeGreaterThan(0);

    const inv = instructionInventory(hello.classes);
    expect(inv.totalInstructions).toBeGreaterThan(0);
    expect(inv.refused).toEqual([]);

    const nat = await analyzeSample("native.jar");
    const invN = instructionInventory(nat.classes);
    expect(invN.nativeMethodCount).toBe(1);
  });
});

describe("conversion config", () => {
  it("round-trips through JSON", () => {
    const cfg = defaultConfig();
    const { config, errors } = parseConfig(serializeConfig(cfg));
    expect(errors).toEqual([]);
    expect(config.limits).toEqual(cfg.limits);
  });

  it("clamps out-of-range values and reports adjustments", () => {
    const { config, errors } = normalizeConfig({
      limits: { maxTotalUncompressed: Number.MAX_SAFE_INTEGER, maxCompressionRatio: "lots" },
      initialPages: 0,
    });
    expect(config.limits.maxTotalUncompressed).toBe(HARD_CAPS.maxTotalUncompressed);
    expect(config.limits.maxCompressionRatio).toBe(DEFAULT_LIMITS.maxCompressionRatio);
    expect(config.initialPages).toBe(1); // 0 clamped up to the minimum page count
    expect(errors.length).toBeGreaterThan(0);
  });

  it("invalid JSON falls back to defaults with an error note", () => {
    const { config, errors } = parseConfig("{not json");
    expect(config.limits).toEqual(DEFAULT_LIMITS);
    expect(errors.join(" ")).toMatch(/invalid json/i);
  });
});

describe("apis.jar honest routing", () => {
  it("recommends strategy D (coverage refuses unsupported JDK surface)", async () => {
    const analysis = await analyzeForUi("apis.jar", sampleBytes("apis.jar"));
    expect(analysis.recommendation.strategy).toBe("D");
  });
});
