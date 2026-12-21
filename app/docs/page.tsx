import { DEFAULT_LIMITS, formatBytes } from "@/lib/zipinspect";
import { HOST_IMPORTS } from "@/lib/translator";
import { BACKENDS } from "@/lib/backends";
import { API_DATABASE } from "@/lib/apidb";
import { HARD_CAPS } from "@/lib/config";
import { SAMPLE_GROUPS } from "@/lib/samples";

export const metadata = { title: "Documentation — Jar2Wasm" };

export default function DocsPage() {
  return (
    <div className="prose">
      <h1>Documentation</h1>
      <p className="lede">
        How Jar2Wasm works, what each conversion strategy really does, which Java surface is supported, and where the
        hard limits are. Everything on this page describes behavior that is implemented and tested — not aspirations.
      </p>

      <p className="small muted">
        <strong>Contents:</strong>{" "}
        <a href="#pipeline">Pipeline</a> · <a href="#strategies">Strategies</a> ·{" "}
        <a href="#supported-surface">Supported surface</a> · <a href="#security-model">Security model</a> ·{" "}
        <a href="#output-layout">Output layout</a> · <a href="#runtime-model">Runtime & memory</a> ·{" "}
        <a href="#backends">Backends</a> · <a href="#api-database">API database</a> ·{" "}
        <a href="#verification">Verification</a> · <a href="#configuration">Configuration</a> ·{" "}
        <a href="#browser-runtime">Browser runtime</a> · <a href="#sample-laboratory">Samples</a> ·{" "}
        <a href="/features">Feature index</a> ·{" "}
        <a href="/updates">Update log</a>
      </p>

      <h2 id="pipeline">The 12-stage conversion pipeline</h2>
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

      <h2 id="strategies">Conversion strategies</h2>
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

      <h2 id="supported-surface">Supported Java surface (strategy B)</h2>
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
          and <code>finally</code> only as far as javac&apos;s duplicated-handler patterns;
          <code>synchronized</code> blocks compile (monitorenter/monitorexit are no-ops in the single-threaded runtime);</li>
        <li>native methods and JNI libraries;</li>
        <li>jsr/ret (pre-1.5 <code>finally</code> subroutines), multianewarray;</li>
        <li><code>invokedynamic</code> other than string concatenation;</li>
        <li>JDK APIs outside the whitelist (GUI windows, NIO channels, reflection, real thread execution, …) —
          detected during analysis: refused in strict mode, or converted to labeled runtime stubs in best-effort mode;</li>
        <li>hash-bucket iteration order: <code>HashMap</code>/<code>HashSet</code> iterate in insertion order here, not JDK bucket order.</li>
      </ul>

      <h2 id="security-model">Security model &amp; limits</h2>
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

      <h2 id="output-layout">Output project layout</h2>
      <p>
        <span className="mono">index.html</span> · <span className="mono">package.json</span> ·{" "}
        <span className="mono">README.md</span> · <span className="mono">runtime/runtime.js</span> ·{" "}
        <span className="mono">wasm/</span> · <span className="mono">src/main.js</span> ·{" "}
        <span className="mono">assets/</span> (your resources, strategy B/D) ·{" "}
        <span className="mono">config/runtime.json</span> (entry point, memory pages, host API list) ·{" "}
        <span className="mono">diagnostics/compatibility-report.json</span> — plus{" "}
        <span className="mono">MIGRATION_PLAN.md</span> for strategy D. Serve the folder with any static file server.
      </p>

      <h2 id="runtime-model">Runtime &amp; memory model</h2>
      <p>
        Translated modules export <span className="mono">memory</span>, <span className="mono">run</span> and{" "}
        <span className="mono">main</span>. Call frames live in a dedicated stack region below the heap; the heap grows
        via <code>memory.grow</code> up to the configured maximum. The host runtime implements allocation, string
        interning, StringBuilder buffers, boxing and console output. Entry-point arguments are an empty{" "}
        <code>String[]</code>; stdin reads return EOF — console-input programs are out of scope for now and would be
        surfaced as such.
      </p>

      <h2 id="backends">Backends</h2>
      <p>
        Five backends are registered. Three run in this browser build; two are assessed for every package but are
        honestly unavailable here because they require a JVM, which cannot execute inside a browser tab and is not
        bundled. The table below is generated from the same registry the converter uses — statuses cannot drift from
        the UI.
      </p>
      <table className="tbl">
        <thead><tr><th>Backend</th><th>Status</th><th>Strategy</th><th>Notes</th></tr></thead>
        <tbody>
          {BACKENDS.map((b) => (
            <tr key={b.id}>
              <td style={{ fontWeight: 600 }}>{b.name}</td>
              <td>{b.available ? <span className="badge badge-ok">available</span> : <span className="badge badge-warn">not in browser build</span>}</td>
              <td className="mono small">{b.strategy ?? "—"}</td>
              <td className="small muted">{b.unavailableReason ?? b.blurb}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        TeaVM remains the recommended local toolchain for apps whose classlib surface exceeds the native subset: run
        TeaVM&apos;s CLI on a machine with a JDK, then drop its output package back into Jar2Wasm — the wasm-package
        backend validates and repackages it. Nothing is faked in between.
      </p>

      <h2 id="api-database">API compatibility database</h2>
      <p>
        The <span className="mono">Inspector → API surface</span> tab classifies every constant-pool class reference
        through this database (longest-prefix match). “Translated” = bytecode emitted directly; “hosted” = implemented
        by the included host runtime; “unsupported” = refused with a named reason (not approximated). The TeaVM column
        records what TeaVM&apos;s classlib covers, for migration planning. Generated live from the shipped registry:
      </p>
      <table className="tbl">
        <thead><tr><th>Prefix</th><th>Area</th><th>Jar2Wasm native</th><th>TeaVM</th><th>Note / browser alternative</th></tr></thead>
        <tbody>
          {API_DATABASE.map((e) => (
            <tr key={e.prefix}>
              <td className="mono small">{e.prefix}</td>
              <td style={{ fontWeight: 600 }}>{e.label}</td>
              <td><span className={`badge ${e.native === "unsupported" ? "badge-err" : "badge-ok"}`}>{e.native}</span></td>
              <td><span className={`badge ${e.teavm === "unsupported" ? "badge-warn" : "badge-ok"}`}>{e.teavm}</span></td>
              <td className="small muted">{e.note}{e.replacement ? ` Alternative: ${e.replacement}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 id="verification">Verification center</h2>
      <p>
        Producing a file is not success. After ZIP generation the pipeline re-opens the artifact and checks it:
        archive integrity (two independent ZIP readers), report presence, WASM presence and validity (module
        instantiation, expected exports for strategy B, original-path preservation for strategy C), strategy
        consistency, and size sanity. Any failed check fails the conversion — the UI shows the evidence next to the
        download. Per-stage durations and toolchain versions are recorded in the result and embedded in{" "}
        <span className="mono">diagnostics/compatibility-report.json</span>.
      </p>

      <h2 id="configuration">Configuration &amp; security limits</h2>
      <p>
        The Converter&apos;s <strong>Conversion settings</strong> panel adjusts archive limits and WASM memory pages.
        Values are clamped to hard browser caps and every adjustment is reported in the panel; importing a config
        JSON never throws the app into a broken state. Defaults and caps, live from the code:
      </p>
      <ul>
        <li>upload size: default {formatBytes(DEFAULT_LIMITS.maxArchiveBytes)}, hard cap {formatBytes(HARD_CAPS.maxArchiveBytes)};</li>
        <li>per-entry uncompressed: default {formatBytes(DEFAULT_LIMITS.maxEntryUncompressed)}, hard cap {formatBytes(HARD_CAPS.maxEntryUncompressed)};</li>
        <li>total uncompressed: default {formatBytes(DEFAULT_LIMITS.maxTotalUncompressed)}, hard cap {formatBytes(HARD_CAPS.maxTotalUncompressed)};</li>
        <li>compression ratio: default {DEFAULT_LIMITS.maxCompressionRatio}×, hard cap {HARD_CAPS.maxCompressionRatio.toLocaleString()}×.</li>
      </ul>
      <p>
        Nested archives are re-scanned under the same policy at every level (depth ≤ 2, node budget enforced), so a
        hostile inner JAR cannot smuggle entries past the outer checks.
      </p>
      <p>
        <strong>Socket gateway (default for everyone):</strong> the default config enables the free hosted socket
        gateway (<span className="mono">lib/gateway.ts</span>) so raw <span className="mono">java.net.Socket</span> traffic works with zero setup;
        imported configs without a gateway field get the same default, invalid values fall back to it with a reported
        adjustment, and an explicit <span className="mono">socketGatewayEnabled: false</span> (“Off”) is preserved across
        export/import. Choose your own/local gateway in Conversion settings → Networking when you need loopback
        (<span className="mono">127.0.0.1</span>) targets or a private deployment.
      </p>

      <h2 id="browser-runtime">Browser runtime</h2>
      <ul>
        <li><strong>Isolation:</strong> translated modules run in a dedicated Web Worker; Stop terminates the worker outright. Strategy C HTML runs in a sandboxed iframe.</li>
        <li><strong>Console:</strong> stdout/stderr stream back over <code>postMessage</code> with an error inspector line for traps and host failures.</li>
        <li><strong>Virtual filesystem &amp; storage:</strong> the host runtime keeps app files in memory only. There is no persistence bridge to <code>localStorage</code>/<code>IndexedDB</code> — code that expects persistence is refused at coverage/analysis time rather than partially emulated.</li>
        <li><strong>Networking:</strong> HTTP works in-browser — <code>URL.openStream</code> and <code>URLConnection</code>/<code>HttpURLConnection</code> run over synchronous XHR (the page&apos;s CORS policy applies, exactly as it would to <code>fetch</code>). Raw TCP (<code>java.net.Socket</code>) cannot run directly: browsers expose no blocking TCP, and async WebSocket callbacks can never fire while the single-threaded WASM <code>run()</code> blocks the event loop. Every raw-socket path therefore goes through the long-poll socket gateway, which holds the real TCP connection while the page polls it synchronously — the closest possible equivalent to a WebSocket bridge for a blocking guest. <strong>The free hosted gateway (Supabase Edge, <code>gateway/supabase/</code>) is on by default for everyone</strong> — zero setup in the preview and in downloaded projects (<code>socketGateway</code> in the generated <code>config/runtime.json</code>). Config → Networking switches between that hosted default, your own gateway (the local <code>node gateway/socket-gateway.mjs</code> — required for loopback targets like <code>127.0.0.1</code>, which a hosted gateway cannot reach — or a self-hosted Vercel/Supabase deployment with your own <code>JAR2WASM_GATEWAY_TOKEN</code>), or Off (sockets then fail loudly with a catchable <code>SocketException</code>). Honest hosted caveats: the shared hosted token ships in client code by design (see <code>lib/gateway.ts</code>), sessions are best-effort serverless memory, and long-polls cap at 25 s per invocation (the runtime re-polls). ServerSocket/UDP remain unbridged — browsers cannot listen on ports. See the <a href="/updates">update log</a> for how this evolved (1.0.6 → 1.0.8 → 1.1.0).</li>
        <li><strong>Best-effort conversion:</strong> strict mode refuses JARs that reference unsupported APIs. Enabling Config → Best-effort converts them anyway: each unsupported call site becomes a labeled stub throwing <code>UnsupportedOperationException</code> at runtime (catchable, and listed in <code>diagnostics/compatibility-report.json</code> under <code>coverage.stubs</code>) so the rest of the application still runs.</li>
        <li><strong>Display:</strong> preview sizes are adjustable, with a fullscreen mode; the downloadable project is a plain static site you can restyle freely.</li>
      </ul>

      <h2 id="sample-laboratory">Sample laboratory</h2>
      <p>
        Every fixture below is generated by <span className="mono">scripts/make-samples.mjs</span> (hand-assembled
        bytecode, cross-checked against a real JVM during development) and exercised by the automated test suite.
        Click one on the Converter to analyze it:
      </p>
      {SAMPLE_GROUPS.map((g) => (
        <div key={g.id}>
          <h3>{g.label}</h3>
          <table className="tbl">
            <thead><tr><th>Sample</th><th>What it is</th><th>Expected</th></tr></thead>
            <tbody>
              {g.samples.map((sm) => (
                <tr key={sm.name}>
                  <td className="mono small" style={{ fontWeight: 600 }}>{sm.name}</td>
                  <td className="small muted">{sm.title} — {sm.desc}</td>
                  <td><span className="badge badge-strat">{sm.expect}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
