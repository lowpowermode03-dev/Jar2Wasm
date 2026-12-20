import { FEATURES, featureCounts } from "@/lib/features";

export const metadata = { title: "Features — Jar2Wasm" };

export default function FeaturesPage() {
  const counts = featureCounts();
  const areas = counts.areas;
  const shipped = FEATURES.filter((f) => f.status === "shipped");
  const planned = FEATURES.filter((f) => f.status === "planned");

  return (
    <div className="prose">
      <h1>Feature index</h1>
      <p className="lede">
        Every user-facing capability in Jar2Wasm, generated from the shipped registry (<span className="mono">lib/features.ts</span>).
        “Shipped” means implemented and reachable in the UI right now. “Planned” items are listed explicitly so the roadmap is
        honest instead of implied — they are <strong>not</strong> claimed as working.
      </p>

      <div className="stat-grid" style={{ marginBottom: 8, maxWidth: 840 }}>
        <div className="stat"><span className="stat-v">{counts.shipped}</span><span className="stat-l">shipped features</span></div>
        <div className="stat"><span className="stat-v">{counts.planned}</span><span className="stat-l">planned (not shipped)</span></div>
        <div className="stat"><span className="stat-v">{counts.areas.length}</span><span className="stat-l">capability areas</span></div>
        <div className="stat"><span className="stat-v">{shipped.filter((f) => f.where).length}</span><span className="stat-l">with UI locations</span></div>
      </div>

      {areas.map((area) => {
        const items = shipped.filter((f) => f.area === area);
        if (items.length === 0) return null;
        return (
          <div key={area}>
            <h2>{area} ({items.length})</h2>
            <table className="tbl">
              <thead><tr><th>Feature</th><th>What it does</th><th>Where</th></tr></thead>
              <tbody>
                {items.map((f) => (
                  <tr key={f.id}>
                    <td style={{ fontWeight: 600, width: 240 }}>{f.title}</td>
                    <td className="small muted">{f.desc}</td>
                    <td className="small muted" style={{ width: 180 }}>{f.where ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}

      <h2>Planned — explicitly not shipped ({planned.length})</h2>
      <p>
        These are real gaps, recorded so nobody mistakes the roadmap for the product. Several need a JVM or a package
        repository, which a privacy-first browser tab deliberately does not fake.
      </p>
      <table className="tbl">
        <thead><tr><th>Feature</th><th>Why it is not here yet</th></tr></thead>
        <tbody>
          {planned.map((f) => (
            <tr key={f.id}>
              <td style={{ fontWeight: 600, width: 240 }}>{f.title} <span className="badge badge-warn">planned</span></td>
              <td className="small muted">{f.desc} <span className="faint">({f.area})</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
