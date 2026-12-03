// Signed by the verify route, checked by Convex. Only the server can hand back a verification
// attempt; a tester calling the mutation directly cannot reset their limit.
function releaseData(claimId: string, attempt: number) {
  return new TextEncoder().encode(JSON.stringify(["corridorqa-verification-release-v1", claimId, attempt]));
}

function releaseKey(secret: string, usage: KeyUsage) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signVerificationRelease(secret: string, claimId: string, attempt: number) {
  const signature = await crypto.subtle.sign("HMAC", await releaseKey(secret, "sign"), releaseData(claimId, attempt));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyVerificationRelease(secret: string, claimId: string, attempt: number, signature: string) {
  if (!/^[a-f0-9]{64}$/.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  return crypto.subtle.verify("HMAC", await releaseKey(secret, "verify"), bytes, releaseData(claimId, attempt));
}
