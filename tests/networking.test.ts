import { describe, it, expect, afterEach } from "vitest";
import vm from "node:vm";
import net from "node:net";
import http from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { analyzePackage } from "../lib/analyze";
import {
  buildContext, assessTranslation, translateToWasm,
  type CoverageResult, type TranslateResult,
} from "../lib/translator";
import { createHost } from "../lib/host";
import { RUNTIME_JS_SOURCE } from "../lib/runtimeTemplate";
import { sampleBytes } from "./helpers";
import { runConversion } from "../lib/pipeline";
import { classifyApi } from "../lib/apidb";
import { normalizeConfig } from "../lib/config";

// ---------------------------------------------------------------------------
// Networking bridge + best-effort conversion.
//
// Browsers have no blocking TCP and no synchronous fetch, so:
//  - HTTP (URL.openStream / URLConnection) runs over synchronous XHR;
//  - raw java.net.Socket runs over a long-poll HTTP gateway
//    (gateway/socket-gateway.mjs), because async WebSocket callbacks can
//    never fire while the single-threaded WASM run() blocks the event loop.
//
// The tests drive both hosts (lib/host.ts and the generated runtime) with a
// fake XMLHttpRequest (canned HTTP responses / an emulated gateway), plus a
// real end-to-end protocol test against the shipped gateway server.

const enc = new TextEncoder();
const dec = new TextDecoder();

interface FakeResponse { status: number; statusText: string; headersText: string; body: Uint8Array }
type FakeHandler = (req: { method: string; url: string; headers: Array<[string, string]>; body: Uint8Array | null }) => FakeResponse;

class FakeXHR {
  static handler: FakeHandler = () => ({ status: 0, statusText: "", headersText: "", body: new Uint8Array(0) });
  static requests: Array<{ method: string; url: string; headers: Array<[string, string]>; body: Uint8Array | null }> = [];
  method = "";
  url = "";
  headers: Array<[string, string]> = [];
  responseType = "";
  timeout = 0;
  status = 0;
  statusText = "";
  response: ArrayBuffer | null = null;
  private respHeaders = "";
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(k: string, v: string) { this.headers.push([k, v]); }
  send(body: unknown) {
    const bytes = body instanceof Uint8Array ? body : body == null ? null : new Uint8Array(body as ArrayBuffer);
    const req = { method: this.method, url: this.url, headers: [...this.headers], body: bytes };
    FakeXHR.requests.push(req);
    const r = FakeXHR.handler(req);
    this.status = r.status;
    this.statusText = r.statusText;
    this.response = r.body.slice().buffer as ArrayBuffer;
    this.respHeaders = r.headersText;
  }
  getAllResponseHeaders() { return this.respHeaders; }
}

function installFakes(handler: FakeHandler, gatewayUrl?: string) {
  FakeXHR.handler = handler;
  FakeXHR.requests = [];
  (globalThis as any).XMLHttpRequest = FakeXHR;
  if (gatewayUrl !== undefined) (globalThis as any).__JAR2WASM_SOCKET_GATEWAY__ = gatewayUrl;
  else delete (globalThis as any).__JAR2WASM_SOCKET_GATEWAY__;
}

afterEach(() => {
  delete (globalThis as any).XMLHttpRequest;
  delete (globalThis as any).__JAR2WASM_SOCKET_GATEWAY__;
});

async function translateFixture(name: string, bestEffort = false): Promise<{ coverage: CoverageResult; translated: TranslateResult }> {
  const report = await analyzePackage(name, sampleBytes(name));
  const ctx = buildContext(report.classes);
  const entry = report.mainClass!;
  const coverage = assessTranslation(ctx, entry, "main", "([Ljava/lang/String;)V", { bestEffort });
  const translated = translateToWasm(ctx, coverage, entry, "main", "([Ljava/lang/String;)V", { bestEffort });
  return { coverage, translated };
}

