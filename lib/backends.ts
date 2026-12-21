// Compilation backend architecture.
//
// A "backend" is a way of turning an uploaded package into a runnable web
// application. Backends are registered here so new engines can be added
// without touching the pipeline or the UI: the pipeline maps a selected
// backend to a strategy, and the UI renders backend cards from this list.
//
//   native       — the built-in Jar2Wasm bytecode translator (strategy B).
//                  Available; runs entirely in the browser tab.
//   teavm        — TeaVM (upstream, https://teavm.org). TeaVM compiles Java
//                  bytecode with a JVM-based toolchain: it CANNOT run inside
//                  this browser tab, and no JVM build is bundled here, so
//                  this backend is honestly reported as unavailable in this
//                  build. `assessTeaVm` still evaluates whether an app would
//                  be a suitable TeaVM candidate if compiled locally; the
//                  resulting .wasm can then be repackaged via "wasm-package".
//   wasm-package — validate + repackage an existing .wasm (strategy C).
//   jvm-wasm     — a full JVM compiled to WebAssembly. Not bundled (multi-MB
//                  runtime with its own licensing/footprint); apps that need
//                  it are routed to the report backend with an explanation.
//   report       — compatibility report + migration plan (strategy D).

import type { PackageReport } from "./analyze";
import type { Strategy } from "./output";
import type { Recommendation } from "./pipeline";

export const JAR2WASM_VERSION = "1.1.0";
export const TRANSLATOR_VERSION = "bundled-translator (strategy B)";
export const TEAVM_UPSTREAM = "TeaVM (upstream; not bundled)";

export type BackendId = "native" | "teavm" | "wasm-package" | "jvm-wasm" | "report";

export interface BackendInfo {
  id: BackendId;
  name: string;
  /** Strategy this backend executes, or null when unavailable here. */
  strategy: Strategy | null;
  available: boolean;
  unavailableReason?: string;
  blurb: string;
  /** What the backend does well (honest capability notes). */
  strengths: string[];
  /** Known limits. */
  limits: string[];
}

export const BACKENDS: BackendInfo[] = [
  {
    id: "native",
    name: "Native bytecode translator",
    strategy: "B",
    available: true,
    blurb: "Real JVM-to-WebAssembly translation in this tab: .class files are emitted as a WASM module with a Jar2Wasm host runtime (bundled collections/IO/Random/BigInteger classlib included).",
    strengths: [
      "Runs 100% locally; nothing is uploaded",
      "Refuses unsupported bytecode with precise coverage reasons — no partial fakes",
      "try/catch + athrow over the exception-table subset",
    ],
    limits: [
      "Single-threaded; no monitors, reflection, JNI or invokedynamic beyond string concat",
      "HashMap/HashSet iterate in insertion order, not JDK bucket order",
    ],
  },
  {
    id: "teavm",
    name: "TeaVM",
    strategy: null,
    available: false,
    unavailableReason:
      "TeaVM is a JVM-based compiler: it needs a JDK to run, so it cannot execute inside this browser tab, and no JVM build is bundled with Jar2Wasm. Claiming otherwise would be fake. Run TeaVM's CLI locally (it emits .wasm + JS), then drop the resulting package back into Jar2Wasm to validate and repackage it with the wasm-package backend.",
    blurb: "Upstream TeaVM compiles Java bytecode to WebAssembly with a broad classlib emulation (parts of java.time, regex via JS RegExp, minimal AWT-on-canvas). Not executable in this browser build.",
    strengths: [
      "Broader JDK emulation than the native translator (java.time, regex, some NIO buffers)",
      "Mature optimizing compiler with JS interop (TeaVM JS / WebAssembly backends)",
    ],
    limits: [
      "Requires a local JDK; cannot run in-browser",
      "Still no raw sockets, threads-as-resources, or reflective member synthesis",
    ],
  },
  {
    id: "wasm-package",
    name: "Existing-WASM packaging",
    strategy: "C",
    available: true,
    blurb: "For packages that already ship a .wasm module (e.g. produced by TeaVM, a Rust/C++ WASI build, or this tool's translator): validate imports/exports and repackage verbatim with the HTML/JS entry point.",
    strengths: ["No recompilation; the original module is preserved byte-for-byte"],
    limits: ["Requires at least one valid .wasm module in the package"],
  },
  {
    id: "jvm-wasm",
    name: "JVM in WebAssembly",
    strategy: null,
    available: false,
    unavailableReason:
      "A full JVM build (tens of MB plus its class libraries) is not bundled with this tool. Apps that need native libraries or the complete JDK surface are routed to the compatibility report instead of being silently mis-converted.",
    blurb: "Run the app's own JVM compiled to WebAssembly, unmodified. Not bundled here.",
    strengths: ["Would run unmodified JVM bytecode including most JDK APIs"],
    limits: ["Large runtime; native (JNI) libraries still need WASM builds of their own"],
  },
  {
    id: "report",
    name: "Compatibility report + migration plan",
    strategy: "D",
    available: true,
    blurb: "When no backend can honestly execute the app: a full incompatibility report plus a structured migration plan (blockers, replacements, step-by-step porting). Produces no executable — deliberately.",
    strengths: ["Precise, actionable findings instead of a broken half-port"],
    limits: ["Not runnable; it is a plan, not an application"],
  },
];

