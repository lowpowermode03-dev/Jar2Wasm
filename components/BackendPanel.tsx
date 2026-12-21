"use client";

import type { BackendId, BackendSelection } from "@/lib/backends";

interface Props {
  selection: BackendSelection;
  value: BackendId;
  onChange: (id: BackendId) => void;
  disabled?: boolean;
}

/** Per-package backend assessments. Available backends are selectable;
 *  unavailable ones (TeaVM, JVM-in-WASM in this browser build) are shown
 *  disabled with the honest reason — never faked into looking usable. */
export function BackendPanel({ selection, value, onChange, disabled }: Props) {
  return (
    <div style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>Conversion backend</h3>
      <p className="small muted" style={{ marginTop: 0 }}>
        Auto-selected backend: <strong>{selection.primary.backend.name}</strong>. TeaVM and JVM-in-WebAssembly are
        assessed for every package but cannot run inside this browser tab (both need a JVM); they are listed so their
        status is explicit, not hidden.
      </p>
      <div className="radio-grid">
        {selection.assessments.map((a) => {
          const b = a.backend;
          const isSel = value === b.id;
          const selectable = b.available && !disabled;
          return (
            <button
              key={b.id}
              type="button"
              className={`radio-card${isSel ? " sel" : ""}${!b.available ? " disabled" : ""}`}
              disabled={!selectable}
              aria-pressed={isSel}
              title={b.unavailableReason ?? b.blurb}
              onClick={() => selectable && onChange(b.id)}
            >
              <span className="rt">
                {b.name}
                {selection.primary.backend.id === b.id && <span className="badge badge-ok">auto-selected</span>}
                {!b.available && <span className="badge badge-warn">not in browser build</span>}
                {b.strategy && <span className="badge badge-strat">strategy {b.strategy}</span>}
              </span>
              <span className="rd" style={{ display: "block" }}>{b.unavailableReason ?? b.blurb}</span>
              {a.reasons.length > 0 && (
                <span className="rd" style={{ display: "block", marginTop: 6 }}>
                  For this package: {a.reasons.join(" ")}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
