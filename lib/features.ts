// Feature index: every user-facing capability, grouped by area, with an
// honest status. "shipped" means implemented and reachable in the UI now;
// "planned" means deliberately NOT yet built (listed so the roadmap is
// explicit instead of implied by marketing copy). The /features page and
// the docs are generated from this registry.

export type FeatureStatus = "shipped" | "planned";

export interface FeatureEntry {
  id: string;
  area: string;
  title: string;
  desc: string;
  status: FeatureStatus;
  /** Where to find it in the UI (page/tab), when applicable. */
  where?: string;
}

const S = (id: string, area: string, title: string, desc: string, where?: string): FeatureEntry =>
  ({ id, area, title, desc, status: "shipped", where });
const P = (id: string, area: string, title: string, desc: string): FeatureEntry =>
  ({ id, area, title, desc, status: "planned" });

export const FEATURES: FeatureEntry[] = [
  // ---- Archive analysis & security ----
  S("sec-zipslip", "Archive security", "ZIP-Slip traversal rejection", "Entries escaping the destination path are rejected before extraction.", "Converter · stage 2"),
  S("sec-bomb", "Archive security", "Archive-bomb guards", "Total-size, per-entry, and compression-ratio limits enforced pre-extraction.", "Converter · settings"),
  S("sec-duplicates", "Archive security", "Duplicate-entry detection", "Repeated entry names in one archive are flagged as errors.", "Inspector · Overview"),
  S("sec-symlink", "Archive security", "Symlink & encryption flags", "Symlink entries and encrypted entries are reported and blocked from execution paths.", "Inspector · Overview"),
  S("sec-zip64", "Archive security", "ZIP64 support", "Large-archive ZIP64 records are parsed correctly.", "Analysis engine"),
  S("sec-findings", "Archive security", "Full security-findings detail", "Every finding (code, severity, entry, message) listed, not just errors.", "Inspector · Overview"),
  S("sec-fingerprint", "Archive security", "SHA-256 upload fingerprint", "SHA-256 of the exact uploaded bytes, shown in the queue for confirmation.", "Converter · queue rows"),
  S("sec-entropy", "Archive security", "Entry entropy scan", "Shannon entropy per entry surfaces packed/encrypted-looking payloads.", "Inspector · Overview"),
  S("sec-ratios", "Archive security", "Compression-ratio anomalies", "Entries with extreme ratios are listed for eyeballing.", "Inspector · Overview"),
  S("sec-signatures", "Archive security", "Signature & service inventory", "META-INF/*.SF/*.RSA signatures and META-INF/services/* providers listed.", "Inspector · Overview"),
  S("sec-nested-rescan", "Archive security", "Nested archives re-scanned", "JARs inside JARs pass the same security policy at every level (depth ≤ 2).", "Inspector · Nested archives"),

  // ---- Package & project analysis ----
  S("ana-manifest", "Package analysis", "Manifest inspector", "Parsed MANIFEST.MF table plus the raw manifest text.", "Inspector · Manifest"),
  S("ana-manifest-dl", "Package analysis", "Manifest download", "The raw MANIFEST.MF bytes as a downloadable file.", "Inspector · Manifest"),
  S("ana-java-version", "Package analysis", "Java/bytecode version detection", "Per-package Java version and per-major-version class counts.", "Inspector · Overview"),
  S("ana-entry", "Package analysis", "Entry-point detection", "Main-Class from the manifest, else static main() discovery.", "Analysis report"),
  S("ana-entry-candidates", "Package analysis", "All entry-point candidates", "Every class declaring a runnable static main, manifest or not.", "Inspector · Overview"),
  S("ana-deps-maven", "Package analysis", "Maven dependency extraction", "groupId/artifactId/version/scope/parent from pom.xml.", "Inspector · Dependencies"),
  S("ana-deps-gradle", "Package analysis", "Gradle dependency extraction", "Coordinates and configuration names from build.gradle.", "Inspector · Dependencies"),
  S("ana-layout", "Package analysis", "Project layout detection", "Maven/Gradle/mixed/source-tree/JAR/WASM-app classification with package roots and test-source flags.", "Inspector · Structure"),
  S("ana-coords", "Package analysis", "Build coordinates", "Maven GAV + parent and Gradle root-project/modules extracted.", "Inspector · Structure"),
  S("ana-nested", "Package analysis", "Recursive nested-archive tree", "JAR-in-JAR contents with main classes, class counts, truncation notices.", "Inspector · Nested archives"),
  S("ana-nested-dl", "Package analysis", "Nested archive download", "Top-level nested JARs downloadable as-is from the inspector.", "Inspector · Nested archives"),
  S("ana-resources", "Package analysis", "Resource inventory & preview", "All non-class entries listed; small text resources previewed inline and downloadable.", "Inspector · Resources"),
  S("ana-native-libs", "Package analysis", "Native library inventory", ".so/.dll/.dylib entries listed as conversion blockers.", "Analysis report"),
  S("ana-wasm-assets", "Package analysis", "Existing-WASM inventory", "Embedded .wasm modules validated with imports/exports listed.", "Inspector · WASM"),
  S("ana-wasm-deep", "Package analysis", "WASM section deep-inspection", "Section table, function/import/memory counts, shared-memory flag per module.", "Inspector · WASM"),
  S("ana-html-js", "Package analysis", "HTML/JS glue inventory", "Web entry points and glue scripts enumerated for packaging.", "Inspector · Resources"),

  // ---- Class & bytecode inspection ----
  S("cls-table", "Class inspection", "Class table", "Access, superclass, bytecode major, method/instruction counts, source file.", "Inspector · Classes"),
  S("cls-members", "Class inspection", "Member expansion", "Per-class fields, interfaces, and methods with access flags and native/abstract markers.", "Inspector · Classes"),
  S("cls-disasm", "Class inspection", "Method disassembly", "Per-method instruction listing (offset, opcode, operands) from the decoded bytecode.", "Inspector · Classes"),
  S("cls-strings", "Class inspection", "String-constant extraction", "Distinct string literals carried by the constant pools, plus per-class constants.", "Inspector · Classes"),
  S("cls-inventory", "Class inspection", "Instruction inventory", "Opcode histogram plus refused-family callouts (jsr/ret, multianewarray).", "Inspector · Classes"),
  S("cls-search", "Class inspection", "Class search & sort", "Filter classes by name; sort by name, method count, or instruction count.", "Inspector · Classes"),
  S("cls-unreachable", "Class inspection", "Unreachable-class detection", "Internal classes not reachable from entry points through reference edges.", "Inspector · Classes"),
  S("cls-errors", "Class inspection", "Class parse errors", "Malformed class files named instead of silently skipped.", "Analysis report"),

  // ---- Compatibility & migration ----
  S("api-findings", "Compatibility", "API compatibility findings", "Blockers/warnings for native/JNI, GUI, threads, networking, reflection, processes, JDBC, and more.", "Analysis report"),
  S("api-db", "Compatibility", "API compatibility database", "Longest-prefix classification: translated / host-implemented / unsupported, with a TeaVM column and browser alternatives.", "Inspector · API surface"),
  S("api-filter", "Compatibility", "Unsupported-only filter", "API surface view narrowed to unsupported areas when you only care what breaks.", "Inspector · API surface"),
  S("api-serializable", "Compatibility", "Serializable-marker detection", "Classes implementing java.io.Serializable are migrated with the serialization subset (warning-level finding with the subset's honest limits).", "Analysis report"),
  S("api-java-time", "Compatibility", "java.time / Date / Calendar detection", "Date-time surface classified as unsupported with migration guidance.", "Analysis report"),
  S("gui-headless-subset", "Compatibility", "Headless AWT/Swing subset (BufferedImage, Canvas, Graphics, dialogs)", "The former GUI blockers now run headless: BufferedImage pixel buffers, Canvas/Graphics raster drawing, Color/Rectangle/Insets/AffineTransform values, MouseInfo/PointerInfo/Robot (synthetic blank screen), BorderLayout geometry, JOptionPane/UIManager/JFileChooser/FileNameExtensionFilter/SwingUtilities with documented headless defaults. No real windows; unsupported calls throw catchable UnsupportedOperationException.", "Converter · guisubset.jar + headless.jar samples"),
  S("ser-subset", "Compatibility", "Java serialization subset (ObjectOutputStream/ObjectInputStream)", "Real AC ED wire format for plain Serializable data classes: class descriptors from translator serialMeta, handles/references, MUTF-8 strings, arrays, boxed primitives, TC_BLOCKDATA primitive records — reads genuine JVM streams byte-for-byte. Custom writeObject/readObject hooks and enums are outside the subset.", "Converter · serdemo.jar + serread.jar samples"),
  S("mig-checklist", "Compatibility", "Migration checklist download", "Markdown checklist (blockers, API areas, native libs, dependencies) generated from the analysis alone.", "Inspector · header"),
  S("mig-plan", "Compatibility", "Strategy-D migration plan", "Full MIGRATION_PLAN.md with verbatim coverage blockers in the output artifact.", "Converter · strategy D"),

  // ---- Backends & conversion ----
  S("conv-pipeline", "Conversion", "12-stage conversion pipeline", "Real staged pipeline with named stages, live logs, and per-stage durations.", "Converter · pipeline card"),
  S("conv-cancel", "Conversion", "Cancellation", "Cooperative cancel checked between stages; STOP is honest, not cosmetic.", "Converter · pipeline card"),
  S("conv-strategies", "Conversion", "Strategy recommendation + override", "B/C/D recommendation with reasons; user override always available.", "Converter · strategy card"),
  S("conv-backends", "Conversion", "Backend registry & auto-selection", "Native/TeaVM/wasm-package/JVM-in-WASM/report assessed per package; unavailable backends say why.", "Converter · backend panel"),
  S("conv-teavm-assess", "Conversion", "TeaVM eligibility assessment", "Local TeaVM candidacy computed per package even though TeaVM can't run in-tab.", "Backend panel"),
  S("conv-translator", "Conversion", "Bytecode→WASM translator (B)", "Real emission: pc-dispatch WASM, host classlib (~190 imports), try/catch subset, StringConcatFactory.", "Converter · strategy B"),
  S("conv-packager", "Conversion", "Existing-WASM packager (C)", "Validates and repackages packages that already ship .wasm modules.", "Converter · strategy C"),
  S("conv-entry-picker", "Conversion", "Entry-class picker", "Choose any class with static main() as the entry point, with datalist completion.", "Converter · strategy B"),
  S("conv-memory", "Conversion", "WASM memory sizing", "Initial/max memory pages configurable per conversion.", "Converter · settings"),
  S("conv-limits", "Conversion", "Security-limit configuration", "Archive limits adjustable within hard browser caps; clamps are reported.", "Converter · settings"),
  S("conv-presets", "Conversion", "Config presets", "Strict / Default / Lenient starting points.", "Converter · settings"),
  S("conv-config-io", "Conversion", "Config export/import JSON", "Versioned configuration file for reproducibility across machines.", "Converter · settings"),
  S("conv-config-preview", "Conversion", "Effective config preview", "The exact normalized configuration that will be applied, viewable before converting.", "Converter · settings"),
  S("conv-artifact-dl", "Conversion", "Per-file artifact downloads", "Individual output files (WASM, plans, reports) downloadable without unzipping.", "Converter · results"),
  S("conv-wasm-dl", "Conversion", "WASM-only download", "The translated/application .wasm module on its own.", "Converter · results"),
  S("conv-hashes", "Conversion", "Reproducibility re-run & compare", "Re-run the conversion and byte-compare artifacts, naming any differing files.", "Converter · results"),
  S("conv-log-export", "Conversion", "Log copy & diagnostics preview", "Copy pipeline logs; preview compatibility-report.json inline.", "Converter · results"),

  // ---- Verification ----
  S("ver-center", "Verification", "Verification center", "Produced ZIP re-opened and checked: integrity, report, WASM validity/exports, strategy, size.", "Converter · verification panel"),
  S("ver-gate", "Verification", "Verification gate", "A failed check fails the conversion — success is never declared on file existence.", "Pipeline stage 12"),
  S("ver-durations", "Verification", "Stage durations", "Wall-clock milliseconds per pipeline stage, recorded in the result.", "Verification panel"),
  S("ver-versions", "Verification", "Toolchain versions", "Jar2Wasm/translator/TeaVM versions recorded in results and artifact diagnostics.", "Verification panel"),
  S("ver-diagnostics", "Verification", "Embedded diagnostics JSON", "compatibility-report.json inside every artifact with backend and versions.", "Downloads"),

  // ---- Browser runtime & preview ----
  S("run-worker", "Runtime & preview", "Worker-isolated preview", "Translated modules execute in a Web Worker; Stop terminates it outright.", "Converter · preview"),
  S("run-console", "Runtime & preview", "Streamed console", "stdout/stderr streamed live with error lines for traps and host failures.", "Preview"),
  S("run-copy-clear", "Runtime & preview", "Copy / clear console", "Console transcript copyable to clipboard; clearable between runs.", "Preview"),
  S("run-autorun", "Runtime & preview", "Auto-run toggle", "Optionally start the preview as soon as a conversion finishes.", "Preview"),
  S("run-restart", "Runtime & preview", "Run / Stop / Restart", "Full lifecycle controls for the sandboxed run.", "Preview"),
  S("run-html", "Runtime & preview", "Sandboxed HTML preview", "Strategy-C apps run in a sandboxed iframe with adjustable size.", "Preview"),
  S("run-fullscreen", "Runtime & preview", "Fullscreen preview", "Preview panel can go fullscreen for inspection.", "Preview"),
  S("run-limits-doc", "Runtime & preview", "Documented runtime limits", "No-stdin, no-network, in-memory files: limits stated in docs, not discovered by failure.", "Docs · Browser runtime"),
  S("run-file-vfs", "Runtime & preview", "java.io.File virtual filesystem", "File, FileInputStream/FileOutputStream and RandomAccessFile run against an in-memory VFS (mkdirs, exists, length, seek/read/write); nothing touches the host disk.", "Runtime · java15.jar sample"),
  S("run-url-values", "Runtime & preview", "java.net.URL value semantics", "URL parsing (protocol/host/port/path/query/ref/userInfo), relative resolution, equals/hashCode/sameFile; live fetching is handled by the HTTP bridge.", "Runtime · java15.jar sample"),
  S("run-http-bridge", "Runtime & preview", "HTTP networking bridge", "URL.openStream and URLConnection/HttpURLConnection (request methods/properties, bodies, response headers/codes, error streams, timeouts, HttpURLConnection status constants) run over synchronous XMLHttpRequest — the one blocking transport browsers still allow. HTTP >= 400 surfaces as a catchable FileNotFoundException; CORS/host rules of the page apply.", "Runtime · httpdemo.jar sample"),
  S("run-socket-gateway", "Runtime & preview", "Raw TCP via socket gateway", "java.net.Socket, InetAddress and InetSocketAddress run through the shipped long-poll gateway (gateway/socket-gateway.mjs, embedded in generated projects). Raw WebSocket cannot deliver events while the single-threaded WASM run() blocks the event loop, so the gateway holds the real TCP connection and the page polls it synchronously. Switch the gateway off and socket connect fails loudly with a catchable SocketException. Free serverless deployments ship in gateway/vercel/ and gateway/supabase/ (token-protected via JAR2WASM_GATEWAY_TOKEN).", "Runtime · sockdemo.jar sample"),
  S("run-gateway-default", "Runtime & preview", "Hosted socket gateway by default — for everyone", "Every raw-socket (WebSocket-equivalent) path uses the free hosted Supabase Edge gateway with zero setup: the default config, the preview worker, and every generated project carry it automatically. Config → Networking switches between the hosted default, your own/local gateway (required for 127.0.0.1 targets), or Off. The shared hosted token ships in lib/gateway.ts by design; see its header for the honest caveats.", "Config · Networking → Gateway mode"),
  S("conv-best-effort", "Conversion", "Best-effort conversion mode", "When strict coverage would refuse a JAR, best-effort mode still converts it: unsupported calls (GUI devices, threads, reflection, unimplemented JDK classes) become labeled runtime stubs throwing UnsupportedOperationException, recorded in coverage/diagnostics. Off by default; strict mode remains the default refusal contract.", "Conversion · besteffort.jar sample"),
  S("corr-java5", "Conversion", "Java 5 bytecode acceptance", "Major-49 classes translate including synchronized blocks (monitors as no-ops), AWT Point/Dimension value classes and their fields.", "Translator · java15.jar sample"),

  // ---- Developer workspace ----
  S("ws-queue", "Workspace", "Multi-file queue", "Several packages queued, analyzed, and converted independently.", "Converter"),
  S("ws-drop", "Workspace", "Drag & drop anywhere", "Files accepted from the dropzone or anywhere in the window.", "Converter"),
  S("ws-paste", "Workspace", "Paste files from clipboard", "Copied .jar/.zip files paste straight into the queue.", "Converter"),
  S("ws-reanalyze", "Workspace", "Per-file re-analysis", "Re-run analysis after changing security limits, without re-adding the file.", "Converter · queue rows"),
  S("ws-outname", "Workspace", "Custom output name", "Choose the downloaded project name per file.", "Converter · strategy card"),
  S("ws-history", "Workspace", "Conversion history", "Every attempt persisted locally with outcome, backend, and verification summary.", "History page"),
  S("ws-history-stats", "Workspace", "History dashboard stats", "Totals, success rate, verified count, average duration, strategy mix.", "History page"),
  S("ws-history-filter", "Workspace", "History search & filters", "Filter by filename, status, and strategy; delete single entries.", "History page"),
  S("ws-history-io", "Workspace", "History export/import JSON", "Move history between browsers/profiles; imports merge without duplicates.", "History page"),
  S("ws-projects", "Workspace", "Project library (IndexedDB)", "Generated projects stored locally for re-download.", "Projects page"),
  S("ws-projects-rename", "Workspace", "Project rename", "Rename stored projects (drives the download filename).", "Projects page"),
  S("ws-projects-diag", "Workspace", "Diagnostics extraction", "compatibility-report.json pulled from a stored project ZIP on demand.", "Projects page"),
  S("ws-projects-sort", "Workspace", "Project sorting & storage size", "Sort by date/name/files/size; per-project and total storage shown.", "Projects page"),
  S("ws-compare", "Workspace", "Archive comparison", "Diff classes, resources, sources, dependencies (incl. versions), native libs, metadata.", "Converter + /compare"),
  S("ws-compare-io", "Workspace", "Compare swap & export", "Swap A/B in one click; export the diff as JSON or Markdown.", "Compare page"),
  S("ws-batch", "Workspace", "Batch sample verification", "Analyze + convert all runnable samples and report verification per sample.", "Converter · sample laboratory"),

  // ---- Samples ----
  S("samples-runnable", "Samples", "9 runnable Java samples", "Hello, loops, inheritance, concat, resources, exceptions, classlib, collections, nested JAR.", "Sample laboratory"),
  S("samples-wasm", "Samples", "Existing-WASM sample", "Pre-built .wasm + HTML package for the strategy-C path.", "Sample laboratory"),
  S("samples-source", "Samples", "3 source-project samples", "Plain sources, Maven with parent/scopes/tests, Gradle multi-module.", "Sample laboratory"),
  S("samples-edge", "Samples", "Honest edge-case samples", "Native/JNI rejection, unsupported-API demo, corrupt archive.", "Sample laboratory"),
  S("samples-oracle", "Samples", "JVM-oracle-verified fixtures", "Runnable samples cross-checked against a real JVM during development.", "Tests"),

  // ---- Documentation & accessibility ----
  S("docs-pipeline", "Documentation", "Pipeline & strategy reference", "What each stage and strategy really does.", "Docs"),
  S("docs-backends", "Documentation", "Backend registry table (live)", "Generated from the same registry the converter uses — cannot drift.", "Docs"),
  S("docs-apidb", "Documentation", "API database table (live)", "Every prefix, both backend columns, notes and alternatives.", "Docs"),
  S("docs-samples", "Documentation", "Sample laboratory table (live)", "All fixtures with expected strategies.", "Docs"),
  S("docs-toc", "Documentation", "Docs table of contents with anchors", "Jump links to every docs section.", "Docs"),
  S("docs-runtime", "Documentation", "Browser runtime & limits reference", "Worker isolation, VFS/storage/network honesty, display modes.", "Docs"),
  S("docs-features", "Documentation", "This feature index", "Complete capability catalog with shipped/planned status.", "/features"),
  S("docs-updates", "Documentation", "Update log (changelog)", "Huge release-by-release log at /updates, generated from the lib/updates.ts registry and mirrored in CHANGELOG.md.", "/updates"),
  S("a11y-focus", "Accessibility", "Visible focus & skip link", "Keyboard focus rings plus a skip-to-content link.", "All pages"),
  S("a11y-motion", "Accessibility", "Reduced-motion support", "Spinner/transitions calmed under prefers-reduced-motion.", "All pages"),
  S("a11y-responsive", "Accessibility", "Responsive engineering layout", "Mobile-usable converter, scrollable nav, wrapping rows.", "All pages"),
  S("a11y-keyboard", "Accessibility", "Keyboard-activated queue rows", "File rows operable with Enter/Space.", "Converter"),
  S("off-sw", "Offline", "Service-worker offline cache", "App shell and samples cached for offline use after first load.", "All pages"),
  S("off-badge", "Offline", "Offline-ready indicator", "Topbar badge appears once the service worker controls the page.", "Topbar"),

  // ---- Testing ----
  S("test-suite", "Testing", "Automated test suite", "Translator parity vs JVM oracle output, security, pipeline, overhaul modules, networking/gateway protocol (fake XHR, real local + Vercel gateways), and gateway-default/config/changelog guards.", "tests/"),
  S("test-hostsync", "Testing", "Host/runtime parity test", "Guards the TS host and generated JS runtime from drifting apart.", "tests/"),

  // ---- Planned (explicitly not shipped) ----
  P("plan-stdin", "Runtime & preview", "stdin bridge for preview", "Interactive stdin for console-input programs; today stdin reads EOF and that is documented."),
  P("plan-teavm-cli", "Backends & conversion", "In-browser TeaVM execution", "Needs a JVM in the tab; TeaVM CLI output can be repackaged today instead."),
  P("plan-jvm-wasm", "Backends & conversion", "Bundled JVM-in-WebAssembly", "Full-JDK execution for apps that need it; currently routed to strategy D with a plan."),
  P("plan-dep-resolve", "Package analysis", "Maven/Gradle dependency resolution", "Downloading artifacts needs a repository client + JVM toolchain; coordinates are reported today."),
  P("plan-javac", "Backends & conversion", "Compile .java sources in-browser", "Source projects are detected and planned today; compilation needs a javac that runs in-tab."),
  P("plan-threads", "Compatibility", "Threads", "Single-threaded execution only: synchronized blocks run as no-ops, but real threads (Thread.start, executors) remain refused."),
  P("plan-reflection", "Compatibility", "Reflection", "Dynamic member access is outside both backends' subsets."),
  P("plan-server-sockets", "Compatibility", "Server/UDP socket bridging", "Client TCP and HTTP are bridged (hosted gateway by default), but ServerSocket/DatagramSocket cannot be: browsers cannot listen on ports and the gateway is client-TCP only."),
  P("plan-vfs-persist", "Runtime & preview", "Persistent preview filesystem", "Preview apps keep files in memory only; no localStorage/IndexedDB bridge yet."),
  P("plan-signatures", "Archive security", "Cryptographic JAR signature verification", "Signature files are inventoried; full PKIX verification is not claimed."),
  P("plan-pwa", "Offline", "Installable PWA", "Service-worker caching ships today; install prompts/manifest are a later step."),
];

export interface FeatureCounts {
  shipped: number;
  planned: number;
  total: number;
  areas: string[];
}

export function featureCounts(): FeatureCounts {
  const areas = [...new Set(FEATURES.map((f) => f.area))];
  return {
    shipped: FEATURES.filter((f) => f.status === "shipped").length,
    planned: FEATURES.filter((f) => f.status === "planned").length,
    total: FEATURES.length,
    areas,
  };
}
