import { describe, it, expect } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { parseCentralDirectory, checkArchiveSecurity, DEFAULT_LIMITS, type ZipEntryInfo } from "../lib/zipinspect";
import { inspectWasmModule } from "../lib/wasminfo";
import { sampleBytes, analyzeSample } from "./helpers";

function zipOf(files: Record<string, string | Uint8Array>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(files)) entries[k] = typeof v === "string" ? strToU8(v) : v;
  return zipSync(entries);
}

function codes(findings: { code: string }[]): string[] {
  return findings.map((f) => f.code);
}

describe("archive security validation", () => {
  it("accepts a benign archive", () => {
    const bytes = zipOf({ "META-INF/MANIFEST.MF": "Main-Class: A\n\n", "A.class": new Uint8Array([1, 2, 3]) });
    const findings = checkArchiveSecurity(parseCentralDirectory(bytes));
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it("rejects ZIP-Slip path traversal entries", () => {
    const bytes = zipOf({ "../evil.txt": "x", "ok.txt": "y" });
    const findings = checkArchiveSecurity(parseCentralDirectory(bytes));
    expect(findings.some((f) => /TRAVERSAL|PATH/i.test(f.code + " " + f.message))).toBe(true);
  });

  it("rejects duplicate entries", () => {
    const mk = (): ZipEntryInfo => ({
      name: "a.txt", method: 0, compressedSize: 1, uncompressedSize: 1,
      crc32: 0, flags: 0, encrypted: false, localHeaderOffset: 0,
      externalAttributes: 0, isDirectory: false,
    });
    const findings = checkArchiveSecurity({ entries: [mk(), mk()], totalCompressed: 2, totalUncompressed: 2, comment: "" });
    expect(findings.some((f) => /DUPLICATE/.test(f.code))).toBe(true);
  });

  it("accepts archives with very many entries (no entry-count limit)", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 5000; i++) many[`dir${i % 50}/f${i}.txt`] = "x";
    const findings = checkArchiveSecurity(parseCentralDirectory(zipOf(many)), DEFAULT_LIMITS);
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(codes(findings)).not.toContain("TOO_MANY_ENTRIES");
  });

  it("flags encrypted entries", () => {
    const e: ZipEntryInfo = {
      name: "secret.txt", method: 0, compressedSize: 4, uncompressedSize: 4,
      crc32: 0, flags: 1, encrypted: true, localHeaderOffset: 0,
      externalAttributes: 0, isDirectory: false,
    };
    const findings = checkArchiveSecurity({ entries: [e], totalCompressed: 4, totalUncompressed: 4, comment: "" });
    expect(findings.some((f) => /ENCRYPT/.test(f.code))).toBe(true);
  });

  it("rejects non-ZIP bytes", () => {
    expect(() => parseCentralDirectory(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow();
  });

  it("rejects truncated ZIPs", () => {
    const good = sampleBytes("hello.jar");
    const truncated = good.subarray(0, Math.floor(good.length / 2));
    expect(() => parseCentralDirectory(truncated)).toThrow();
  });
});

describe("WASM module inspection", () => {
  it("validates the sample wasm asset and lists its exports", async () => {
    const r = await analyzeSample("wasm-app.zip");
    const asset = r.wasmAssets[0];
    const bytes = r.files.get(asset.path);
    expect(bytes).toBeDefined();
    const info = inspectWasmModule(bytes!);
    expect(info.valid).toBe(true);
    expect(info.exports).toContain("memory");
    expect(info.hasMemory).toBe(true);
  });

  it("rejects non-WASM bytes", () => {
    const info = inspectWasmModule(strToU8("not a wasm file at all........"));
    expect(info.valid).toBe(false);
  });
});