async function runWithTsHost(translated: TranslateResult): Promise<string> {
  let out = "";
  const holder: { memory: WebAssembly.Memory | null } = { memory: null };
  const host = createHost(
    () => holder.memory!,
    { write: (t, isErr) => { if (!isErr) out += t; } },
    { classNames: translated.classNames, serialMeta: translated.serialMeta }
  );
  const { instance } = await WebAssembly.instantiate(translated.wasm as BufferSource, { env: host });
  holder.memory = instance.exports.memory as WebAssembly.Memory;
  (instance.exports.run as () => void)();
  return out;
}

async function runWithGeneratedRuntime(translated: TranslateResult, gatewayUrl?: string): Promise<string> {
  const sandbox: Record<string, unknown> = {
    console, TextEncoder, TextDecoder, BigInt, atob, btoa,
    XMLHttpRequest: FakeXHR,
  };
  if (gatewayUrl !== undefined) sandbox.__JAR2WASM_SOCKET_GATEWAY__ = gatewayUrl;
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(RUNTIME_JS_SOURCE, sandbox);
  const rt = (sandbox as { Jar2WasmRuntime: { createHost: Function } }).Jar2WasmRuntime;
  let out = "";
  const holder: { memory: WebAssembly.Memory | null } = { memory: null };
  const host = rt.createHost(
    () => holder.memory,
    { write: (t: string, isErr: boolean) => { if (!isErr) out += t; } },
    { classNames: translated.classNames, serialMeta: translated.serialMeta }
  );
  const { instance } = await WebAssembly.instantiate(translated.wasm as BufferSource, { env: host });
  holder.memory = instance.exports.memory as WebAssembly.Memory;
  (instance.exports.run as () => void)();
  return out;
}

// --- canned HTTP transport -------------------------------------------------
function httpOkHandler(): FakeHandler {
  return () => ({
    status: 200, statusText: "OK",
    headersText: "Content-Length: 3\r\nX-Reply: ok42\r\nContent-Type: text/plain\r\n",
    body: enc.encode("Hi\n"),
  });
}
function http404Handler(): FakeHandler {
  return () => ({
    status: 404, statusText: "Not Found",
    headersText: "Content-Length: 4\r\n",
    body: enc.encode("nope"),
  });
}

// --- emulated socket gateway (same protocol as gateway/socket-gateway.mjs) --
function fakeGatewayHandler() {
  const state = { queue: [] as Uint8Array[], sawConnect: null as null | { host: string; port: number }, sawSend: null as null | Uint8Array, reqHeaders: [] as Array<Array<[string, string]>> };
  const handler: FakeHandler = (req) => {
    state.reqHeaders.push(req.headers);
    const url = new URL(req.url);
    const json = (obj: unknown): FakeResponse => ({ status: 200, statusText: "OK", headersText: "", body: enc.encode(JSON.stringify(obj)) });
    if (req.method === "POST" && url.pathname === "/connect") {
      state.sawConnect = JSON.parse(dec.decode(req.body!));
      return json({ session: "s1" });
    }
    if (req.method === "POST" && url.pathname === "/send") {
      const data = JSON.parse(dec.decode(req.body!)) as { session: string; data: string };
      const bytes = Uint8Array.from(atob(data.data), (c) => c.charCodeAt(0));
      state.sawSend = bytes;
      if (bytes.includes(33)) state.queue.push(enc.encode("pong"));
      return json({ ok: true });
    }
    if (req.method === "GET" && url.pathname === "/recv") {
      const chunk = state.queue.shift();
      return json({ data: chunk ? btoa(String.fromCharCode(...chunk)) : "", closed: false });
    }
    if (req.method === "POST" && url.pathname === "/close") return json({ ok: true });
    return { status: 404, statusText: "Not Found", headersText: "", body: new Uint8Array(0) };
  };
  return { handler, state };
}


function fileText(files: Map<string, string | Uint8Array>, name: string): string {
  const v = files.get(name);
  if (v === undefined) throw new Error(`missing output file ${name}`);
  return typeof v === "string" ? v : dec.decode(v);
}

