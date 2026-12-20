import { buildInfo } from "@/lib/backends";

export const metadata = { title: "About — Jar2Wasm" };

export default function AboutPage() {
  return (
    <div className="prose">
      <h1>About Jar2Wasm</h1>
      <p className="lede">
        Jar2Wasm is a browser-based engineering tool that converts Java <span className="mono">.jar</span> files and
        supported <span className="mono">.zip</span> packages into runnable WebAssembly-powered web applications —
        entirely on your machine, with no uploads, accounts, or paid APIs.
      </p>

      <p className="small muted mono">
        Jar2Wasm {buildInfo().jar2wasm} · translator {buildInfo().translator} · TeaVM: {buildInfo().teavm}
      </p>

      <h2>What it does</h2>
      <ul>
        <li><strong>Inspects</strong> packages deeply: manifest and entry points, bytecode versions, class/resource/dependency inventories, native libraries, existing WASM assets, and JDK-API compatibility findings.</li>
        <li><strong>Translates</strong> supported JVM bytecode to real WebAssembly modules (strategy B) and packages them with a host runtime you can preview in a sandboxed worker and download as a complete web project.</li>
        <li><strong>Repackages</strong> applications that already ship WebAssembly (strategy C) after validating their modules.</li>
        <li><strong>Reports honestly</strong> when an app cannot be converted (strategy D): a compatibility report and migration plan instead of a fake port.</li>
      </ul>

      <h2>What it deliberately does not do</h2>
      <ul>
        <li>It does not pretend Emscripten compiles Java — Emscripten targets C/C++. JavaScript transpilation is likewise not WebAssembly compilation, and is not what happens here.</li>
        <li>It does not ship a JVM-in-WebAssembly build. Apps that need one (native code, deep JDK surface) are identified and documented, not silently approximated.</li>
        <li>It never executes uploaded code on a server, because there is no server side: analysis, translation and preview all run in your browser tab.</li>
        <li>It does not claim complete Java compatibility. Coverage limits (exceptions, native methods, threads, GUI, networking, reflection) are enforced by the translator and reported precisely.</li>
      </ul>

      <h2>Architecture</h2>
      <p>
        The codebase is modular, mirroring a production split without the infrastructure bill: a pure analysis engine
        (archive safety, class-file parsing, compatibility scanning), a translator that emits WebAssembly from bytecode, a
        host runtime that generated projects carry with them, an output generator for strategies B/C/D, and a small
        orchestration pipeline that drives the 12 conversion stages with real progress and logs. Because conversion is
        browser-side by design, there are no serverless execution limits to work around and no per-conversion cost.
        Projects and history persist locally in IndexedDB/localStorage only.
      </p>
      <p>
        The engine room is verified the boring way: sample JARs/ZIPs (hello-world, loops &amp; StringBuilder, inheritance
        + arrays + switch, invokedynamic string concatenation, resources, native-lib rejection, existing-WASM and
        source-project packages, corrupted archives) are exercised by an automated test suite, and the runnable samples&rsquo;
        expected outputs were cross-checked against a real JVM before being encoded as expectations.
      </p>

      <h2>Backends &amp; verification</h2>
      <p>
        Five backends are registered and assessed for every package: the native bytecode translator (strategy B), the
        existing-WASM packager (C), the report/migration backend (D), TeaVM, and JVM-in-WebAssembly. The last two are
        shown honestly as unavailable in this browser build — both need a JVM to run, and pretending otherwise would be
        fake. Every produced artifact then goes through a verification center that re-opens the ZIP and validates its
        contents before success is declared; stage timings and toolchain versions are recorded for reproducibility.
      </p>

      <h2>Principles</h2>
      <ul>
        <li><strong>Real work only.</strong> Progress bars move when computation finishes; logs are findings, not theater.</li>
        <li><strong>Honest failure.</strong> Unsupported constructs refuse translation with named reasons; strategy D explains the path forward.</li>
        <li><strong>Safe by construction.</strong> Hostile archives are rejected by policy before extraction; generated code runs in workers/sandboxed frames under your control.</li>
        <li><strong>Yours.</strong> Outputs are deterministic ZIPs you can serve anywhere, with the runtime source included.</li>
      </ul>
    </div>
  );
}
