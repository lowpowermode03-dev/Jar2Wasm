# Jar2Wasm

Convert Java `.jar` files and supported `.zip` packages into runnable
WebAssembly-powered web applications — **entirely in the browser**. No Java,
Rust, or Emscripten installation is needed; nothing is uploaded to a server.

## What it does

1. **Upload** a JAR/ZIP (drag & drop, multi-file queue, or one of the bundled samples).
2. **Analyze** the package: manifest/Main-Class, Java version, class/resource
   counts, dependencies (Maven/Gradle/nested archives), native libraries,
   existing WASM assets, and JDK-API compatibility findings.
3. **Pick a strategy** (with a reasoned recommendation you can override):
   - **A · JVM in WebAssembly** — *not bundled.* Apps that need it (native/JNI,
     deep JDK surface) are identified and routed to D with the reasoning recorded.
   - **B · Bytecode → WASM translation** — real JVM-to-WebAssembly translation:
     `.class` files are parsed and emitted as a WASM module with a host runtime.
     Refused when coverage finds unsupported constructs (native methods,
     jsr/ret, multianewarray, non-whitelisted JDK APIs, …) — never silently
     faked. (`monitorenter`/`monitorexit` compile away as no-ops: the
     runtime is single-threaded, so uncontended locks cost nothing.)
     The translated subset includes try/catch + `athrow` exception handling
     and a TeaVM-inspired classlib surface (Math, radix parse/format, bit
     utilities, Character casing, Throwable messages), plus bundled
     reimplementations of the JDK classes translated alongside yours:
     collections (ArrayList/LinkedList/HashMap/LinkedHashMap/HashSet/
     LinkedHashSet, views, iterators, Arrays/Collections/Objects helpers),
     Random (exact seeded JDK sequences), StringTokenizer, Optional,
     BigInteger, and in-memory IO (ByteArray streams, StringReader/
     StringWriter, BufferedReader, PrintWriter).
   - **C · Existing-WASM packaging** — validate the included `.wasm` module(s)
     and repackage the app verbatim with its HTML/JS entry point.
   - **D · Compatibility report + migration plan** — full incompatibility
     report and a structured porting plan; produces no executable, honestly.
4. **Run** the result in a sandboxed Web Worker preview (or sandboxed iframe
   for HTML apps) with console output, stop/restart, and fullscreen.
5. **Download** a deterministic ZIP project: `index.html`, `runtime/`,
   `wasm/`, `src/`, `assets/`, `config/`, `diagnostics/compatibility-report.json`,
   `README.md`, `package.json`.

Conversion runs a real 12-stage pipeline (validation → security scan →
detection → parsing → inventory → API analysis → strategy → coverage →
translation → generation → packaging → verification) with real progress and
logs. Generated projects are kept in the browser's Projects page
(IndexedDB); conversion attempts are recorded in Conversion History
(localStorage).

## Update log

Release-by-release history lives in **[CHANGELOG.md](CHANGELOG.md)** and on the
in-app **`/updates`** page (generated from `lib/updates.ts`) — 11 releases from
the first engine (1.0.0) through the networking bridge, best-effort mode, the
free hosted gateways, and 1.1.0's zero-setup hosted-gateway default. Historical
"honest limits" are preserved per release so you can see limitations arrive and
get retired.

## Security model

- Archives are validated **before** extraction: ZIP-Slip traversal, absolute
  paths, duplicates, symlinks, encryption flags, entry/size limits and
  compression-ratio (archive-bomb) limits.
- Uploaded code never runs on a server — there is no server side. Translated
  modules run only inside a Web Worker you control; packaged HTML apps run in
  a sandboxed iframe.
- No accounts, no paid APIs, no telemetry.

## Architecture

| Module | Role |
| --- | --- |
| `lib/zipinspect.ts` | ZIP central-directory parsing (ZIP64), security policy, safe extraction (fflate) |
| `lib/classfile.ts` | JVM class-file parser (JVMS §4) + instruction decoder |
| `lib/descriptor.ts` | Field/method descriptor parsing |
| `lib/analyze.ts` | Package analysis: manifest, versions, deps, resources, API findings |
| `lib/wasminfo.ts` | WASM validation + import/export inspection |
| `lib/translator.ts` + `lib/emit.ts` | Bytecode → WebAssembly translator + coverage assessment |
| `lib/host.ts` / `lib/runtimeTemplate.ts` | Host runtime (`env.*` imports) + standalone runtime/preview-worker source for generated projects |
| `lib/output.ts` | Output project generation (strategies B/C/D) + deterministic ZIP |
| `lib/pipeline.ts` | 12-stage conversion orchestration + strategy recommendation |
| `lib/store.ts` | Browser persistence (history, projects) |
| `lib/gateway.ts` | Hosted socket-gateway defaults (URL + shared token) — the zero-setup default for everyone |
| `lib/updates.ts` | Update-log registry rendered at `/updates` and mirrored in `CHANGELOG.md` |
| `app/` | Next.js UI: Converter, Projects, Conversion History, Documentation, About |

## Develop

```bash
npm install
npm run samples     # (re)generate public/samples/*.jar|zip fixtures
npm run dev         # http://localhost:3000
npm test            # vitest suite (analysis, security, translator, output, pipeline)
npm run typecheck
npm run build
```

Sample fixtures in `public/samples/` are hand-assembled by
`scripts/make-samples.mjs` (no JDK required); the runnable ones were
verified against a real JVM oracle, and their expected outputs are encoded
in `tests/translator.test.ts`.

## Honest limitations

Strategy B targets console-style applications over a whitelisted JDK surface
(System.out printing, String/StringBuilder operations, boxing, arrays,
inheritance + virtual dispatch, tableswitch/lookupswitch, invokedynamic
string concatenation, Math helpers, collections, in-memory IO, Random,
BigInteger — see the strategy B notes above). `java.io.File`, file streams,
`RandomAccessFile`, `java.net.URL` value semantics and the AWT `Point`/
`Dimension` value classes are implemented over an in-memory virtual file
system and pure parsing/equality. Networking is bridged rather than
refused: HTTP (`URL.openStream`, `URLConnection`/`HttpURLConnection`) runs
over synchronous XHR, and raw `java.net.Socket` traffic runs through the
shipped long-poll gateway because browsers have no blocking TCP API and
async WebSocket callbacks cannot fire while the single-threaded WASM
`run()` blocks the event loop. The free hosted Supabase Edge gateway
(`gateway/supabase/`) is the **default for everyone** — previews and
downloaded projects carry it automatically with zero setup
(`lib/gateway.ts`); Config → Networking switches to your own/local gateway
(`node gateway/socket-gateway.mjs`, required for `127.0.0.1` targets, or
the free Vercel deployment in `gateway/vercel/`) or turns it off. Native methods,
real thread execution, GUI windows and reflection remain strict-mode
blockers (strategy D) — unless best-effort conversion is enabled
(Config → Best-effort), in which case unsupported calls convert to labeled
runtime stubs throwing `UnsupportedOperationException`. HashMap/HashSet
iteration follows insertion order rather than JDK bucket order. See the
in-app Documentation page for the full list.
