// Update log registry: the single source of truth for the /updates page
// (and mirrored in CHANGELOG.md at the repo root — a test keeps the two in
// sync). Newest first. Every entry describes work that actually shipped;
// "limits" records the honest caveats that were true at that release, so
// the log doubles as an archaeology of what the tool could and could not
// do at each step. Keep the newest entry's version in sync with
// JAR2WASM_VERSION in lib/backends.ts (a test enforces this).

export type UpdateKind = "major" | "minor" | "patch" | "initial";

export interface UpdateEntry {
  /** Anchor slug, unique. */
  id: string;
  version: string;
  date: string; // ISO yyyy-mm-dd
  title: string;
  codename?: string;
  kind: UpdateKind;
  summary: string;
  highlights: string[];
  fixes?: string[];
  limits?: string[];
  tags: string[];
}

export const UPDATES: UpdateEntry[] = [
  {
    id: "v1-2-1-zip-timezone-fix",
    version: "1.2.1",
    date: "2026-12-21",
    title: "Zip download timezone fix (Americas)",
    codename: "1980, safely",
    kind: "patch",
    summary:
      "Downloading a generated project threw '[error] date not in range 1980-2099' for every user west of UTC. The deterministic-zip fixed timestamp was a UTC instant on the DOS epoch boundary (1980-01-01T00:00:00Z), which is still Dec 1979 in local time across the Americas — and the zip library validates the local year. Fixed by constructing the fixed mtime in local time (mid-1980, noon), which is in-range everywhere and byte-identical in every timezone. Our test environment runs UTC, which is why this shipped unnoticed in 1.2.0.",
    highlights: [
      "Root cause: fflate converts zip entry timestamps with local-time date fields (getFullYear() - 1980), and our deterministic-packaging default was the UTC instant 1980-01-01T00:00:00Z — 1979-12-31 19:00 in US Eastern — so zipSync threw 'date not in range 1980-2099' on every project download for Americas users.",
      "Fix: zipOutputProject now builds its fixed mtime fresh per call as local time (15 June 1980, noon). Local construction lands safely inside the DOS range at every UTC offset (±14h extremes included) and yields identical DOS bytes in all timezones, preserving the deterministic-output guarantee.",
      "Regression test (tests/output.test.ts) switches the process timezone to America/New_York (UTC-5) and Pacific/Kiritimati (UTC+14) and asserts byte-identical zips with no throw — plus a sanity check that the old UTC-boundary date really is 1979 in New York, so the test cannot silently go vacuous.",
      "No other call sites feed boundary dates to the zipper: sample generation uses current-time mtimes, and generatedAt strings in project files are informational text, not zip entry dates.",
    ],
    fixes: [
      "Project-download ZIP failure ('date not in range 1980-2099') for all users in negative UTC offsets — the error surfaced raw in the browser console/UI on every export attempt.",
    ],
    tags: ["bugfix", "zip", "timezone", "fflate", "deterministic-output"],
  },
  {
    id: "v1-2-0-headless-gui-serialization",
    version: "1.2.0",
    date: "2026-12-21",
    title: "Headless AWT/Swing + Java serialization subset",
    codename: "Fourteen blockers, retired",
    kind: "minor",
    summary:
      "The 14 hard blockers from real-world JAR profiles — BufferedImage, Canvas, MouseInfo, PointerInfo, Robot, JOptionPane, UIManager, BorderLayout, Graphics, JFileChooser, FileNameExtensionFilter, SwingUtilities, and both serialization streams — are implemented as a real headless subset in both hosts (~440 new host imports). GUI and serialization findings drop from blockers to warnings, three new samples prove oracle-verbatim behavior, and the reader even consumes genuine JVM serialization streams byte-for-byte.",
    highlights: [
      "BufferedImage + Graphics rasterizer: in-memory pixel buffers with getRGB/setRGB (single + array forms), TYPE_* constants, raster/color-model shells, scaled copies, and a Graphics implementation (lines, rects, ovals, arcs, polygons, drawImage with clipping/translation/color) that paints into the image so pixels read back exactly like a JVM — guisubset.jar output is oracle-verbatim.",
      "Canvas/Component/Container state + BorderLayout: bounds, size, location, colors, children, and layout() honoring NORTH/SOUTH/EAST/WEST/CENTER regions with hgap/vgap. BorderLayout's region constants are pseudo string statics allocated as real String data (getstatic NORTH prints \"North\" exactly like a JVM).",
      "AWT value classes completed: Color (RGB/HSB/HSL construction, decode, getColor), full Rectangle geometry, Insets, and complete AffineTransform math (rotate/scale/shear/concat/invert/determinant) stored in guest memory.",
      "Device APIs go synthetic instead of throwing: MouseInfo reports 1 button and a pointer at (0,0) on device 0; Robot captures a blank BufferedImage and black pixels; neither raises HeadlessException/AWTException in the browser runtime (headless.jar documents and tests the exact values).",
      "Swing headless subset: JOptionPane dialogs answer YES_OPTION / empty input without showing UI and keep value/options/message state; UIManager is a real defaults store (put/get with unboxing, Metal/Nimbus look-and-feel rows); JFileChooser + FileNameExtensionFilter track selected file/filter/mode; SwingUtilities.invokeLater runs the Runnable synchronously (the runtime is single-threaded) and isEventDispatchThread is always true.",
      "Java serialization subset with the real wire format: AC ED header, TC_OBJECT/CLASSDESC/STRING/LONGSTRING/ARRAY/NULL/REFERENCE with handle tables, MUTF-8 strings, boxed primitives, BigInteger synthesis, and TC_BLOCKDATA buffering for top-level primitives — streams are byte-size-identical to OpenJDK for plain data classes (serdemo.jar prints the same 121-byte size and magic). Field metadata (serialMeta: own fields + super chain, superclass-first flattening in the host) is emitted by the translator and plumbed through the preview worker, generated runtime.json, and both hosts.",
      "Interop both ways we can honestly claim: our ObjectInputStream reads genuine JVM-produced streams (serread.jar embeds the exact 121 OpenJDK bytes, including JVM field ordering and a computed serialVersionUID, and reads the object back verbatim). Analyzer and API database reclassified: all 14 former blockers are now warnings with precise subset notes, and apidb marks the implemented classes hosted.",
      "Dual-host parity held the whole way: every new import is implemented identically in lib/host.ts and lib/runtimeTemplate.ts, guarded by tests/hostsync.test.ts plus 16 new tests in tests/guisubset.test.ts (oracle-verbatim GUI output, serialization round-trip + stream size, JVM-byte read-back, synthetic device values). Full suite: 139/139.",
    ],
    fixes: [
      "Coverage now accepts dispatch plans: SwingUtilities.invokeLater/invokeAndWait enqueue every guest Runnable implementor so emit can build real dispatch groups (previously: 'Static call could not be resolved'); noop and printlnObject static plans are accepted too.",
      "Byte-array typecode corrected from 4 to 8 (the JVM newarray code for byte) in both hosts' allocByteArrayFromJs — a latent interop bug since the networking wave.",
      "baosInit actually creates the ByteArrayOutputStream record now; previously an ObjectOutputStream drain lazily created a FileOutputStream record at the same pointer and size() crashed reading .bytes.length.",
      "Descriptor corrections found by the JVM oracle: BufferedImage.setRGB is (III)V (was mis-keyed (IIII)V), the (III)V BufferedImage constructor is classified, and FileNameExtensionFilter's ctor is the real (String, String[]) varargs form in translator + both hosts.",
      "ObjectInputStream float/double classdata reads used little-endian getters after big-endian assembly (2.5 round-tripped as 5.375E-321); fixed in both hosts. JFileChooser.getSelectedFile() now returns null until a file is set, matching the JVM (it previously invented a default file).",
      "The best-effort sample fixture switched its stub demo from java.awt.Robot (implemented in this release) to java.awt.Frame, keeping the labeled-stub demonstration honest; docs/tests updated to match.",
    ],
    limits: [
      "No real windows, dialogs, or text rendering: Graphics text drawing is a no-op, 2D transform/stroke/hint setters are accepted but not applied to rasterization, and JOptionPane/JFileChooser show nothing (documented headless defaults instead).",
      "Serialization covers plain field-based Serializable classes only: custom writeObject/readObject/readResolve, enums, and Externalizable are not honored. Our writer emits serialVersionUID 0, so a stock JVM would reject our streams on SUID mismatch (our reader accepts genuine JVM streams and ignores their SUID). Stream field order follows translator layout, not the JVM's sorted order — same byte count, same round-trip.",
      "Device surfaces are synthetic: Robot screen capture is a blank image and MouseInfo a static pointer. Code that branches on real screen pixels or multi-button mice will see the documented constants (0,0 / device 0 / 1 button / black), never live hardware state.",
    ],
    tags: ["awt", "swing", "headless-gui", "bufferedimage", "graphics", "serialization", "object-streams", "interop"],
  },
  {
    id: "v1-1-0-gateway-for-everyone",
    version: "1.1.0",
    date: "2026-12-21",
    title: "Gateway for everyone + the big update log",
    codename: "Zero-setup sockets",
    kind: "minor",
    summary:
      "The free hosted socket gateway is now the built-in default for every user, every preview, and every downloaded project — raw TCP (the WebSocket-equivalent transport) works with zero setup, including in generated projects that have never seen a Config panel. This page — a huge, release-by-release update log — ships with it, plus a matching CHANGELOG.md.",
    highlights: [
      "Hosted gateway by default: lib/gateway.ts is the single source of truth (URL + shared token + helpers); defaultConfig(), normalizeConfig(), and the conversion pipeline all resolve to the free hosted Supabase Edge gateway (gateway/supabase/) when no custom gateway is configured — so previews, downloaded projects (config/runtime.json), and programmatic pipeline runs all carry it automatically.",
      "Config → Networking is now a clear three-way Gateway mode selector: 'Hosted gateway — default for everyone (zero setup)', 'My own gateway' (local node gateway/socket-gateway.mjs or your own Vercel/Supabase deployment, with its own token), or 'Off' (raw sockets fail loudly; HTTP unaffected). Old saved configs migrate automatically; custom gateways are preserved.",
      "Explicit opt-out that survives export/import: socketGatewayEnabled=false is a first-class config field, serialized and restored, so 'Off' can never be silently resurrected by the new default.",
      "Analyzer and API database now say what is true: java.net.Socket findings read 'supported via the socket gateway — on by default', the pipeline log names the resolved gateway per conversion, and the preview header shows 'hosted default (on for everyone)'.",
      "The update log itself: /updates renders this registry as a timeline (releases, highlights, fixes, honest limits, stats), linked from the top nav, mirrored in CHANGELOG.md, and guarded by tests so the page, the file, and the shipped version cannot drift apart.",
      "Features registry refreshed: the hosted-default gateway is its own shipped feature, the stale 'networking APIs planned' entry is replaced by the still-true ServerSocket/UDP gap, and the test-suite blurb no longer cites a stale count.",
      "Service-worker cache bumped (jar2wasm-v2) and /updates precached, so returning visitors get the new build instead of a stale shell.",
      "Version bumped to 1.1.0 everywhere it is stamped (footer, diagnostics, artifacts).",
    ],
    fixes: [
      "Configs saved by older versions with no gateway field (or an invalid gateway/token) now fall back to the hosted gateway with a reported adjustment instead of silently losing raw-socket support.",
      "The no-gateway SocketException message in both hosts (TypeScript + generated runtime, kept in parity) now explains the hosted default and the Config → Networking switch instead of only telling you to hand-set a global.",
    ],
    limits: [
      "The hosted token necessarily ships in client-side code — 'for everyone' means shared. It stops casual unauthenticated abuse; it is not a private secret. lib/gateway.ts documents this, and rotation is a two-place change (Supabase secret + lib/gateway.ts).",
      "The hosted gateway cannot reach 127.0.0.1 targets on your machine — loopback servers still need the local gateway ('My own gateway'). Hosted (serverless) sessions are best-effort: isolate rotation can drop a session (clean EOF, never a hang) and /recv caps at 25 s per poll.",
      "ServerSocket and UDP remain unbridged by every gateway variant: browsers cannot listen on ports.",
    ],
    tags: ["gateway", "hosted-by-default", "config", "changelog", "updates-page", "ux"],
  },
  {
    id: "v1-0-9-analyzer-refresh",
    version: "1.0.9",
    date: "2026-12-21",
    title: "Analyzer refresh + entry-point fallback",
    codename: "The report catches up with reality",
    kind: "patch",
    summary:
      "A 181-class Java 5 JAR was reported with networking blockers and 'ENTRY POINT none detected' even though the networking bridge had already shipped. Root cause: the analyzer's patterns and the API database still described java.net as unavailable. This release makes the report match the runtime.",
    highlights: [
      "Networking findings split three ways: an HTTP warning (supported over synchronous XHR, CORS-limited), a client-Socket warning (supported via the gateway), and a remaining server/UDP blocker (ServerSocket/DatagramSocket/MulticastSocket) — the only networking APIs that truly cannot run in a browser page.",
      "lib/apidb.ts corrected: java/net/ is natively 'hosted', and the URL notes describe the live bridge semantics (HTTP ≥ 400 → catchable FileNotFoundException) instead of claiming UnsupportedOperationException.",
      "Entry-point detection falls back to any static main(String[])-shaped method when no public static main exists (non-public mains, mains inside runtime jar entries), with the detection source labeled in the report.",
      "GUI blocker recommendations now point at best-effort mode explicitly instead of dead-ending the user.",
      "New entryfallback.jar sample (package-private static main) plus regression tests asserting the HTTP/socket findings are warnings, not blockers.",
    ],
    fixes: [
      "Stale 'ENTRY POINT none detected' and networking blockers for Socket / URL.openStream / HttpURLConnection / URL.openConnection / URLConnection.getInputStream in real-world JAR reports.",
    ],
    limits: [
      "GUI (AWT/Swing) and Java serialization remain genuine blockers in strict mode; the fix only stops networking from being misreported alongside them.",
    ],
    tags: ["analyzer", "apidb", "entry-point", "fix"],
  },
  {
    id: "v1-0-8-supabase-gateway",
    version: "1.0.8",
    date: "2026-12-21",
    title: "Free hosted gateway on Supabase Edge",
    codename: "Serverless TCP, no server to babysit",
    kind: "patch",
    summary:
      "The socket gateway deployed as a Supabase Edge Function (Deno Deno.connect) — live, health-verified, and token-protected — giving every user a free hosted bridge without running anything locally. (In 1.1.0 this became the automatic default; here it arrived as a deployable option.)",
    highlights: [
      "gateway/supabase/index.ts: the same long-poll protocol (connect/send/recv/close/health) as the local and Vercel gateways, implemented with Deno.connect outbound TCP and EdgeRuntime.waitUntil session pumps.",
      "Deployed and verified live: function jar2wasm-gateway on the project, secret JAR2WASM_GATEWAY_TOKEN set, /health answering {ok, sessions, protected: true}, unauthenticated calls rejected.",
      "Docs and UI updated end-to-end (gateway README, features registry, docs page, Config hints), and gateway/ excluded from the Next.js typecheck since it is standalone Deno code.",
      "Protocol parity preserved: the Supabase gateway speaks the identical connect/send/recv/close/health protocol and token header as the local and Vercel gateways, so changing gateways is a config change, never a code change — the property the 1.1.0 zero-setup default relies on.",
    ],
    limits: [
      "Sessions live in isolate memory: rotation loses them (clean EOF), /recv caps at 25 s per invocation, free-plan quotas apply.",
      "At this release the hosted URL still had to be pasted into Config by hand; the zero-setup default arrived in 1.1.0.",
    ],
    tags: ["gateway", "supabase", "edge-function", "hosted"],
  },
  {
    id: "v1-0-7-vercel-gateway-token",
    version: "1.0.7",
    date: "2026-12-21",
    title: "Free Vercel gateway + gateway token auth",
    codename: "An open relay is nobody's friend",
    kind: "minor",
    summary:
      "A serverless Vercel deployment of the socket gateway (gateway/vercel/) plus optional shared-secret token auth across every gateway variant, threaded end-to-end through config, pipeline, previews, and generated projects.",
    highlights: [
      "gateway/vercel/: one serverless function speaking the identical protocol (token auth, CORS/OPTIONS, 25 s recv cap, idle sweep) — deployable on a free tier in minutes; project configured with root directory and encrypted token env.",
      "Token auth everywhere: JAR2WASM_GATEWAY_TOKEN on the gateway, X-Jar2Wasm-Gateway-Token header from the runtime (both hosts), 401 → catchable SocketException pointing at the config, /health exempt for probes.",
      "socketGatewayToken plumbed config → pipeline → runtime.json → preview worker → generated MAIN_JS_B, so downloaded projects authenticate exactly like the in-browser preview.",
      "Local gateway learned the same token enforcement; embedded SOCKET_GATEWAY_SOURCE regenerated in lockstep (a test asserts byte-identity with gateway/socket-gateway.mjs).",
      "Real-HTTP protocol tests for the Vercel handler: 401 without token, 200 with, full connect/send/recv/close over a real TCP echo server.",
    ],
    fixes: [
      "Generated projects previously dropped the gateway settings from runtime.json; they are now applied by MAIN_JS_B like the preview.",
    ],
    limits: [
      "The Vercel connector could not perform the project's first deployment (a projectSettings schema bug); the source ships ready for a one-click dashboard/git deploy. The Supabase deployment in 1.0.8 is the live hosted path.",
      "Serverless sessions are warm-instance memory — best-effort, as documented.",
    ],
    tags: ["gateway", "vercel", "auth", "token"],
  },
  {
    id: "v1-0-6-networking-besteffort",
    version: "1.0.6",
    date: "2026-12-21",
    title: "Networking bridge + best-effort conversion",
    codename: "The browser finally talks back",
    kind: "minor",
    summary:
      "The release that ended 'networking is a blocker' as a blanket verdict: HTTP over synchronous XHR, raw client TCP through a long-poll gateway (the closest possible equivalent to a WebSocket bridge for a blocking guest), and a best-effort mode that converts JARs with labeled stubs instead of refusing them outright.",
    highlights: [
      "HTTP bridge (both hosts): URL.openStream and URLConnection/HttpURLConnection — methods, properties, request bodies, response headers/codes, error streams, timeouts, status constants — over synchronous XMLHttpRequest, with HTTP ≥ 400 surfacing as catchable FileNotFoundException and the page's CORS policy applying.",
      "Socket gateway: gateway/socket-gateway.mjs (Node built-ins only) holds real TCP connections behind POST /connect, /send, GET /recv long-poll, /close; java.net.Socket/InetAddress/InetSocketAddress run through it in both the TS host and the generated runtime, byte-for-byte mirrored (host-sync test).",
      "Why not WebSocket: async callbacks can never fire while single-threaded WASM run() blocks the event loop — polling through a gateway is the honest equivalent, and the code/docs say so instead of pretending otherwise.",
      "Best-effort mode: strict refusal remains the default, but when enabled, unsupported calls (GUI devices, threads, reflection, unimplemented JDK classes) become labeled runtime stubs throwing catchable UnsupportedOperationException, listed in diagnostics/compatibility-report.json under coverage.stubs.",
      "New samples httpdemo.jar (live HTTP), sockdemo.jar (raw TCP via gateway), besteffort.jar (stub-catching demo) with dual-host tests (fake XHR + real gateway + real TCP echo).",
    ],
    fixes: [
      "URLConnection#getRequestMethod classification gap; cross-realm XHR ArrayBuffer handling in both hosts; generated-project runtime.json now actually carries gateway settings.",
    ],
    limits: [
      "A gateway had to be run and configured by hand (hosted defaults came later); no gateway → loud catchable SocketException by design.",
      "ServerSocket/UDP unbridged; HTTP is CORS-bound like any browser fetch; in-memory streams only on the file side.",
    ],
    tags: ["networking", "http", "socket", "gateway", "best-effort"],
  },
  {
    id: "v1-0-5-java5",
    version: "1.0.5",
    date: "2026-12-21",
    title: "Java 5 acceptance wave",
    codename: "Major 49 joins the party",
    kind: "minor",
    summary:
      "Java 5 (bytecode major 49) JARs — a huge share of real-world archives — translate properly: file IO over an in-memory VFS, URL value semantics, AWT Point/Dimension value classes, and synchronized blocks.",
    highlights: [
      "java.io.File, FileInputStream/FileOutputStream, RandomAccessFile over an in-memory virtual filesystem (mkdirs/exists/length/seek/read/write) in both hosts; nothing touches the host disk.",
      "java.net.URL value semantics: parsing (protocol/host/port/path/query/ref/userInfo), relative resolution, equals/hashCode/sameFile — with live fetching delegated to the HTTP bridge.",
      "AWT Point/Dimension implemented as real translated value classes with fields; AWTException joins the exception table.",
      "synchronized blocks compile: monitorenter/monitorexit emit as no-ops (correct for a single-threaded runtime; uncontended locks cost nothing).",
      "java15.jar fixture (major 49) oracle-verified byte-for-byte against a real JVM in both hosts; constructor dispatch via classifyCtor; a real-static getstatic offset bug in the emitter found and fixed.",
    ],
    fixes: [
      "Static-field access to real translated statics previously omitted the S0 offset in emitted code.",
      "File display paths in host error messages aligned across both hosts.",
    ],
    limits: [
      "The VFS is per-run memory: no persistence bridge to localStorage/IndexedDB yet (still a planned item).",
    ],
    tags: ["java5", "vfs", "file-io", "url", "synchronized"],
  },
  {
    id: "v1-0-4-wave3",
    version: "1.0.4",
    date: "2026-12-20",
    title: "Wave 3: workspace, reproducibility, offline",
    codename: "~45 more shipped capabilities",
    kind: "minor",
    summary:
      "The third overhaul wave: a deep inspector, a batch sample lab, reproducibility re-runs with byte-compare, an offline service worker, and the long tail of workspace polish — all shipped, all tested.",
    highlights: [
      "Deep inspector: WASM section deep-inspection, nested-archive re-scan at depth ≤ 2, instruction inventory, unreachable-class detection, entry-point candidates, dependency/structure tabs.",
      "Sample laboratory batch verification: analyze + convert every runnable fixture in-tab and report per-sample verification results.",
      "Reproducibility: re-run a conversion and byte-compare artifacts, naming differing files; per-file downloads and WASM-only download; log copy + diagnostics preview.",
      "Offline: service-worker app-shell/sample cache with a topbar 'offline-ready' badge; reduced-motion support; visible focus + skip link.",
      "History dashboard stats and JSON export/import merge; projects sorting/storage size; compare swap + JSON/Markdown export.",
    ],
    fixes: [
      "A literal NUL byte snuck into lib/depgraph.ts (found in review, replaced with an explicit \\u0000 escape).",
    ],
    limits: [
      "Offline caching covers the app shell and samples; user files are never cached (read in-memory only, by design).",
    ],
    tags: ["inspector", "batch", "offline", "reproducibility", "workspace"],
  },
  {
    id: "v1-0-3-blueprint-theme",
    version: "1.0.3",
    date: "2026-12-20",
    title: "Blueprint/datasheet theme rewrite",
    codename: "Complete CSS overhaul",
    kind: "patch",
    summary:
      "A complete theme and CSS rewrite: the blueprint/datasheet identity the app still wears — engineering-grid surfaces, mono labels, hard status badges, and legible dense tables for very large reports.",
    highlights: [
      "Full globals.css rewrite around design tokens (surfaces, borders, status colors) with light/dark color-scheme support.",
      "Dense-data engineering look: stat grids, findings blocks, stage pipelines, and console boxes restyled for scanning 181-class reports at a glance.",
      "Focus rings, skip link, and reduced-motion handling landed with the theme (accessibility as part of the visual pass, not an afterthought).",
      "Status color system unified (ok/warn/err/strategy badges shared by tables, findings, pipeline stages, and the verification center) so a 181-class report reads the same everywhere it appears.",
    ],
    limits: [
      "Visual only — no behavior changes; conversion output was untouched.",
    ],
    tags: ["theme", "css", "ui", "accessibility"],
  },
  {
    id: "v1-0-2-overhaul",
    version: "1.0.2",
    date: "2026-12-20",
    title: "The 95-feature overhaul",
    codename: "From converter to engineering tool",
    kind: "minor",
    summary:
      "The first overhaul wave (~95 capabilities): backend registry, compatibility database, deep package analysis, verification center, history/projects persistence, compare tooling, and a rebuilt UI — with an honest shipped-vs-planned feature index instead of marketing counts.",
    highlights: [
      "Backend registry (native / TeaVM-assessed / wasm-package / JVM-in-WASM-assessed / report) with per-package eligibility reasons; unavailable backends say why instead of being faked.",
      "API compatibility database: longest-prefix classification (translated / hosted / unsupported) with TeaVM column and browser alternatives, rendered live in the inspector and docs.",
      "Package analysis depth: manifest table + download, Maven/Gradle coordinates and scopes, project-layout detection, nested JAR trees with download, resource inventory with inline preview, native-lib and WASM-asset inventories.",
      "Verification center: produced ZIPs re-opened and checked (integrity, report, WASM validity/exports, strategy, size); a failed check fails the conversion.",
      "Workspace: multi-file queue, drag-and-drop anywhere, clipboard paste, per-file re-analysis, custom output names, conversion history, IndexedDB project library, archive compare, migration checklist downloads.",
      "Feature index at /features generated from lib/features.ts — 'planned' items (threads, reflection, javac-in-tab…) listed explicitly as not shipped.",
    ],
    limits: [
      "TeaVM and JVM-in-WASM are assessed but honestly unavailable in-browser (both need a JVM); source compilation and dependency resolution remain planned.",
    ],
    tags: ["overhaul", "inspector", "backends", "verification", "history"],
  },
  {
    id: "v1-0-1-classlib-exceptions",
    version: "1.0.1",
    date: "2026-12-20",
    title: "TeaVM-level classlib + exception model",
    codename: "Bundled JDK, translated with your classes",
    kind: "minor",
    summary:
      "The translator grew a real classlib and real exceptions: bundled JDK reimplementations (collections, Random with exact seeded sequences, BigInteger, in-memory IO…) translated alongside user classes, plus try/catch/athrow over the exception-table subset — verified verbatim against a JVM oracle.",
    highlights: [
      "Exception model: try/catch and athrow over the exception-table subset, ~30 exception classes in the host/runtime class tables, catchable host-raised exceptions with JDK messages.",
      "Collections oracle run: 99 lines of output byte-identical to a real JVM in both hosts (including Random(42).nextInt() = -1170105035); HashMap/HashSet/LinkedHashMap, views, iterators, Arrays/Collections/Objects helpers.",
      "TeaVM-inspired surface: Math, radix parse/format, bit utilities, Character casing/classification, Throwable messages, StringTokenizer, Optional.",
      "Archive entry-count limit removed (size/ratio policy remains the guard); host/runtime parity test added so lib/host.ts and the generated runtime cannot drift.",
      "Monitor no-ops, PrintWriter lazy side-record fix, and a fistful of emitter/translator bug fixes found by oracle diffing.",
    ],
    fixes: [
      "aload shortcut opcode mapping (0x25 → 0x19), operand-slot/local overwrites, trap-condition inversions, dead goto after athrow, frame-at-address-0 handling — each pinned by a regression test.",
    ],
    limits: [
      "finally only via javac's duplicated-handler patterns; no stack-trace frames; HashMap iteration is insertion-ordered, not JDK bucket order.",
    ],
    tags: ["classlib", "exceptions", "collections", "oracle-verified"],
  },
  {
    id: "v1-0-0-initial",
    version: "1.0.0",
    date: "2026-12-20",
    title: "Jar2Wasm is born",
    codename: "First light",
    kind: "initial",
    summary:
      "The original end-to-end converter: browser-only JAR/ZIP analysis, a real bytecode→WASM translator with a host runtime, existing-WASM packaging, honest migration reports, deterministic ZIP output, and a JVM-oracle-verified sample suite — no server, no uploads, no installs.",
    highlights: [
      "Complete engine: ZIP central-directory parser with security policy (ZIP-Slip, duplicates, symlinks, encryption, size/ratio bomb guards), JVM class-file parser, descriptor parser, package analyzer (manifest, entry points, versions, deps, resources, native libs, WASM assets).",
      "Strategy B translator: pc-dispatch WASM emission with uniform 8-byte slots, function-table virtual dispatch, ~190 host imports for the whitelisted JDK surface (System.out of all types, String/StringBuilder, boxing, arrays, inheritance, switches, invokedynamic string concat).",
      "Strategy C packager (validate + repackage existing .wasm verbatim) and strategy D (compatibility report + MIGRATION_PLAN.md, no fake executable); strategy A (JVM-in-WASM) identified and routed honestly, never silently selected.",
      "12-stage pipeline with real progress/logs and cooperative cancellation; deterministic packaging (fixed 1980 timestamps, sorted paths — same input, same bytes).",
      "Worker-isolated preview with streamed console, stop/restart, fullscreen; sandboxed iframe preview for HTML apps.",
      "Hand-assembled sample fixtures (hello, loops, inheritance, concat, resources, native rejection, corrupt archive, source projects) cross-checked against a real JVM during development.",
    ],
    limits: [
      "Console-style apps over a whitelisted surface only; threads, reflection, GUI, JNI, jsr/ret and multianewarray are coverage blockers from day one — reported, never faked.",
    ],
    tags: ["initial-release", "translator", "pipeline", "security"],
  },
];

export interface UpdateCounts {
  releases: number;
  highlights: number;
  fixes: number;
  firstDate: string;
  lastDate: string;
}

export function updateCounts(): UpdateCounts {
  return {
    releases: UPDATES.length,
    highlights: UPDATES.reduce((n, u) => n + u.highlights.length, 0),
    fixes: UPDATES.reduce((n, u) => n + (u.fixes?.length ?? 0), 0),
    firstDate: UPDATES[UPDATES.length - 1].date,
    lastDate: UPDATES[0].date,
  };
}

/** The newest entry — must match JAR2WASM_VERSION (test-enforced). */
export function latestUpdate(): UpdateEntry {
  return UPDATES[0];
}
