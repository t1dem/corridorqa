// The edge and Convex share the tester verification key. A distinct message
// prefix keeps a network attestation from being reused as a video signature.
const TTL_MS = 60_000;
const CLOCK_SKEW_MS = 5_000;

function signatureData(account: string, observation: string, expiresAt: number) {
  return new TextEncoder().encode(JSON.stringify(["corridorqa-claim-network-v1", account, observation, expiresAt]));
}

function claimKey(secret: string, usage: KeyUsage) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signClaimNetwork(secret: string, account: string, country: string | null, vpn: boolean, now = Date.now()) {
  const observation = vpn ? "vpn" : country ?? "unknown";
  const expiresAt = now + TTL_MS;
  const key = await claimKey(secret, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, signatureData(account, observation, expiresAt));
  const hex = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${observation}.${expiresAt}.${hex}`;
}

export async function verifyClaimNetwork(secret: string, account: string, token: string, now: number) {
  const parts = /^([A-Z]{2}|unknown|vpn)\.(\d{13})\.([a-f0-9]{64})$/.exec(token);
  if (!parts) return null;
  const [, observation, expiry, hex] = parts;
  const expiresAt = Number(expiry);
  if (expiresAt <= now || expiresAt > now + TTL_MS + CLOCK_SKEW_MS) return null;
  const signature = Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  const key = await claimKey(secret, "verify");
  if (!await crypto.subtle.verify("HMAC", key, signature, signatureData(account, observation, expiresAt))) return null;
  return { country: observation === "unknown" || observation === "vpn" ? null : observation, vpn: observation === "vpn" };
}