const NETDEMO_EXPECTED = [
  "https", "example.com", "8443", "/a/b", "x=1", "frag",
  "localhost", "127.0.0.1", "localhost/127.0.0.1",
  "93.184.216.34", "93.184.216.34", "93.184.216.34",
  "example.com", "8080", "example.com:8080",
  "GET", "false", "true", "http", "true", "200", "done",
].join("\n") + "\n";

describe("netdemo.jar (networking values, no I/O)", () => {
  it("is fully translatable in strict mode", async () => {
    const { coverage } = await translateFixture("netdemo.jar");
    expect(coverage.ok).toBe(true);
  });

  it("produces the documented values under the TS host", async () => {
    const { translated } = await translateFixture("netdemo.jar");
    expect(await runWithTsHost(translated)).toBe(NETDEMO_EXPECTED);
  });

  it("produces the documented values under the generated runtime", async () => {
    const { translated } = await translateFixture("netdemo.jar");
    expect(await runWithGeneratedRuntime(translated)).toBe(NETDEMO_EXPECTED);
  });
});

describe("httpdemo.jar (HTTP over synchronous XHR)", () => {
  it("reads body, headers and content-length under the TS host", async () => {
    installFakes(httpOkHandler());
    const { translated } = await translateFixture("httpdemo.jar");
    const out = await runWithTsHost(translated);
    expect(out).toBe("72\n105\n10\nok42\n3\ndone\n");
    // setRequestProperty reached the wire
    const req = FakeXHR.requests[0];
    expect(req.method).toBe("GET");
    expect(req.url).toBe("http://127.0.0.1:8123/greet");
    expect(req.headers).toContainEqual(["X-Test", "yes"]);
  });

  it("reads body, headers and content-length under the generated runtime", async () => {
    installFakes(httpOkHandler());
    const { translated } = await translateFixture("httpdemo.jar");
    const out = await runWithGeneratedRuntime(translated);
    expect(out).toBe("72\n105\n10\nok42\n3\ndone\n");
  });

  it("surfaces HTTP >= 400 as a catchable FileNotFoundException", async () => {
    installFakes(http404Handler());
    const { translated } = await translateFixture("httpdemo.jar");
    const out = await runWithTsHost(translated);
    expect(out).toBe("ERR\nhttp://127.0.0.1:8123/greet -> HTTP 404\ndone\n");
  });
});

describe("sockdemo.jar (raw TCP through the gateway bridge)", () => {
  it("round-trips through the emulated gateway (TS host)", async () => {
    const gw = fakeGatewayHandler();
    installFakes(gw.handler, "http://gateway.test");
    const { translated } = await translateFixture("sockdemo.jar");
    const out = await runWithTsHost(translated);
    expect(out).toBe("112\n111\n9123\nfalse\ntrue\ndone\n");
    expect(gw.state.sawConnect).toEqual({ host: "127.0.0.1", port: 9123 });
    expect(gw.state.sawSend).toEqual(new Uint8Array([33]));
  });

  it("round-trips through the emulated gateway (generated runtime)", async () => {
    const gw = fakeGatewayHandler();
    installFakes(gw.handler, "http://gateway.test");
    const { translated } = await translateFixture("sockdemo.jar");
    const out = await runWithGeneratedRuntime(translated, "http://gateway.test");
    expect(out).toBe("112\n111\n9123\nfalse\ntrue\ndone\n");
  });

  it("fails loudly (catchable SocketException) when no gateway is configured", async () => {
    installFakes(fakeGatewayHandler().handler); // no gateway URL global
    const { translated } = await translateFixture("sockdemo.jar");
    const out = await runWithTsHost(translated);
    expect(out).toContain("no socket gateway configured");
    expect(out.endsWith("done\n")).toBe(true);
  });
});

