import { DEFAULT_LIMITS, formatBytes } from "@/lib/zipinspect";
import { HOST_IMPORTS } from "@/lib/translator";

export const metadata = { title: "Documentation — Jar2Wasm" };

export default function DocsPage() {
  return (
    <div className="prose">
      <h1>Documentation</h1>
      <p className="lede">
        How Jar2Wasm works, what each conversion strategy really does, which Java surface is supported, and where the
        hard limits are. Everything on this page describes behavior that is implemented and tested — not aspirations.
      </p>

      <h2>The 12-stage conversion pipeline</h2>
      <p>
        Every conversion runs the same pipeline in your browser tab. Progress shown in the UI is stage completion —
        a stage is only marked done when its work has finished, and the translation stage reports real per-module
        progress. Logs you see are the actual findings of each stage.
      </p>
      <ol style={{ paddingLeft: 20, maxWidth: 820, margin: "0 0 14px" }}>
        <li><strong>Validate upload</strong> — non-empty, size limit.</li>
        <li><strong>Archive security scan</strong> — central-directory parse; ZIP-Slip traversal, duplicate entries, symlinks, encryption flags, total-size and compression-ratio limits. Rejected archives stop here.</li>
        <li><strong>Package detection</strong> — JAR/ZIP kind, <code>MANIFEST.MF</code> Main-Class, entry-point heuristics.</li>
        <li><strong>Class-file parsing</strong> — JVM §4 parser: constant pool, members, Code attribute, BootstrapMethods; bytecode version per class.</li>
        <li><strong>Dependency &amp; resource inventory</strong> — Maven/Gradle metadata, nested archives, resources, native libs, existing WASM/HTML/JS assets.</li>
        <li><strong>API compatibility analysis</strong> — classpath scan for unsupported JDK surface (native/JNI, AWT/Swing, reflection-heavy APIs, networking stacks, …) classified as blockers or warnings.</li>
        <li><strong>Strategy selection</strong> — deterministic recommendation with stated reasons; you may override.</li>
        <li><strong>Coverage assessment / WASM validation</strong> — for translation: reachability + per-instruction support check. For existing WASM: <code>WebAssembly.Module</code> validation and import/export inspection.</li>
        <li><strong>Bytecode → WASM translation</strong> — real emission (strategy B only).</li>
        <li><strong>Output project generation</strong> — file layout adapted to the strategy.</li>
        <li><strong>Deterministic packaging</strong> — ZIP with fixed 1980 timestamps and sorted paths: same input, same bytes.</li>
        <li><strong>Result verification</strong> — the produced ZIP is re-opened; generated modules are re-validated.</li>
      </ol>

      <h2>Conversion strategies</h2>
      <h3>A · JVM inside WebAssembly</h3>
      <p>
        The conceptually complete route for arbitrary JVM applications: compile a JVM to WebAssembly and run the JAR on
        it. Jar2Wasm does <strong>not</strong> bundle a JVM build, so strategy A is never selected silently. When analysis
        shows an app needs it (native libraries, blocking JDK APIs), the tool says so explicitly and routes to strategy D
        with the reasoning recorded in the report and migration plan.
      </p>
      <h3>B · Bytecode → WASM translation</h3>
      <p>
        The translator parses <code>.class</code> files and emits a WebAssembly module directly: JVM locals and the operand
        stack are spilled as uniform 8-byte slots in linear memory, objects/arrays/strings use a documented layout,
        virtual dispatch goes through a function table keyed by runtime class id, and JDK calls are routed to a fixed set of{" "}
        {HOST_IMPORTS.length} host imports (<span className="mono">env.*</span>) implemented by the included runtime
        (<span className="mono">runtime/runtime.js</span>). If the coverage assessment finds unsupported constructs, translation
        is <strong>refused</strong> — there is no partial or faked output.
      </p>
      <h3>C · Existing-WASM packaging</h3>
      <p>
        When a package already contains a WebAssembly application (plus HTML/JS entry points), Jar2Wasm validates the
        module, inspects imports/exports, and repackages everything verbatim into a ready-to-serve project.
      </p>
      <h3>D · Compatibility report + migration plan</h3>
      <p>
        For source-only projects and for apps whose dependencies cannot be translated: a full incompatibility report
        (<span className="mono">diagnostics/compatibility-report.json</span>), a structured{" "}
        <span className="mono">MIGRATION_PLAN.md</span> with blockers, alternatives and remediation steps, and your
        original sources preserved under <span className="mono">assets/</span>. Strategy D produces no executable.
      </p>

      <h2>Supported Java surface (strategy B)</h2>
      <p>
        Console-style applications over a whitelisted JDK surface are the target: <code>System.out/err</code> printing of
        all primitive types and strings, <code>String</code> operations (concat via <code>invokedynamic</code>{" "}
        StringConcatFactory, <code>StringBuilder</code>/<code>StringBuffer</code>, boxing, parsing, equality), arrays of
        all component types, inheritance with virtual/interface dispatch, static fields, <code>instanceof/cast</code>{" "}
        checks, full arithmetic/branch/switch opcode coverage, <code>try/catch</code> and <code>athrow</code> over
        the exception-table subset, and a TeaVM-inspired classlib surface (<code>Math</code>, radix parsing/formatting,
        bit utilities, <code>Character</code> casing/classification, <code>Throwable</code> messages). On top of that,
        the bundled JDK classes are reimplemented and translated together with your classes: collections
        (<code>ArrayList</code>, <code>LinkedList</code>, <code>HashMap</code>/<code>LinkedHashMap</code>, sets, views,
        iterators, <code>Arrays</code>/<code>Collections</code>/<code>Objects</code> helpers), <code>Random</code> with
        exact seeded JDK sequences, <code>StringTokenizer</code>, <code>Optional</code>, <code>BigInteger</code>, and
        in-memory IO (<code>ByteArray*Stream</code>, <code>StringReader/Writer</code>, <code>BufferedReader</code>,
        <code>PrintWriter</code>) — with JDK <code>equals/hashCode/toString</code> contracts for collections. Detection is precise:
        the coverage stage lists every unsupported construct with class, method and reason.
      </p>
      <p>Explicitly <strong>not</strong> supported in translation (each is a reported blocker, never a silent stub):</p>
      <ul>
        <li>exception flows outside the subset: host-side failures reported as JS errors, no stack-trace frames,
          and <code>finally</code> only as far as javac&apos;s duplicated-handler patterns (monitors remain unsupported);</li>
        <li>native methods and JNI libraries;</li>
        <li>monitorenter/monitorexit, jsr/ret, multianewarray;</li>
        <li><code>invokedynamic</code> other than string concatenation;</li>
        <li>JDK APIs outside the whitelist (GUI, sockets, NIO, reflection, threads, …) — detected during analysis;</li>
        <li>hash-bucket iteration order: <code>HashMap</code>/<code>HashSet</code> iterate in insertion order here, not JDK bucket order.</li>
      </ul>

      <h2>Security model &amp; limits</h2>
      <p>
        Everything runs in the browser: there is no server-side compilation or execution of uploaded code, and no server
        secrets exist to leak. Extracted code only ever runs inside a Web Worker (translated modules) or a sandboxed
        iframe (packaged HTML apps), both of which you stop explicitly. Hostile archives are rejected before extraction:
      </p>
      <ul>
        <li>max archive size {formatBytes(DEFAULT_LIMITS.maxArchiveBytes)};</li>
        <li>{formatBytes(DEFAULT_LIMITS.maxEntryUncompressed)} per entry (entry count itself is unlimited), {formatBytes(DEFAULT_LIMITS.maxTotalUncompressed)} total uncompressed;</li>
        <li>compression-ratio limit {DEFAULT_LIMITS.maxCompressionRatio}× (archive-bomb guard);</li>
        <li>path traversal (ZIP-Slip), absolute paths, duplicate entries, symlinks and encrypted entries are rejected.</li>
      </ul>

      <h2>Output project layout</h2>
      <p>
        <span className="mono">index.html</span> · <span className="mono">package.json</span> ·{" "}
        <span className="mono">README.md</span> · <span className="mono">runtime/runtime.js</span> ·{" "}
        <span className="mono">wasm/</span> · <span className="mono">src/main.js</span> ·{" "}
        <span className="mono">assets/</span> (your resources, strategy B/D) ·{" "}
        <span className="mono">config/runtime.json</span> (entry point, memory pages, host API list) ·{" "}
        <span className="mono">diagnostics/compatibility-report.json</span> — plus{" "}
        <span className="mono">MIGRATION_PLAN.md</span> for strategy D. Serve the folder with any static file server.
      </p>

      <h2>Runtime &amp; memory model</h2>
      <p>
        Translated modules export <span className="mono">memory</span>, <span className="mono">run</span> and{" "}
        <span className="mono">main</span>. Call frames live in a dedicated stack region below the heap; the heap grows
        via <code>memory.grow</code> up to the configured maximum. The host runtime implements allocation, string
        interning, StringBuilder buffers, boxing and console output. Entry-point arguments are an empty{" "}
        <code>String[]</code>; stdin reads return EOF — console-input programs are out of scope for now and would be
        surfaced as such.
      </p>
    </div>
  );
}
