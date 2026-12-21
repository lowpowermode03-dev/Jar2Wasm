import Link from "next/link";
import { UPDATES, updateCounts, latestUpdate } from "@/lib/updates";
import { featureCounts } from "@/lib/features";
import { HOSTED_SOCKET_GATEWAY_URL } from "@/lib/gateway";

export const metadata = { title: "Update log — Jar2Wasm" };

const KIND_LABEL: Record<string, string> = {
  major: "major",
  minor: "minor",
  patch: "patch",
  initial: "initial release",
};

export default function UpdatesPage() {
  const counts = updateCounts();
  const feats = featureCounts();
  const latest = latestUpdate();

  return (
    <div className="prose">
      <h1>Update log</h1>
      <p className="lede">
        Every shipped release of Jar2Wasm, newest first — what arrived, what was fixed, and the honest limits
        that were true at the time. This page is generated from the <span className="mono">lib/updates.ts</span>{" "}
        registry (mirrored in <span className="mono">CHANGELOG.md</span>), so it cannot drift from the code:
        a test checks that the newest entry matches the shipped version and that every release appears in both places.
      </p>

      <div className="stat-grid" style={{ marginBottom: 8, maxWidth: 900 }}>
        <div className="stat"><span className="stat-v">{counts.releases}</span><span className="stat-l">releases logged</span></div>
        <div className="stat"><span className="stat-v">{counts.highlights}</span><span className="stat-l">highlights</span></div>
        <div className="stat"><span className="stat-v">{counts.fixes}</span><span className="stat-l">fixes called out</span></div>
        <div className="stat"><span className="stat-v">{feats.shipped}</span><span className="stat-l">shipped features</span></div>
        <div className="stat"><span className="stat-v">{counts.firstDate} → {counts.lastDate}</span><span className="stat-l">coverage span</span></div>
      </div>

      <div className="banner banner-ok">
        <strong>Latest: v{latest.version} — {latest.title}.</strong>{" "}
        The free hosted socket gateway is now on by default for everyone: raw <span className="mono">java.net.Socket</span>{" "}
        connections (the WebSocket-equivalent path) work in the preview and in downloaded projects with zero setup
        via <span className="mono small">{HOSTED_SOCKET_GATEWAY_URL}</span>. Switch to your own/local gateway or turn it
        off any time in <Link href="/">Converter → Conversion settings → Networking</Link>.{" "}
        <a href={`#${latest.id}`}>Read the release notes ↓</a>
      </div>

      <p className="small muted">
        <strong>Jump to:</strong>{" "}
        {UPDATES.map((u, i) => (
          <span key={u.id}>
            <a href={`#${u.id}`}>v{u.version}</a>
            {i < UPDATES.length - 1 ? " · " : ""}
          </span>
        ))}
        {" · "}<a href="/features">Feature index</a> · <a href="/docs">Documentation</a>
      </p>

      <div className="update-timeline">
        {UPDATES.map((u, i) => (
          <article key={u.id} id={u.id} className={`update-card${i === 0 ? " latest" : ""}`}>
            <div className="update-head">
              <span className="update-version">v{u.version}</span>
              <span className={`badge ${u.kind === "initial" ? "badge-strat" : i === 0 ? "badge-ok" : "badge-warn"}`}>{KIND_LABEL[u.kind]}</span>
              {i === 0 && <span className="badge badge-ok">latest</span>}
              <span className="update-date">{u.date}</span>
              <span style={{ flex: 1 }} />
              <a className="update-anchor" href={`#${u.id}`} aria-label={`Link to version ${u.version}`}>#</a>
            </div>
            <h3 className="update-title">
              {u.title}
              {u.codename && <span className="update-codename"> — “{u.codename}”</span>}
            </h3>
            <p>{u.summary}</p>

            <div className="update-sub">Highlights</div>
            <ul>
              {u.highlights.map((h, j) => <li key={j}>{h}</li>)}
            </ul>

            {u.fixes && u.fixes.length > 0 && (
              <>
                <div className="update-sub">Fixes</div>
                <ul>
                  {u.fixes.map((f, j) => <li key={j}>{f}</li>)}
                </ul>
              </>
            )}

            {u.limits && u.limits.length > 0 && (
              <>
                <div className="update-sub">Honest limits at this release</div>
                <ul>
                  {u.limits.map((l, j) => <li key={j}>{l}</li>)}
                </ul>
              </>
            )}

            <div className="update-tags">
              {u.tags.map((t) => <span key={t} className="badge badge-strat">{t}</span>)}
            </div>
          </article>
        ))}
      </div>

      <h2>How to read this log</h2>
      <ul>
        <li><strong>Versions</strong> follow the shipped <span className="mono">JAR2WASM_VERSION</span> stamped in the footer and in every artifact&apos;s diagnostics. Minor bumps add capability; patches fix reporting or behavior without new surface.</li>
        <li><strong>“Honest limits”</strong> are preserved per release on purpose: they describe what was true <em>then</em>, so you can see a limitation arrive, persist, and get retired (networking went from blanket blocker → bridged → hosted-by-default across 1.0.6 → 1.0.8 → 1.1.0).</li>
        <li><strong>Planned work</strong> is not buried here — it lives in the <a href="/features">feature index</a>, explicitly marked not shipped.</li>
      </ul>
    </div>
  );
}
