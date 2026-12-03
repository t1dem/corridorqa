export async function retryWithBackoff<Result>(
  operation: () => Promise<Result>,
  canRetry: () => boolean,
  delaysMs: readonly number[],
): Promise<Result> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!canRetry() || attempt >= delaysMs.length) throw error;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delaysMs[attempt]);
      });
    }
  }
}
