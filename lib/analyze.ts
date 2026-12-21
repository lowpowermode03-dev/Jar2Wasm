// Package analysis engine: inspect JAR/ZIP contents, detect project type,
// Java version, entry points, dependencies, native libraries, existing WASM
// assets, and scan referenced APIs for browser/WASM compatibility issues.

import {
  parseCentralDirectory, extractArchive, checkArchiveSecurity,
  DEFAULT_LIMITS, type ZipInfo, type SecurityFinding, type SecurityLimits,
} from "./zipinspect";
import {
  parseClassFile, cpClassName, cpUtf8, cpRef, isStatic,
  ACC_PUBLIC, type ClassFile,
} from "./classfile";
import { parseMethodDescriptor, bytecodeMajorToJava } from "./descriptor";
import { inspectWasmModule } from "./wasminfo";

export type PackageKind =
  | "jar" | "zip-java-project" | "zip-wasm-app" | "zip-mixed"
  | "class" | "unknown";

export interface DependencyInfo {
  name: string;
  version?: string;
  source: string; // pom.xml / build.gradle / embedded jar / manifest
  /** Maven scope (compile/runtime/test/provided) or Gradle configuration
   *  (implementation/api/compileOnly/runtimeOnly/testImplementation/files),
   *  when the build file declares one. */
  scope?: string;
}

export interface ApiFinding {
  category: string;
  api: string;
  severity: "blocker" | "warning";
  classes: string[]; // affected classes (truncated)
  recommendation: string;
}

export interface NestedArchiveInfo {
  path: string;
  size: number;
  classCount: number;
  mainClass: string | null;
}

export interface WasmAssetInfo {
  path: string;
  size: number;
  valid: boolean;
  error?: string;
  imports: string[];
  exports: string[];
}

export interface PackageReport {
  fileName: string;
  fileSize: number;
  kind: PackageKind;
  isArchive: boolean;
  zip: ZipInfo | null;
  security: SecurityFinding[];
  securityOk: boolean;
  manifest: Record<string, string> | null;
  mainClass: string | null;
  mainClassSource: "manifest" | "bytecode" | null;
  javaVersion: string | null;
  bytecodeVersions: { major: number; label: string; count: number }[];
  classes: Map<string, ClassFile>;
  classErrors: { path: string; message: string }[];
  classCount: number;
  resourceCount: number;
  resources: { path: string; size: number }[];
  dependencies: DependencyInfo[];
  nestedArchives: NestedArchiveInfo[];
  nativeLibraries: string[];
  wasmAssets: WasmAssetInfo[];
  htmlEntries: string[];
  jsGlue: string[];
  sourceFiles: string[];
  buildFiles: string[];
  apiFindings: ApiFinding[];
  /** files extracted (path -> bytes), bounded by policy */
  files: Map<string, Uint8Array>;
  detectedMavenCompiler?: string;
  summary: string[];
}

export interface AnalyzeOptions {
  limits?: SecurityLimits;
  /** Extract and keep file bytes (needed for conversion). Default true. */
  keepFiles?: boolean;
}

const MAX_CLASS_BYTES = 8 * 1024 * 1024;

export function parseManifest(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let currentKey: string | null = null;
  for (const raw of lines) {
    if (raw.startsWith(" ") && currentKey) {
      out[currentKey] += raw.slice(1);
      continue;
    }
    const idx = raw.indexOf(":");
    if (idx > 0) {
      currentKey = raw.slice(0, idx).trim();
      out[currentKey] = raw.slice(idx + 1).trim();
    } else if (raw.trim() === "") {
      currentKey = null;
    }
  }
  return out;
}

function parsePomDependencies(xml: string, source: string, deps: DependencyInfo[], out: { compiler?: string }) {
  const compilerMatch = xml.match(/<maven\.compiler\.(?:source|release)>(\d+)<\/maven\.compiler\.(?:source|release)>/);
  if (compilerMatch) out.compiler = compilerMatch[1];
  const depBlock = xml.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g);
  for (const m of depBlock) {
    const block = m[1];
    const g = block.match(/<groupId>([^<]+)<\/groupId>/)?.[1];
    const a = block.match(/<artifactId>([^<]+)<\/artifactId>/)?.[1];
    const v = block.match(/<version>([^<]+)<\/version>/)?.[1];
    const scope = block.match(/<scope>([^<]+)<\/scope>/)?.[1] ?? "compile";
    if (g && a) deps.push({ name: `${g}:${a}`, version: v, source, scope });
  }
}

