// Content fingerprints: SHA-256 over the exact uploaded bytes.
// Computed in-tab with WebCrypto; shown in the queue/inspector so a user
// can confirm they converted the file they think they converted, and
// recorded nowhere outside the tab.

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  let hex = "";
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/** Short display form: first 12 hex chars (48 bits — enough to eyeball). */
export function shortHash(hex: string): string {
  return hex.length > 12 ? `${hex.slice(0, 12)}…` : hex;
}
