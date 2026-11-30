export function validTaskLinkReturn(value: string | null) {
  return value !== null && /^\/t\/[a-f0-9]{64}$/.test(value) ? value : null;
}
