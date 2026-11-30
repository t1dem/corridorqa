export const VERIFY_TIMEOUT_MS = 3 * 60_000;
export const UPLOAD_TIMEOUT_MS = 3 * 60_000;
export const SEND_TIMEOUT_MESSAGE = "The connection stalled. Press Send again to continue.";

export class SendStopped extends Error {
  constructor(readonly reason: "cancel" | "timeout") {
    super(reason === "timeout" ? SEND_TIMEOUT_MESSAGE : "Sending stopped.");
    this.name = "SendStopped";
  }
}

function stoppedFailure(signal: AbortSignal) {
  return signal.reason instanceof SendStopped ? signal.reason : new SendStopped("cancel");
}

export function throwIfStopped(signal: AbortSignal) {
  if (signal.aborted) throw stoppedFailure(signal);
}

export function sendStop(failure: unknown, signal: AbortSignal) {
  if (failure instanceof SendStopped) return failure;
  return signal.aborted ? stoppedFailure(signal) : null;
}

export async function withEndToEndTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  controller: AbortController,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const failure = new SendStopped("timeout");
      controller.abort(failure);
      reject(failure);
    }, timeoutMs);
  });
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(stoppedFailure(controller.signal));
    if (controller.signal.aborted) onAbort();
    else controller.signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    throwIfStopped(controller.signal);
    return await Promise.race([work(controller.signal), timeout, aborted]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) controller.signal.removeEventListener("abort", onAbort);
  }
}
