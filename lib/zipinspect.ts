// ZIP/JAR central-directory inspection and safe extraction.
// We parse the central directory ourselves first so archive metadata
// (sizes, encryption, compression ratios) can be vetted BEFORE any
// decompression happens. Extraction then uses fflate on vetted entries only.

import { unzipSync, strFromU8 } from "fflate";

export interface ZipEntryInfo {
  name: string;
  method: number; // 0 stored, 8 deflate
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  flags: number;
  encrypted: boolean;
  localHeaderOffset: number;
  externalAttributes: number;
  isDirectory: boolean;
}

export interface ZipInfo {
  entries: ZipEntryInfo[];
  totalCompressed: number;
  totalUncompressed: number;
  comment: string;
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;

export function parseCentralDirectory(bytes: Uint8Array): ZipInfo {
  if (bytes.length < 22) throw new Error("File is too small to be a ZIP/JAR archive");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Find End Of Central Directory record by scanning backwards.
  let eocd = -1;
  const scanStart = Math.max(0, bytes.length - 22 - 65536);
  for (let i = bytes.length - 22; i >= scanStart; i--) {
    if (dv.getUint32(i, true) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("End of central directory not found (not a ZIP/JAR?)");
  const diskNo = dv.getUint16(eocd + 4, true);
  const cdDisk = dv.getUint16(eocd + 6, true);
  const entriesOnDisk = dv.getUint16(eocd + 8, true);
  let entriesTotal = dv.getUint16(eocd + 10, true);
  let cdSize = dv.getUint32(eocd + 12, true);
  let cdOffset = dv.getUint32(eocd + 16, true);
  const commentLen = dv.getUint16(eocd + 20, true);
  const comment = strFromU8(bytes.subarray(eocd + 22, eocd + 22 + commentLen));

  if (diskNo !== 0 || cdDisk !== 0 || entriesOnDisk !== entriesTotal) {
    throw new Error("Multi-disk archives are not supported");
  }
  const isZip64 = entriesTotal === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff;
  if (isZip64) {
    // ZIP64 EOCD locator sits 20 bytes before the (fake) EOCD.
    if (eocd < 20 || dv.getUint32(eocd - 20, true) !== 0x07064b50) {
      throw new Error("Malformed ZIP64 archive");
    }
    const z64Offset = Number(dv.getBigUint64(eocd - 20 + 8, true));
    if (dv.getUint32(z64Offset, true) !== 0x06064b50) throw new Error("Malformed ZIP64 EOCD");
    entriesTotal = Number(dv.getBigUint64(z64Offset + 32, true));
    cdSize = Number(dv.getBigUint64(z64Offset + 40, true));
    cdOffset = Number(dv.getBigUint64(z64Offset + 48, true));
  }
  if (cdOffset + cdSize > bytes.length) throw new Error("Central directory extends past end of file");

  const entries: ZipEntryInfo[] = [];
  let p = cdOffset;
  const decoder = new TextDecoder("utf-8");
  for (let i = 0; i < entriesTotal; i++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== CENTRAL_SIG) {
      throw new Error(`Corrupt central directory at entry ${i}`);
    }
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc32 = dv.getUint32(p + 16, true);
    let compressedSize = dv.getUint32(p + 20, true);
    let uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen2 = dv.getUint16(p + 32, true);
    const externalAttributes = dv.getUint32(p + 38, true);
    let localHeaderOffset = dv.getUint32(p + 42, true);
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    const name = decoder.decode(nameBytes);
    // ZIP64 extra field (0x0001) may override sentinel sizes.
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      let ep = p + 46 + nameLen;
      const extraEnd = ep + extraLen;
      while (ep + 4 <= extraEnd) {
        const tag = dv.getUint16(ep, true);
        const size = dv.getUint16(ep + 2, true);
        if (tag === 0x0001) {
          let q = ep + 4;
          if (uncompressedSize === 0xffffffff) { uncompressedSize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (localHeaderOffset === 0xffffffff) { localHeaderOffset = Number(dv.getBigUint64(q, true)); }
          break;
        }
        ep += 4 + size;
      }
    }
    entries.push({
      name, method, compressedSize, uncompressedSize, crc32, flags,
      encrypted: (flags & 0x1) !== 0,
      localHeaderOffset, externalAttributes,
      isDirectory: name.endsWith("/"),
    });
    p += 46 + nameLen + extraLen + commentLen2;
  }
  const totalCompressed = entries.reduce((a, e) => a + e.compressedSize, 0);
  const totalUncompressed = entries.reduce((a, e) => a + e.uncompressedSize, 0);
  return { entries, totalCompressed, totalUncompressed, comment };
}

// ---- Security policy --------------------------------------------------------

export interface SecurityLimits {
  // NOTE: entry count is intentionally unbounded (large legitimate archives
  // may contain very many files). Bomb protection comes from the total-size,
  // per-entry-size and compression-ratio limits below.
  maxTotalUncompressed: number; // bytes
  maxEntryUncompressed: number; // bytes
  maxCompressionRatio: number; // uncompressed/compressed for sizeable entries
  maxArchiveBytes: number;
}

export const DEFAULT_LIMITS: SecurityLimits = {
  maxTotalUncompressed: 256 * 1024 * 1024,
  maxEntryUncompressed: 128 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxArchiveBytes: 128 * 1024 * 1024,
};

export interface SecurityFinding {
  severity: "error" | "warning";
  code: string;
  message: string;
  entry?: string;
}

/** Normalize a zip entry path; returns null if the path is unsafe. */
export function normalizeEntryPath(name: string): string | null {
  if (name.includes("\0")) return null;
  const p = name.replace(/\\/g, "/");
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return null;
  const parts = p.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") return null;
    out.push(part);
  }
  return out.join("/");
}

export function isSymlinkEntry(e: ZipEntryInfo): boolean {
  // Unix file type in high 16 bits of external attributes.
  const mode = e.externalAttributes >>> 16;
  return (mode & 0o170000) === 0o120000;
}

export function checkArchiveSecurity(
  zip: ZipInfo,
  limits: SecurityLimits = DEFAULT_LIMITS
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  if (zip.totalUncompressed > limits.maxTotalUncompressed) {
    findings.push({
      severity: "error", code: "TOTAL_SIZE_LIMIT",
      message: `Uncompressed size ${zip.totalUncompressed} bytes exceeds limit ${limits.maxTotalUncompressed} bytes (possible archive bomb)`,
    });
  }
  const seen = new Map<string, string>();
  for (const e of zip.entries) {
    const normalized = normalizeEntryPath(e.name);
    if (normalized === null) {
      findings.push({
        severity: "error", code: "PATH_TRAVERSAL",
        message: `Unsafe entry path (possible ZIP-Slip): ${e.name}`, entry: e.name,
      });
      continue;
    }
    if (normalized !== e.name && normalized !== e.name.replace(/\\/g, "/")) {
      // entry like ./foo or a//b — harmless but worth noting if it collides
    }
    const key = normalized.toLowerCase();
    const prev = seen.get(key);
    if (prev) {
      findings.push({
        severity: "error", code: "DUPLICATE_ENTRY",
        message: `Duplicate entry path '${prev}' and '${e.name}' (extraction overwrite risk)`, entry: e.name,
      });
    } else seen.set(key, e.name);
    if (e.encrypted) {
      findings.push({
        severity: "error", code: "ENCRYPTED_ENTRY",
        message: `Encrypted entries are not supported: ${e.name}`, entry: e.name,
      });
    }
    if (isSymlinkEntry(e)) {
      findings.push({
        severity: "error", code: "SYMLINK_ENTRY",
        message: `Symbolic links are never extracted: ${e.name}`, entry: e.name,
      });
    }
    if (e.uncompressedSize > limits.maxEntryUncompressed) {
      findings.push({
        severity: "error", code: "ENTRY_SIZE_LIMIT",
        message: `Entry ${e.name} is ${e.uncompressedSize} bytes uncompressed (limit ${limits.maxEntryUncompressed})`, entry: e.name,
      });
    }
    const ratio = e.compressedSize > 0 ? e.uncompressedSize / e.compressedSize : 0;
    if (e.uncompressedSize > 1024 * 1024 && e.method === 8 && ratio > limits.maxCompressionRatio) {
      findings.push({
        severity: "error", code: "COMPRESSION_BOMB",
        message: `Suspicious compression ratio ${ratio.toFixed(0)}:1 for ${e.name} (possible zip bomb)`, entry: e.name,
      });
    } else if (e.uncompressedSize > 1024 * 1024 && e.method === 8 && ratio > 50) {
      findings.push({
        severity: "warning", code: "HIGH_COMPRESSION",
        message: `High compression ratio ${ratio.toFixed(0)}:1 for ${e.name}`, entry: e.name,
      });
    }
    if (e.method !== 0 && e.method !== 8) {
      findings.push({
        severity: "error", code: "UNSUPPORTED_COMPRESSION",
        message: `Unsupported compression method ${e.method} for ${e.name}`, entry: e.name,
      });
    }
    const lower = normalized.toLowerCase();
    if (/\.(exe|dll|so|dylib|jnilib|com|scr|bat|sh)$/.test(lower) && !lower.endsWith(".sh")) {
      findings.push({
        severity: "warning", code: "NATIVE_OR_EXECUTABLE",
        message: `Native/executable payload present: ${e.name}`, entry: e.name,
      });
    }
  }
  return findings;
}

/**
 * Extract vetted entries. Only entries that pass security checks and match
 * `accept` are decompressed. Returns map of normalized path -> bytes.
 */
export function extractArchive(
  bytes: Uint8Array,
  zip: ZipInfo,
  accept: (path: string, info: ZipEntryInfo) => boolean,
  limits: SecurityLimits = DEFAULT_LIMITS
): Map<string, Uint8Array> {
  const findings = checkArchiveSecurity(zip, limits);
  const blocking = new Set<string>();
  for (const f of findings) {
    if (f.severity === "error" && f.entry) blocking.add(f.entry);
    if (f.severity === "error" && !f.entry) {
      // Global errors (e.g. total size) abort extraction entirely.
      throw new Error(`Archive rejected: ${f.message}`);
    }
  }
  const wanted = new Set<string>();
  for (const e of zip.entries) {
    if (e.isDirectory || blocking.has(e.name)) continue;
    const normalized = normalizeEntryPath(e.name);
    if (!normalized) continue;
    if (accept(normalized, e)) wanted.add(e.name);
  }
  if (wanted.size === 0) return new Map();
  const out = unzipSync(bytes, {
    filter: (f) => wanted.has(f.name),
    //@ts-expect-error fflate types: verify is supported at runtime for size checks
    verify: true,
  });
  const result = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(out)) {
    const normalized = normalizeEntryPath(name);
    if (!normalized) continue;
    if (data.length > limits.maxEntryUncompressed) {
      throw new Error(`Extracted entry ${name} exceeds size limit`);
    }
    result.set(normalized, data);
  }
  return result;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

/** Shannon entropy of a byte string in bits/byte (0 = constant, 8 = random).
 *  Packed/encrypted payloads sit near 8; ordinary code/text far below. */
export function shannonEntropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (const b of bytes) counts[b]++;
  let h = 0;
  const n = bytes.length;
  for (const c of counts) {
    if (c === 0) continue;
    const p = c / n;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Entries whose compression looks anomalous (very high ratio, or data
 *  stored with a zero compressed size). These are the archive-bomb and
 *  disguised-payload shapes worth eyeballing in the inspector. */
export function suspiciousRatioEntries(
  entries: ZipEntryInfo[],
  ratioThreshold = 50,
): { name: string; ratio: number; uncompressedSize: number }[] {
  const out: { name: string; ratio: number; uncompressedSize: number }[] = [];
  for (const e of entries) {
    if (e.isDirectory || e.uncompressedSize === 0) continue;
    const ratio = e.compressedSize === 0 ? Infinity : e.uncompressedSize / e.compressedSize;
    if (ratio > ratioThreshold) {
      out.push({ name: e.name, ratio, uncompressedSize: e.uncompressedSize });
    }
  }
  return out.sort((x, y) => y.ratio - x.ratio);
}