function parseGradleDependencies(text: string, source: string, deps: DependencyInfo[], out: { toolchain?: string }) {
  const tc = text.match(/JavaLanguageVersion\.of\((\d+)\)/) ?? text.match(/sourceCompatibility\s*=\s*['"]?(\d+)/);
  if (tc) out.toolchain = tc[1];
  for (const m of text.matchAll(/(implementation|api|compileOnly|runtimeOnly|testImplementation)\s*\(?\s*['"]([^'"]+)['"]/g)) {
    const coords = m[2].split(":");
    if (coords.length >= 2) deps.push({ name: `${coords[0]}:${coords[1]}`, version: coords[2], source, scope: m[1] });
  }
  for (const m of text.matchAll(/(implementation|api)\s+files\(['"]([^'"]+)['"]\)/g)) {
    deps.push({ name: m[2], source, scope: `${m[1]}:files` });
  }
}

interface ApiPattern {
  category: string;
  severity: "blocker" | "warning";
  testClass?: (name: string) => boolean;
  testMethod?: (owner: string, name: string, desc: string) => boolean;
  testInstruction?: (name: string) => boolean;
  recommendation: string;
}

const API_PATTERNS: ApiPattern[] = [
  {
    category: "Native code (JNI)",
    severity: "blocker",
    testClass: (n) => n === "java/lang/System" ,
    testMethod: (o, n) => o === "java/lang/System" && (n === "load" || n === "loadLibrary" || n === "mapLibraryName"),
    recommendation: "Native libraries cannot run in WebAssembly. Replace with a pure-Java/WASM implementation or use a WASI build of the library.",
  },
  {
    category: "Files & filesystem",
    severity: "blocker",
    testMethod: (o, n) => o.startsWith("java/nio/file/") && n !== "Paths",
    recommendation: "java.io.File/FileInputStream/FileOutputStream/RandomAccessFile run against an in-memory virtual file system (no host disk access). java.nio.file APIs other than Paths/Path value handling are still unavailable.",
  },
  {
    category: "Networking (HTTP bridge)",
    severity: "warning",
    testClass: (n) => n === "java/net/HttpURLConnection",
    testMethod: (o, n) => (o === "java/net/URL" && ["openConnection", "openStream"].includes(n)) || (o === "java/net/URLConnection" && ["openStream", "connect", "getInputStream", "getOutputStream", "getContent"].includes(n)),
    recommendation: "Supported: URL.openStream and URLConnection/HttpURLConnection run over synchronous XHR in the browser runtime (the hosting page's CORS policy applies; HTTP >= 400 surfaces as a catchable FileNotFoundException). java.net.URL parsing/equality value semantics are implemented.",
  },
  {
    category: "Networking (sockets)",
    severity: "warning",
    testClass: (n) => n === "java/net/Socket",
    recommendation: "Supported via the socket gateway — the free hosted gateway is on by default for everyone (zero setup; Config \u2192 Networking can switch to your own/local gateway or off). Browsers have no blocking TCP and async WebSocket callbacks cannot fire while run() blocks, so the gateway holds the real TCP connection and the page polls it synchronously. Loopback targets (127.0.0.1) need the local gateway (node gateway/socket-gateway.mjs) because a hosted gateway cannot reach your machine; with the gateway switched off, connect fails with a catchable SocketException.",
  },
  {
    category: "Networking (server/UDP sockets)",
    severity: "blocker",
    testClass: (n) => ["java/net/ServerSocket", "java/net/DatagramSocket", "java/net/MulticastSocket"].includes(n),
    recommendation: "Server sockets and UDP are not bridged (the gateway is client-TCP only, and browsers cannot listen on ports). Host the listener outside the browser and connect to it with java.net.Socket, or expose an HTTP API.",
  },
  {
    category: "GUI (AWT/Swing/JavaFX)",
    severity: "warning",
    testClass: (n) => n.startsWith("java/awt/") || n.startsWith("javax/swing/") || n.startsWith("javafx/") || n.startsWith("org/eclipse/swt/"),
    recommendation: "Implemented headless subset: BufferedImage pixel buffers, Canvas/Graphics 2D raster drawing, Color/Rectangle/Insets/AffineTransform values, MouseInfo/PointerInfo/Robot (blank screen), BorderLayout container geometry, JOptionPane/UIManager/SwingUtilities dialogs (headless defaults: YES/empty/null), and JFileChooser/FileNameExtensionFilter (selected file is null until user code sets one). No real windows are created; paint calls rasterize into BufferedImage/Canvas surfaces you can read back with getRGB. Unsupported calls outside this subset throw a catchable UnsupportedOperationException.",
  },
  {
    category: "Reflection",
    severity: "warning",
    testClass: (n) => n.startsWith("java/lang/reflect/"),
    testMethod: (o, n) => o === "java/lang/Class" && n === "forName",
    recommendation: "Dynamic class loading/reflection is outside the translated subset; code paths using it will be rejected by bytecode translation.",
  },
  {
    category: "Threads & synchronization",
    severity: "warning",
    testClass: (n) => ["java/lang/Thread", "java/lang/ThreadLocal", "java/lang/ThreadGroup", "java/lang/InheritableThreadLocal"].includes(n) || n.startsWith("java/util/concurrent/"),
    recommendation: "The runtime models a single-threaded execution: monitorenter/monitorexit are no-ops (uncontended locks cost nothing). Real threads (java.lang.Thread.start, java.util.concurrent executors) need a Web Worker + SharedArrayBuffer design or refactoring.",
  },
  {
    category: "Process execution",
    severity: "blocker",
    testClass: (n) => n === "java/lang/ProcessBuilder" || n === "java/lang/Runtime",
    testMethod: (o, n) => o === "java/lang/Runtime" && n.startsWith("exec"),
    recommendation: "Spawning OS processes is impossible in the browser sandbox.",
  },
  {
    category: "Unsafe / internal APIs",
    severity: "blocker",
    testClass: (n) => n.includes("Unsafe") || n.startsWith("sun/") || n.startsWith("jdk/internal/") || n.startsWith("com/sun/"),
    recommendation: "Internal APIs have no stable WASM equivalent. Isolate this code and rewrite against public APIs.",
  },
  {
    category: "JNI / native methods in project",
    severity: "blocker",
    testMethod: () => false, // handled separately via ACC_NATIVE
    recommendation: "Methods declared native require JNI libraries; port them to WebAssembly via Rust/C++ or replace with pure Java.",
  },
  {
    category: "Database (JDBC)",
    severity: "blocker",
    testClass: (n) => n.startsWith("java/sql/") || n.startsWith("javax/sql/"),
    recommendation: "JDBC drivers are typically native/JNI-heavy. Use an embedded WASM SQLite build or a remote API.",
  },
  {
    category: "Desktop integration",
    severity: "warning",
    testClass: (n) => n.startsWith("java/awt/desktop/") || n === "java/awt/Desktop",
    recommendation: "Desktop APIs (open file, browse) have no browser equivalent outside user-gesture mediated links.",
  },
  {
    category: "Date & time (java.time / Date / Calendar)",
    severity: "warning",
    testClass: (n) => n.startsWith("java/time/") || ["java/util/Date", "java/util/Calendar", "java/util/GregorianCalendar", "java/util/TimeZone"].includes(n),
    recommendation: "java.time and java.util.Date/Calendar are not in the translated subset (System.currentTimeMillis()/nanoTime() are). Use epoch-millis arithmetic, or compile with TeaVM locally — its classlib emulates java.time — and repackage the .wasm (strategy C).",
  },
  {
    category: "Java serialization",
    severity: "warning",
    testClass: (n) => n === "java/io/ObjectInputStream" || n === "java/io/ObjectOutputStream",
    recommendation: "Implemented subset: real Java serialization wire format (AC ED header, class descriptors, handles/references, MUTF-8 strings, arrays, boxed primitives). Supports plain Serializable data classes in this converter; custom writeObject/readObject/readResolve, enums, Externalizable, and classes outside the converted set are not honored. Cross-checks against real JVM output in tests.",
  },
  {
    category: "Java serialization (advanced hooks)",
    severity: "warning",
    testClass: (n) => n === "java/io/Externalizable",
    recommendation: "Externalizable and custom writeObject/readObject/readResolve hooks are outside the supported subset; prefer plain field-based Serializable classes.",
  },
  {
    category: "Java serialization",
    severity: "warning",
    testClass: () => false, // marker-only: handled via cf.interfaces in scanApis
    recommendation: "Classes implement Serializable, but no serialization streams were detected. Harmless unless Object*Stream is used (see the blocking finding).",
  },
  {
    category: "Regular expressions (java.util.regex)",
    severity: "warning",
    testClass: (n) => n.startsWith("java/util/regex/"),
    recommendation: "java.util.regex.Pattern/Matcher are not translated. String.split/contains-style helpers are covered; for real regexes use a TeaVM build (it bridges Pattern to JS RegExp) or hand-roll the matcher.",
  },
  {
    category: "Text formatting (java.text)",
    severity: "warning",
    testClass: (n) => n.startsWith("java/text/"),
    recommendation: "DateFormat/NumberFormat/MessageFormat locale machinery is not reproduced. Format manually with StringBuilder, or use JS Intl in an application-level host bridge.",
  },
  {
    category: "NIO buffers & channels",
    severity: "warning",
    testClass: (n) => n.startsWith("java/nio/") && !n.startsWith("java/nio/file/"),
    recommendation: "ByteBuffer/channels are outside the translated subset. Plain arrays and ByteArray streams cover most in-memory cases; TeaVM emulates common buffer types.",
  },
];

function scanApis(classes: Map<string, ClassFile>): ApiFinding[] {
  const findings = new Map<string, ApiFinding & { classSet: Set<string> }>();
  const add = (p: ApiPattern, api: string, className: string) => {
    const key = `${p.category}|${api}`;
    let f = findings.get(key);
    if (!f) {
      f = { ...p, api, classes: [], recommendation: p.recommendation, classSet: new Set() } as ApiFinding & { classSet: Set<string> };
      findings.set(key, f);
    }
    f.classSet.add(className);
  };

  for (const [className, cf] of classes) {
    for (let i = 1; i < cf.cp.length; i++) {
      const e = cf.cp[i];
      if (!e) continue;
      if (e.tag === 7) {
        const name = cpClassName(cf, i);
        for (const p of API_PATTERNS) {
          if (p.testClass?.(name) && !(p.category.startsWith("Native code") )) {
            // System class itself is fine; only load/loadLibrary flagged below.
            add(p, name.replace(/\//g, "."), className);
          }
        }
      } else if (e.tag === 10 || e.tag === 11) {
        const ref = cpRef(cf, i);
        for (const p of API_PATTERNS) {
          if (p.testMethod?.(ref.owner, ref.name, ref.descriptor)) {
            add(p, `${ref.owner.replace(/\//g, ".")}.${ref.name}`, className);
          }
        }
        if (ref.owner === "java/lang/Class" && ref.name === "forName") { /* covered */ }
      }
    }
    if (cf.interfaces.includes("java/io/Serializable")) {
      const p = API_PATTERNS.find((x) => x.category === "Java serialization" && x.severity === "warning");
      if (p) add(p, "java.io.Serializable (marker)", className);
    }
    for (const m of cf.methods) {
      if ((m.access & 0x0100) !== 0) {
        const p = API_PATTERNS.find((x) => x.category.startsWith("JNI / native"));
        if (p) add(p, `${className}.${m.name}`, className);
      }
      for (const ins of m.instructions) {
        for (const p of API_PATTERNS) {
          if (p.testInstruction?.(ins.name)) add(p, ins.name, className);
        }
      }
    }
  }
  return [...findings.values()].map((f) => ({
    category: f.category, api: f.api, severity: f.severity,
    classes: [...f.classSet].slice(0, 8), recommendation: f.recommendation,
  }));
}

function findMainByBytecode(classes: Map<string, ClassFile>): string | null {
  const isMainShape = (m: ClassFile["methods"][number], requirePublic: boolean): boolean => {
    if (m.name !== "main" || !isStatic(m.access)) return false;
    if (requirePublic && (m.access & ACC_PUBLIC) === 0) return false;
    try {
      const md = parseMethodDescriptor(m.descriptor);
      return md.params.length === 1 && md.params[0].kind === "ref" && md.returns.kind === "void";
    } catch { return false; }
  };
  // Prefer a launcher-legal public static main; fall back to any static
  // main(String[])-shaped method (our runtime invokes the entry directly,
  // so visibility does not matter for conversion).
  for (const requirePublic of [true, false]) {
    for (const [name, cf] of classes) {
      for (const m of cf.methods) {
        if (isMainShape(m, requirePublic)) return name;
      }
    }
  }
  return null;
}

export async function analyzePackage(
  fileName: string,
  bytes: Uint8Array,
  opts: AnalyzeOptions = {}
): Promise<PackageReport> {
  const limits = opts.limits ?? DEFAULT_LIMITS;
  const summary: string[] = [];
  const dependencies: DependencyInfo[] = [];
  const meta: { compiler?: string; toolchain?: string } = {};

  const lower = fileName.toLowerCase();
  const isClassFile = lower.endsWith(".class");
  const looksZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;

  let zip: ZipInfo | null = null;
  let security: SecurityFinding[] = [];
  let files = new Map<string, Uint8Array>();
  const classes = new Map<string, ClassFile>();
  const classErrors: { path: string; message: string }[] = [];

  if (isClassFile && !looksZip) {
    try {
      const cf = parseClassFile(bytes);
      classes.set(cf.thisClass, cf);
      files.set(fileName, bytes);
    } catch (err) {
      classErrors.push({ path: fileName, message: err instanceof Error ? err.message : String(err) });
    }
  } else if (looksZip) {
    try {
      zip = parseCentralDirectory(bytes);
    } catch (err) {
      throw new Error(`Cannot read archive: ${err instanceof Error ? err.message : String(err)}`);
    }
    security = checkArchiveSecurity(zip, limits);
    const hasErrors = security.some((s) => s.severity === "error");
    if (!hasErrors || zip.totalUncompressed <= limits.maxTotalUncompressed) {
      try {
        files = extractArchive(bytes, zip, (path, info) =>
          !info.isDirectory && info.uncompressedSize <= limits.maxEntryUncompressed &&
          (path.endsWith(".class") || path.endsWith(".jar") || path.endsWith(".mf") ||
           path === "pom.xml" || path.endsWith("pom.xml") ||
           path.endsWith(".gradle") || path.endsWith(".gradle.kts") ||
           path.endsWith(".properties") || path.endsWith(".wasm") ||
           path.endsWith(".html") || path.endsWith(".htm") ||
           path.endsWith(".js") || path.endsWith(".json") ||
           path.endsWith(".java") || !path.includes("/")) // top-level small files
        , limits);
      } catch (err) {
        security.push({ severity: "error", code: "EXTRACTION_FAILED", message: err instanceof Error ? err.message : String(err) });
      }
    }
  } else {
    throw new Error("Unsupported file: expected a .jar, .zip or .class file");
  }

  // Manifest
  let manifest: Record<string, string> | null = null;
  const manifestPath = [...files.keys()].find((p) => p.endsWith("META-INF/MANIFEST.MF")) ??
    [...files.keys()].find((p) => p.toLowerCase().endsWith("manifest.mf"));
  if (manifestPath) {
    manifest = parseManifest(new TextDecoder().decode(files.get(manifestPath)));
  }

  // Parse classes
  for (const [path, data] of files) {
    if (!path.endsWith(".class")) continue;
    if (data.length > MAX_CLASS_BYTES) {
      classErrors.push({ path, message: "Class file exceeds size limit" });
      continue;
    }
    try {
      const cf = parseClassFile(data);
      classes.set(cf.thisClass, cf);
    } catch (err) {
      classErrors.push({ path, message: err instanceof Error ? err.message : String(err) });
    }
  }

  // Nested archives
  const nestedArchives: NestedArchiveInfo[] = [];
  for (const [path, data] of files) {
    if (!path.toLowerCase().endsWith(".jar")) continue;
    try {
      const nz = parseCentralDirectory(data);
      const classCount = nz.entries.filter((e) => e.name.endsWith(".class")).length;
      let nestedMain: string | null = null;
      const mfEntry = nz.entries.find((e) => e.name === "META-INF/MANIFEST.MF");
      if (mfEntry && mfEntry.uncompressedSize < 1_000_000 && mfEntry.method !== 0 || mfEntry) {
        // best effort: extract just the manifest via full extract (small)
        try {
          const sub = extractArchive(data, nz, (p) => p === "META-INF/MANIFEST.MF", limits);
          const mf = sub.get("META-INF/MANIFEST.MF");
          if (mf) nestedMain = parseManifest(new TextDecoder().decode(mf))["Main-Class"] ?? null;
        } catch { /* ignore */ }
      }
      nestedArchives.push({ path, size: data.length, classCount, mainClass: nestedMain });
      dependencies.push({ name: path.split("/").pop() ?? path, source: "embedded jar" });
    } catch { /* not a jar */ }
  }

  // Maven / Gradle metadata
  for (const [path, data] of files) {
    const text = path.endsWith(".xml") || path.endsWith(".gradle") || path.endsWith(".kts") || path.endsWith(".properties")
      ? new TextDecoder().decode(data)
      : null;
    if (!text) continue;
    if (path.endsWith("pom.xml")) parsePomDependencies(text, path, dependencies, meta);
    if (path.endsWith(".gradle") || path.endsWith(".kts")) parseGradleDependencies(text, path, dependencies, meta);
  }

  // Entry points
  let mainClass: string | null = null;
  let mainClassSource: "manifest" | "bytecode" | null = null;
  if (manifest?.["Main-Class"]) {
    mainClass = manifest["Main-Class"].trim();
    mainClassSource = "manifest";
    if (!classes.has(mainClass)) {
      summary.push(`Manifest Main-Class '${mainClass}' was not found among the extracted classes`);
      mainClass = null; mainClassSource = null;
    }
  }
  if (!mainClass) {
    const byCode = findMainByBytecode(classes);
    if (byCode) { mainClass = byCode; mainClassSource = "bytecode"; }
  }

  // Resources
  const resources: { path: string; size: number }[] = [];
  if (zip) {
    for (const e of zip.entries) {
      if (e.isDirectory) continue;
      const p = e.name;
      if (p.endsWith(".class") || p.endsWith(".jar")) continue;
      if (p.startsWith("META-INF/") && (p.endsWith(".MF") || p.endsWith(".SF") || p.endsWith(".DSA") || p.endsWith(".RSA"))) continue;
      if (p.endsWith(".wasm") || p.endsWith(".html") || p.endsWith(".js") || p.endsWith(".java")) continue;
      resources.push({ path: p, size: e.uncompressedSize });
    }
  }

  // Bytecode versions
  const versionCounts = new Map<number, number>();
  for (const cf of classes.values()) versionCounts.set(cf.majorVersion, (versionCounts.get(cf.majorVersion) ?? 0) + 1);
  const bytecodeVersions = [...versionCounts.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([major, count]) => ({ major, label: bytecodeMajorToJava(major), count }));
  const javaVersion = bytecodeVersions[0]?.label ?? (meta.compiler ? `Java ${meta.compiler}` : meta.toolchain ? `Java ${meta.toolchain}` : null);

  // Native libraries
  const nativeLibraries: string[] = [];
  if (zip) {
    for (const e of zip.entries) {
      if (/\.(dll|so|dylib|jnilib)$/i.test(e.name)) nativeLibraries.push(e.name);
    }
  }

  // Existing WASM assets
  const wasmAssets: WasmAssetInfo[] = [];
  for (const [path, data] of files) {
    if (!path.endsWith(".wasm")) continue;
    const info = inspectWasmModule(data);
    wasmAssets.push({
      path, size: data.length, valid: info.valid, error: info.error,
      imports: info.imports.map((i) => `${i.module}.${i.name}`),
      exports: info.exports,
    });
  }

  const htmlEntries: string[] = [];
  const jsGlue: string[] = [];
  const sourceFiles: string[] = [];
  const buildFiles: string[] = [];
  const allPaths = zip ? zip.entries.map((e) => e.name) : [...files.keys()];
  for (const p of allPaths) {
    if (/\.html?$/i.test(p)) htmlEntries.push(p);
    else if (/\.js$/i.test(p)) jsGlue.push(p);
    else if (p.endsWith(".java")) sourceFiles.push(p);
    else if (/(^|\/)(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?)$/.test(p)) buildFiles.push(p);
  }

  let kind: PackageKind = "unknown";
  if (isClassFile) kind = "class";
  else if (wasmAssets.length > 0 && (htmlEntries.length > 0 || jsGlue.length > 0)) kind = "zip-wasm-app";
  else if (classes.size > 0 && sourceFiles.length > 0) kind = "zip-mixed";
  else if (classes.size > 0) kind = "jar";
  else if (sourceFiles.length > 0 || buildFiles.length > 0) kind = "zip-java-project";
  else if (wasmAssets.length > 0) kind = "zip-wasm-app";

  if (classes.size > 0) summary.push(`Found ${classes.size} class file(s) targeting ${bytecodeVersions.map((v) => v.label).join(", ")}`);
  if (mainClass) summary.push(`Entry point: ${mainClass} (from ${mainClassSource})`);
  else if (classes.size > 0) summary.push("No entry point detected (no manifest Main-Class and no static main(String[]) method found); choose an entry class manually when converting.");
  if (wasmAssets.length) summary.push(`Found ${wasmAssets.length} existing WebAssembly module(s)`);
  if (nativeLibraries.length) summary.push(`${nativeLibraries.length} native librar${nativeLibraries.length === 1 ? "y" : "ies"} detected`);
  if (dependencies.length) summary.push(`${dependencies.length} dependenc${dependencies.length === 1 ? "y" : "ies"} detected`);

  void cpUtf8; // re-exported helper usage guard (tree-shaken in prod)
  return {
    fileName, fileSize: bytes.length, kind,
    isArchive: zip !== null, zip, security,
    securityOk: !security.some((s) => s.severity === "error"),
    manifest, mainClass, mainClassSource, javaVersion, bytecodeVersions,
    classes, classErrors, classCount: classes.size,
    resourceCount: resources.length, resources,
    dependencies, nestedArchives, nativeLibraries,
    wasmAssets, htmlEntries, jsGlue, sourceFiles, buildFiles,
    apiFindings: scanApis(classes),
    files,
    detectedMavenCompiler: meta.compiler ?? meta.toolchain,
    summary,
  };
}

export function estimateComplexity(report: PackageReport, extraBlockers = 0): { level: string; score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
  if (report.classCount > 500) { score += 3; reasons.push("Large codebase (>500 classes)"); }
  else if (report.classCount > 100) { score += 2; reasons.push("Medium codebase (100+ classes)"); }
  else if (report.classCount > 20) { score += 1; reasons.push("Small codebase (20+ classes)"); }
  const blockers = report.apiFindings.filter((f) => f.severity === "blocker").length + extraBlockers;
  if (blockers) { score += blockers * 2; reasons.push(`${blockers} blocking compatibility issue(s)`); }
  if (report.nativeLibraries.length) { score += 4; reasons.push("Native (JNI) libraries present"); }
  if (report.dependencies.length > 5) { score += 2; reasons.push(`${report.dependencies.length} external dependencies`); }
  const level = score >= 10 ? "Very high" : score >= 6 ? "High" : score >= 3 ? "Medium" : "Low";
  return { level, score, reasons };
}
