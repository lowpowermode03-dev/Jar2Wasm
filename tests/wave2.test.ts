import { describe, it, expect } from "vitest";
import { analyzeSample } from "./helpers";
import { sha256Hex, shortHash } from "../lib/fingerprint";
import { shannonEntropy, suspiciousRatioEntries } from "../lib/zipinspect";
import { entryCandidates, stringConstants, unreachableInternalClasses } from "../lib/classinfo";
import { buildMigrationMarkdown } from "../lib/migrationmd";
import { CONFIG_PRESETS, normalizeConfig, HARD_CAPS } from "../lib/config";
import { FEATURES, featureCounts } from "../lib/features";

describe("fingerprint", () => {
  it("matches the FIPS SHA-256 test vector for \"abc\"", async () => {
    const hex = await sha256Hex(new TextEncoder().encode("abc"));
    expect(hex).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(shortHash(hex)).toBe("ba7816bf8f01…");
  });

  it("same bytes → same hash; different bytes → different hash", async () => {
    const a = await sha256Hex(new Uint8Array([1, 2, 3]));
    const b = await sha256Hex(new Uint8Array([1, 2, 3]));
    const c = await sha256Hex(new Uint8Array([1, 2, 4]));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("entropy & ratio anomalies", () => {
  it("entropy: empty 0, constant bytes ~0, pseudo-random near 8", () => {
    expect(shannonEntropy(new Uint8Array([]))).toBe(0);
    expect(shannonEntropy(new Uint8Array(1000))).toBe(0);
    let seed = 42;
    const rnd = new Uint8Array(8192);
    for (let i = 0; i < rnd.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      rnd[i] = seed >>> 16;
    }
    expect(shannonEntropy(rnd)).toBeGreaterThan(7.5);
  });

  it("flags extreme ratios and zero-compressed entries only", () => {
    const mk = (name: string, compressedSize: number, uncompressedSize: number) => ({
      name, method: 8, compressedSize, uncompressedSize, crc32: 0, flags: 0,
      encrypted: false, localHeaderOffset: 0, externalAttributes: 0, isDirectory: false,
    });
    const flags = suspiciousRatioEntries([
      mk("normal.txt", 1000, 2000),
      mk("bomb.bin", 100, 100_000),
      mk("sneaky.bin", 0, 5000),
      mk("dir/", 0, 0),
    ]);
    expect(flags.map((f) => f.name)).toEqual(["sneaky.bin", "bomb.bin"]);
    expect(flags[0].ratio).toBe(Infinity);
  });
});

describe("class-inspection helpers", () => {
  it("entryCandidates finds HelloWorld in hello.jar", async () => {
    const r = await analyzeSample("hello.jar");
    const cands = entryCandidates(r.classes);
    expect(cands.length).toBeGreaterThanOrEqual(1);
    expect(cands).toContain(r.mainClass);
  });

  it("stringConstants extracts literal strings from hello/collections", async () => {
    const hello = await analyzeSample("hello.jar");
    const hs = stringConstants(hello.classes);
    expect(hs.length).toBeGreaterThan(0);
    expect(hs.some((s) => s.toLowerCase().includes("hello"))).toBe(true);

    const coll = await analyzeSample("collections.jar");
    expect(stringConstants(coll.classes).length).toBeGreaterThan(20);
  });

  it("unreachableInternalClasses with no roots returns every class", async () => {
    const r = await analyzeSample("shapes.jar");
    const un = unreachableInternalClasses(r.classes, []);
    expect(un).toHaveLength(r.classCount);
  });

  it("unreachableInternalClasses from the entry reaches the hierarchy", async () => {
    const r = await analyzeSample("shapes.jar");
    const un = unreachableInternalClasses(r.classes, [r.mainClass ?? ""]);
    // shapes.jar is a tight hierarchy demo: everything should be reached.
    expect(un).toEqual([]);
  });
});

describe("migration checklist generator", () => {
  it("apis.jar checklist names the serialization blocker and unsupported areas", async () => {
    const r = await analyzeSample("apis.jar");
    const md = buildMigrationMarkdown(r);
    expect(md).toContain("Migration checklist — apis.jar");
    expect(md).toContain("ObjectOutputStream");
    expect(md).toContain("Unsupported API areas");
  });

  it("clean hello.jar checklist says so", async () => {
    const r = await analyzeSample("hello.jar");
    const md = buildMigrationMarkdown(r);
    expect(md).toContain("HelloWorld");
    expect(md).toContain("may already convert");
  });
});

describe("config presets", () => {
  it("registers strict/default/lenient within hard caps, already normalized", () => {
    expect(CONFIG_PRESETS.map((p) => p.id)).toEqual(["strict", "default", "lenient"]);
    const byId = Object.fromEntries(CONFIG_PRESETS.map((p) => [p.id, p.config]));
    expect(byId.strict.limits.maxTotalUncompressed).toBeLessThan(byId.default.limits.maxTotalUncompressed);
    expect(byId.strict.limits.maxCompressionRatio).toBeLessThan(byId.default.limits.maxCompressionRatio);
    expect(byId.lenient.limits.maxTotalUncompressed).toBeLessThanOrEqual(HARD_CAPS.maxTotalUncompressed);
    expect(byId.lenient.limits.maxArchiveBytes).toBeLessThanOrEqual(HARD_CAPS.maxArchiveBytes);
    for (const p of CONFIG_PRESETS) {
      expect(normalizeConfig(p.config).errors).toEqual([]);
    }
  });
});

describe("feature registry", () => {
  it("ids are unique and every entry is fully described", () => {
    const ids = FEATURES.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of FEATURES) {
      expect(f.area.length).toBeGreaterThan(0);
      expect(f.title.length).toBeGreaterThan(0);
      expect(f.desc.length).toBeGreaterThan(10);
    }
  });

  it("counts: a large shipped catalog plus an explicitly planned remainder", () => {
    const c = featureCounts();
    expect(c.shipped).toBeGreaterThanOrEqual(85);
    expect(c.planned).toBeGreaterThanOrEqual(10);
    expect(c.shipped + c.planned).toBe(c.total);
    expect(c.areas.length).toBeGreaterThanOrEqual(10);
  });
});

describe("nested archive bytes retained for download", () => {
  it("nested.jar report.files carries the depth-0 inner archives", async () => {
    const r = await analyzeSample("nested.jar");
    expect(r.files.has("lib/inner.jar")).toBe(true);
    expect(r.files.has("lib/util.jar")).toBe(true);
    expect(r.files.get("lib/inner.jar")!.length).toBeGreaterThan(0);
  });
});