export function backendById(id: BackendId): BackendInfo {
  const b = BACKENDS.find((x) => x.id === id);
  if (!b) throw new Error(`Unknown backend ${id}`);
  return b;
}

export function backendForStrategy(strategy: Strategy): BackendInfo {
  const b = BACKENDS.find((x) => x.strategy === strategy);
  if (!b) throw new Error(`No backend for strategy ${strategy}`);
  return b;
}

export interface BackendAssessment {
  backend: BackendInfo;
  /** Why this backend was/wasn't picked for this package. */
  reasons: string[];
  eligible: boolean;
}

export interface BackendSelection {
  primary: BackendAssessment;
  /** All backends with per-app assessments (the UI renders these as cards). */
  assessments: BackendAssessment[];
}

/**
 * Automatic backend selection. The primary backend follows the pipeline's
 * strategy recommendation (a pure function of the analysis); TeaVM and
 * JVM-in-WASM are assessed for eligibility but reported unavailable in this
 * browser build, with the reason surfaced rather than hidden.
 */
export function selectBackend(report: PackageReport, recommendation: Recommendation): BackendSelection {
  const primaryInfo = backendForStrategy(recommendation.strategy);
  const tea = assessTeaVm(report);
  const needsJvm = recommendation.jvmInWasmRequired;

  const assessments: BackendAssessment[] = BACKENDS.map((b) => {
    switch (b.id) {
      case "native":
        return {
          backend: b,
          eligible: recommendation.strategy === "B",
          reasons: recommendation.strategy === "B"
            ? recommendation.reasons
            : ["Coverage assessment did not pass for this package (see strategy reasons); the native translator refuses rather than faking output."],
        };
      case "teavm":
        return {
          backend: b,
          eligible: tea.eligible,
          reasons: [
            "Not available in this browser build (TeaVM needs a JVM).",
            ...tea.reasons.map((r) => `Local TeaVM eligibility: ${r}`),
          ],
        };
      case "wasm-package":
        return {
          backend: b,
          eligible: recommendation.strategy === "C",
          reasons: recommendation.strategy === "C"
            ? recommendation.reasons
            : [report.wasmAssets.length > 0
              ? `Package contains ${report.wasmAssets.length} WASM asset(s), but Java content takes precedence in the recommendation.`
              : "No WebAssembly module found in the package to repackage."],
        };
      case "jvm-wasm":
        return {
          backend: b,
          eligible: needsJvm,
          reasons: needsJvm
            ? ["This app needs native code or the full JDK surface; only a JVM-in-WASM could run it unmodified, and none is bundled.", "The report backend documents the blockers and migration path instead."]
            : ["Not required: less drastic backends apply."],
        };
      case "report":
        return {
          backend: b,
          eligible: recommendation.strategy === "D",
          reasons: recommendation.strategy === "D"
            ? ["No backend can honestly execute this package as-is; the report + plan is the deliverable."]
            : ["Available as an explicit user override when a report is preferred over execution."],
        };
    }
  });

  const primary = assessments.find((a) => a.backend.id === primaryInfo.id) ?? assessments[0];
  return { primary, assessments };
}

export interface TeaVmAssessment {
  /** Would this app be a plausible TeaVM candidate (compiled locally)? */
  eligible: boolean;
  reasons: string[];
}

/**
 * Conservative TeaVM-candidacy check for apps compiled with TeaVM's CLI
 * outside the browser. This does NOT claim TeaVM support is available here;
 * it only explains candidacy honestly.
 */
export function assessTeaVm(report: PackageReport): TeaVmAssessment {
  const reasons: string[] = [];
  if (report.classCount === 0) {
    reasons.push("no compiled .class files to feed TeaVM (compile sources first)");
    return { eligible: false, reasons };
  }
  let eligible = true;
  if (report.nativeLibraries.length > 0) {
    eligible = false;
    reasons.push(`native libraries present (${report.nativeLibraries.slice(0, 3).join(", ")}) — TeaVM cannot link JNI libraries either`);
  }
  let nativeMethodCount = 0;
  for (const cf of report.classes.values()) {
    for (const m of cf.methods) if ((m.access & 0x0100) !== 0) nativeMethodCount++;
  }
  if (nativeMethodCount > 0) {
    eligible = false;
    reasons.push(`${nativeMethodCount} native method(s) declared — TeaVM would need JS/WASM implementations for each`);
  }
  const gui = report.apiFindings.filter((f) => /GUI|Swing|AWT|JavaFX/i.test(f.category));
  if (gui.length > 0) {
    reasons.push("GUI usage detected: only TeaVM's limited AWT-on-canvas subset applies; Swing/JavaFX would need a rewrite");
  }
  const reflective = report.apiFindings.some((f) => /reflect/i.test(f.category + f.api));
  if (reflective) {
    reasons.push("reflection usage detected: TeaVM reflection support is opt-in and limited; expect manual interop work");
  }
  if (eligible) reasons.push("compiled bytecode with no native/JNI involvement — a plausible TeaVM CLI candidate");
  return { eligible, reasons };
}

/** Version/build record attached to conversions for reproducibility. */
export function buildInfo(): { jar2wasm: string; translator: string; teavm: string } {
  return { jar2wasm: JAR2WASM_VERSION, translator: TRANSLATOR_VERSION, teavm: TEAVM_UPSTREAM };
}