describe("shipped gateway server (real TCP, real HTTP)", () => {
  it("bridges connect/send/recv/close over a real socket", async () => {
    const gwModulePath = "../gateway/socket-gateway.mjs";
    const gw: any = await import(gwModulePath as string);

    // TCP echo peer standing in for the Java server the JAR would talk to.
    const echo = net.createServer((sock) => { sock.on("data", (d) => sock.write(d)); });
    await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
    const echoPort = (echo.address() as net.AddressInfo).port;

    const server = gw.createGatewayServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const gwPort = (server.address() as net.AddressInfo).port;
    const base = `http://127.0.0.1:${gwPort}`;
    try {
      const health = await (await fetch(base + "/health")).json();
      expect(health.ok).toBe(true);

      const conn = await (await fetch(base + "/connect", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: "127.0.0.1", port: echoPort }),
      })).json();
      expect(typeof conn.session).toBe("string");

      const sent = await (await fetch(base + "/send", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session: conn.session, data: Buffer.from("ping!").toString("base64") }),
      })).json();
      expect(sent.ok).toBe(true);

      const recv = await (await fetch(`${base}/recv?session=${conn.session}&timeout=5000`)).json();
      expect(Buffer.from(recv.data, "base64").toString()).toBe("ping!");
      expect(recv.closed).toBe(false);

      const closed = await (await fetch(base + "/close", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session: conn.session }),
      })).json();
      expect(closed.ok).toBe(true);

      // Refused upstream -> honest 502, not a hang.
      const refused = await fetch(base + "/connect", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: "127.0.0.1", port: 1 }),
      });
      expect(refused.status).toBe(502);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await new Promise<void>((r) => echo.close(() => r()));
    }
  });

  it("output.ts ships the identical gateway source", async () => {
    const onDisk = readFileSync(path.join(process.cwd(), "gateway/socket-gateway.mjs"), "utf8").trim();
    const out: any = await import("../lib/output");
    expect(out.SOCKET_GATEWAY_SOURCE.trim()).toBe(onDisk);
  });
});

describe("besteffort.jar (best-effort conversion with labeled stubs)", () => {
  it("is refused by strict coverage", async () => {
    const report = await analyzePackage("besteffort.jar", sampleBytes("besteffort.jar"));
    const ctx = buildContext(report.classes);
    const coverage = assessTranslation(ctx, report.mainClass!);
    expect(coverage.ok).toBe(false);
    const text = coverage.reasons.map((r) => r.where + r.reason).join(" ");
    expect(text).toContain("Frame");
  });

  it("converts in best-effort mode and records the stubs", async () => {
    const report = await analyzePackage("besteffort.jar", sampleBytes("besteffort.jar"));
    const ctx = buildContext(report.classes);
    const coverage = assessTranslation(ctx, report.mainClass!, "main", "([Ljava/lang/String;)V", { bestEffort: true });
    expect(coverage.ok).toBe(true);
    expect(coverage.stubs.length).toBeGreaterThanOrEqual(2);
    expect(coverage.stubs.some((s) => s.includes("Frame"))).toBe(true);
    expect(coverage.stubs.some((s) => s.includes("readAllBytes"))).toBe(true);
  });

  it("runs: unsupported calls throw catchable labeled UnsupportedOperationExceptions (TS host)", async () => {
    const { translated } = await translateFixture("besteffort.jar", true);
    const out = await runWithTsHost(translated);
    const lines = out.split("\n");
    expect(lines[0]).toBe("caught-stub");
    expect(lines[1]).toContain("best-effort conversion stub");
    expect(lines[2]).toBe("caught-stub-2");
    expect(lines[3]).toContain("best-effort conversion stub");
    expect(lines[4]).toBe("after-stub");
    expect(lines[5]).toBe("done");
  });

  it("runs under the generated runtime too", async () => {
    const { translated } = await translateFixture("besteffort.jar", true);
    const out = await runWithGeneratedRuntime(translated);
    expect(out).toContain("caught-stub\n");
    expect(out).toContain("caught-stub-2\n");
    expect(out.endsWith("after-stub\ndone\n")).toBe(true);
  });

  it("pipeline: strict strategy B is refused; best-effort converts and records settings", async () => {
    const bytes = sampleBytes("besteffort.jar");
    await expect(runConversion({
      fileName: "besteffort.jar", bytes, strategy: "B",
      onEvent: () => undefined,
    })).rejects.toThrow(/best-effort/i);

    const result = await runConversion({
      fileName: "besteffort.jar", bytes, strategy: "B",
      config: normalizeConfig({ bestEffort: true, socketGateway: "http://127.0.0.1:8787/" }).config,
      onEvent: () => undefined,
    });
    expect(result.project.files.has("wasm/application.wasm")).toBe(true);
    const runtimeJson = JSON.parse(fileText(result.project.files, "config/runtime.json"));
    expect(runtimeJson.bestEffort).toBe(true);
    expect(runtimeJson.socketGateway).toBe("http://127.0.0.1:8787");
    expect(result.project.files.has("gateway/socket-gateway.mjs")).toBe(true);
    const reportJson = JSON.parse(fileText(result.project.files, "diagnostics/compatibility-report.json"));
    expect(reportJson.coverage.stubs.length).toBeGreaterThanOrEqual(2);
    expect(reportJson.coverage.stubs.some((x: string) => x.includes("Frame"))).toBe(true);
  });
});

