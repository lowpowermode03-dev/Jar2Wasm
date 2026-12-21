import { describe, it, expect } from "vitest";
import vm from "node:vm";
import { analyzePackage } from "../lib/analyze";
import {
  buildContext, assessTranslation, translateToWasm,
  type CoverageResult, type TranslateResult,
} from "../lib/translator";
import { createHost } from "../lib/host";
import { RUNTIME_JS_SOURCE } from "../lib/runtimeTemplate";
import { sampleBytes } from "./helpers";
import { classifyApi } from "../lib/apidb";

// ---------------------------------------------------------------------------
// Headless AWT/Swing subset + Java serialization subset.
//
// guisubset.jar / serdemo.jar outputs are oracle-verbatim: captured from a
// real JVM (OpenJDK) during development, so any regression in pixel math,
// value formatting, or stream size shows up as an exact string mismatch.
// headless.jar covers APIs that throw HeadlessException on a real JVM
// (MouseInfo, Robot, JOptionPane dialogs) and asserts the documented
// synthetic behavior of the headless runtime instead.

async function translateFixture(name: string): Promise<{ coverage: CoverageResult; translated: TranslateResult }> {
  const report = await analyzePackage(name, sampleBytes(name));
  const ctx = buildContext(report.classes);
  const entry = report.mainClass!;
  const coverage = assessTranslation(ctx, entry, "main", "([Ljava/lang/String;)V");
  const translated = translateToWasm(ctx, coverage, entry, "main", "([Ljava/lang/String;)V");
  return { coverage, translated };
}

async function runWithTsHost(translated: TranslateResult): Promise<string> {
  let out = "";
  const holder: { memory: WebAssembly.Memory | null } = { memory: null };
  const host = createHost(
    () => holder.memory!,
    { write: (t, isErr) => { if (!isErr) out += t; } },
    { classNames: translated.classNames, serialMeta: translated.serialMeta }
  );
  const { instance } = await WebAssembly.instantiate(translated.wasm as BufferSource, { env: host });
  holder.memory = instance.exports.memory as WebAssembly.Memory;
  (instance.exports.run as () => void)();
  return out;
}

async function runWithGeneratedRuntime(translated: TranslateResult): Promise<string> {
  const sandbox: Record<string, unknown> = { console, TextEncoder, TextDecoder, BigInt, atob, btoa };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(RUNTIME_JS_SOURCE, sandbox);
  const rt = (sandbox as { Jar2WasmRuntime: { createHost: Function } }).Jar2WasmRuntime;
  let out = "";
  const holder: { memory: WebAssembly.Memory | null } = { memory: null };
  const host = rt.createHost(
    () => holder.memory,
    { write: (t: string, isErr: boolean) => { if (!isErr) out += t; } },
    { classNames: translated.classNames, serialMeta: translated.serialMeta }
  );
  const { instance } = await WebAssembly.instantiate(translated.wasm as BufferSource, { env: host });
  holder.memory = instance.exports.memory as WebAssembly.Memory;
  (instance.exports.run as () => void)();
  return out;
}

// Captured from OpenJDK: BufferedImage set/getRGB, Graphics fillRect/drawLine
// pixel readback, Canvas geometry + background, Color decode/equals,
// Rectangle/Insets fields and toString, AffineTransform translate/scale/
// determinant, BorderLayout region constants (getstatic pseudo strings) and
// gaps, JOptionPane.YES_NO_OPTION (getstatic pseudo int), JFileChooser
// selected-file state, FileNameExtensionFilter accept/description, and
// UIManager put/get round-trip.
const GUI_ORACLE = [
  "1122867", "4", "3", "16711680", "16711680", "10", "20", "255", "255", "true",
  "255", "3", "true", "java.awt.Rectangle[x=1,y=2,width=3,height=4]", "1",
  "java.awt.Insets[top=1,left=2,bottom=3,right=4]", "2.0", "2.0", "6.0",
  "North", "Center", "5", "7", "0", "null", "x.txt", "true", "false",
  "Text files", "null", "v1", "42", "gui-done",
].join("\n") + "\n";

// Captured from OpenJDK: 121-byte stream for the SerPoint graph (+ int +
// string), AC ED 00 05 magic, then field values after round-trip
// (transient secret reads back 0).
const SER_ORACLE = [
  "121", "172", "237", "0", "5", "42", "hello", "1234567890123", "2.5", "0",
  "777", "str-val",
].join("\n") + "\n";

describe("headless GUI subset (guisubset.jar)", () => {
  it("coverage accepts the fixture in strict mode", async () => {
    const { coverage } = await translateFixture("guisubset.jar");
    expect(coverage.ok, JSON.stringify(coverage.reasons.slice(0, 5), null, 1)).toBe(true);
  });

  it("TS host output matches the JVM oracle verbatim", async () => {
    const { translated } = await translateFixture("guisubset.jar");
    expect(await runWithTsHost(translated)).toBe(GUI_ORACLE);
  });

  it("generated runtime output matches the JVM oracle verbatim", async () => {
    const { translated } = await translateFixture("guisubset.jar");
    expect(await runWithGeneratedRuntime(translated)).toBe(GUI_ORACLE);
  });
});