describe("gateway token (free hosted gateway auth)", () => {
  it("config normalization trims and validates the token", () => {
    const ok = normalizeConfig({ socketGateway: "https://gw.example.com/api/gw/", socketGatewayToken: "  s3cret  " });
    expect(ok.config.socketGateway).toBe("https://gw.example.com/api/gw");
    expect(ok.config.socketGatewayToken).toBe("s3cret");
    const bad = normalizeConfig({ socketGatewayToken: "has space" });
    // Invalid supplied token: reported and left unset (never silently
    // swapped for another). With no gateway supplied the hosted default
    // URL applies (1.1.0), but the invalid token is NOT replaced by the
    // hosted token — the user must fix their config.
    expect(bad.config.socketGatewayToken).toBeUndefined();
    expect(bad.errors.some((e) => e.includes("socketGatewayToken"))).toBe(true);
  });

  it("runtime sends the token header to the gateway only when configured", async () => {
    const gw = fakeGatewayHandler();
    installFakes(gw.handler, "http://gateway.test");
    (globalThis as any).__JAR2WASM_SOCKET_GATEWAY_TOKEN__ = "tok-123";
    try {
      const { translated } = await translateFixture("sockdemo.jar");
      const out = await runWithTsHost(translated);
      expect(out).toContain("112");
      const connectReq = FakeXHR.requests.find((r) => r.url.includes("/connect"));
      expect(connectReq?.headers).toContainEqual(["X-Jar2Wasm-Gateway-Token", "tok-123"]);
    } finally {
      delete (globalThis as any).__JAR2WASM_SOCKET_GATEWAY_TOKEN__;
    }
  });
});