describe("serialization subset (serdemo.jar)", () => {
  it("coverage accepts the fixture in strict mode", async () => {
    const { coverage } = await translateFixture("serdemo.jar");
    expect(coverage.ok, JSON.stringify(coverage.reasons.slice(0, 5), null, 1)).toBe(true);
  });

  it("serialMeta is emitted for the guest data class", async () => {
    const { translated } = await translateFixture("serdemo.jar");
    const meta = translated.serialMeta["SerPoint"]!;
    expect(meta).toBeTruthy();
    expect(meta.super).toBeNull(); // java/lang/Object is encoded via the null link
    const fields = Object.fromEntries(meta.fields.map((f) => [f.name, f]));
    expect(fields.x.tc).toBe("I");
    expect(fields.name.tc).toBe("Ljava/lang/String;");
    expect(fields.stamp.tc).toBe("J");
    expect(fields.secret.transient).toBe(true);
    expect(fields.secret.tc).toBe("I");
  });

  it("TS host round-trips and matches the JVM oracle (incl. stream size)", async () => {
    const { translated } = await translateFixture("serdemo.jar");
    expect(await runWithTsHost(translated)).toBe(SER_ORACLE);
  });

  it("generated runtime round-trips and matches the JVM oracle", async () => {
    const { translated } = await translateFixture("serdemo.jar");
    expect(await runWithGeneratedRuntime(translated)).toBe(SER_ORACLE);
  });
});

describe("reading genuine JVM streams (serread.jar)", () => {
  // The fixture embeds the exact 121 bytes OpenJDK produced for the serdemo
  // graph (JVM field order + TC_BLOCKDATA primitives + computed SUID, which
  // this reader intentionally does not validate). Output must match the JVM.
  const EXPECTED = ["42", "hello", "1234567890123", "2.5", "0", "777", "str-val"].join("\n") + "\n";

  it("coverage accepts the fixture in strict mode", async () => {
    const { coverage } = await translateFixture("serread.jar");
    expect(coverage.ok, JSON.stringify(coverage.reasons.slice(0, 5))).toBe(true);
  });

  it("TS host reads JVM bytes verbatim", async () => {
    const { translated } = await translateFixture("serread.jar");
    expect(await runWithTsHost(translated)).toBe(EXPECTED);
  });

  it("generated runtime reads JVM bytes verbatim", async () => {
    const { translated } = await translateFixture("serread.jar");
    expect(await runWithGeneratedRuntime(translated)).toBe(EXPECTED);
  });
});

describe("headless device/dialog APIs (headless.jar)", () => {
  // Documented synthetic values: 1 mouse button, pointer at (0,0) device 0,
  // blank 5x4 screen capture, black pixel, JOptionPane YES (0) / empty
  // input, synchronous invokeLater, EDT flag true.
  const EXPECTED = ["1", "0", "0", "5", "0", "0", "", "after-input", "task-ran", "true"].join("\n") + "\n";

  it("coverage accepts the fixture in strict mode", async () => {
    const { coverage } = await translateFixture("headless.jar");
    expect(coverage.ok, JSON.stringify(coverage.reasons.slice(0, 5), null, 1)).toBe(true);
  });

  it("TS host produces the documented synthetic values", async () => {
    const { translated } = await translateFixture("headless.jar");
    expect(await runWithTsHost(translated)).toBe(EXPECTED);
  });

  it("generated runtime produces the documented synthetic values", async () => {
    const { translated } = await translateFixture("headless.jar");
    expect(await runWithGeneratedRuntime(translated)).toBe(EXPECTED);
  });
});

describe("analyzer + apidb classification", () => {
  it("GUI usage is a warning, not a blocker", async () => {
    const report = await analyzePackage("guisubset.jar", sampleBytes("guisubset.jar"));
    const gui = report.apiFindings.find((f) => f.category.startsWith("GUI"));
    expect(gui).toBeTruthy();
    expect(gui!.severity).toBe("warning");
    expect(report.apiFindings.some((f) => f.severity === "blocker" && f.api.startsWith("java/awt/"))).toBe(false);
  });

  it("serialization streams are a warning, not a blocker", async () => {
    const report = await analyzePackage("serdemo.jar", sampleBytes("serdemo.jar"));
    const ser = report.apiFindings.find((f) => f.category.startsWith("Java serialization"));
    expect(ser).toBeTruthy();
    expect(ser!.severity).toBe("warning");
  });

  it("apidb marks the implemented classes hosted", () => {
    for (const cls of [
      "java/awt/image/BufferedImage", "java/awt/Canvas", "java/awt/Graphics",
      "java/awt/Color", "java/awt/Rectangle", "java/awt/Insets",
      "java/awt/geom/AffineTransform", "java/awt/MouseInfo", "java/awt/PointerInfo",
      "java/awt/Robot", "java/awt/BorderLayout", "javax/swing/JOptionPane",
      "javax/swing/UIManager", "javax/swing/JFileChooser",
      "javax/swing/filechooser/FileNameExtensionFilter", "javax/swing/SwingUtilities",
      "java/io/ObjectOutputStream", "java/io/ObjectInputStream", "java/io/Serializable",
    ]) {
      expect(classifyApi(cls)!.native, cls).toBe("hosted");
    }
    expect(classifyApi("java/awt/Frame")!.native).toBe("unsupported");
    expect(classifyApi("javax/swing/JButton")!.native).toBe("unsupported");
  });
});