describe("vercel serverless gateway (gateway/vercel/api/gateway.mjs)", () => {
  async function startVercelGateway() {
    const gw: any = await import("../gateway/vercel/api/gateway.mjs" as string);
    const server = http.createServer((req, res) => { void gw.default(req, res); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as net.AddressInfo).port;
    return { server, base: `http://127.0.0.1:${port}` };
  }

  it("speaks the same connect/send/recv/close protocol over a real socket", async () => {
    const echoSockets = new Set<net.Socket>();
    const echo = net.createServer((sock) => { echoSockets.add(sock); sock.on("close", () => echoSockets.delete(sock)); sock.on("data", (d) => sock.write(d)); });
    await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
    const echoPort = (echo.address() as net.AddressInfo).port;
    const { server, base } = await startVercelGateway();
    try {
      const health = await (await fetch(base + "/health")).json();
      expect(health.ok).toBe(true);
      const root = await (await fetch(base + "/")).json();
      expect(root.service).toContain("jar2wasm-socket-gateway");

      const conn = await (await fetch(base + "/connect", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: "127.0.0.1", port: echoPort }),
      })).json();
      expect(typeof conn.session).toBe("string");

      const sentResp = await fetch(base + "/send", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session: conn.session, data: Buffer.from("ping!").toString("base64") }),
      });
      await sentResp.text();
      const recv = await (await fetch(`${base}/recv?session=${conn.session}&timeout=5000`)).json();
      expect(Buffer.from(recv.data, "base64").toString()).toBe("ping!");

      const closedResp = await fetch(base + "/close", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session: conn.session }),
      });
      expect(((await closedResp.json()) as { ok: boolean }).ok).toBe(true);
      const gone = await fetch(base + "/recv?session=nope&timeout=0");
      expect(gone.status).toBe(404);
      await gone.text();
    } finally {
      for (const s of echoSockets) s.destroy();
      server.closeIdleConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
      await new Promise<void>((r) => echo.close(() => r()));
    }
  }, 15000);

  it("enforces JAR2WASM_GATEWAY_TOKEN when set (401 without, 200 with)", async () => {
    const echoSockets = new Set<net.Socket>();
    const echo = net.createServer((sock) => { echoSockets.add(sock); sock.on("close", () => echoSockets.delete(sock)); sock.on("data", (d) => sock.write(d)); });
    await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
    const echoPort = (echo.address() as net.AddressInfo).port;
    const { server, base } = await startVercelGateway();
    process.env.JAR2WASM_GATEWAY_TOKEN = "test-token-xyz";
    try {
      const denied = await fetch(base + "/connect", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: "127.0.0.1", port: echoPort }),
      });
      expect(denied.status).toBe(401);
      await denied.text();

      const allowed = await fetch(base + "/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Jar2Wasm-Gateway-Token": "test-token-xyz" },
        body: JSON.stringify({ host: "127.0.0.1", port: echoPort }),
      });
      expect(allowed.status).toBe(200);
      const conn = await allowed.json();
      expect(typeof conn.session).toBe("string");
      const closeResp = await fetch(base + "/close", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Jar2Wasm-Gateway-Token": "test-token-xyz" },
        body: JSON.stringify({ session: conn.session }),
      });
      await closeResp.text();
    } finally {
      delete process.env.JAR2WASM_GATEWAY_TOKEN;
      for (const s of echoSockets) s.destroy();
      server.closeIdleConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
      await new Promise<void>((r) => echo.close(() => r()));
    }
  }, 15000);
});

describe("analysis reporting (apidb + findings reflect the bridge)", () => {
  it("classifyApi marks java.net networking as hosted, not unsupported", () => {
    expect(classifyApi("java/net/Socket")?.native).toBe("hosted");
    expect(classifyApi("java/net/HttpURLConnection")?.native).toBe("hosted");
    expect(classifyApi("java/net/URL")?.native).toBe("hosted");
  });

  it("httpdemo/sockdemo findings carry bridge warnings, never networking blockers", async () => {
    const http = await analyzePackage("httpdemo.jar", sampleBytes("httpdemo.jar"));
    const httpNet = http.apiFindings.filter((f) => f.category.startsWith("Networking"));
    expect(httpNet.some((f) => f.severity === "blocker")).toBe(false);
    expect(httpNet.some((f) => f.recommendation.includes("synchronous XHR"))).toBe(true);

    const sock = await analyzePackage("sockdemo.jar", sampleBytes("sockdemo.jar"));
    const sockNet = sock.apiFindings.filter((f) => f.category.startsWith("Networking"));
    expect(sockNet.some((f) => f.severity === "blocker")).toBe(false);
    expect(sockNet.some((f) => f.recommendation.includes("socket gateway"))).toBe(true);
  });

  it("detects a non-public static main as entry point (fallback)", async () => {
    const r = await analyzePackage("entryfallback.jar", sampleBytes("entryfallback.jar"));
    expect(r.mainClass).toBe("EntryAlpha");
    expect(r.mainClassSource).toBe("bytecode");
    expect(r.summary.some((l) => l.includes("No entry point detected"))).toBe(false);
  });
});
