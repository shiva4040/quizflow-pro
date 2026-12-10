import { questionKey } from './queue.mjs';

export function canRetry(error) {
  return error?.retryable === true;
}

export function retryTime(job, madeProgress, suggestedSeconds, now = Date.now()) {
  const failures = madeProgress ? 0 : Math.min(Number(job.failures || 0) + 1, 5);
  // Start faster (20s -> 40s -> 80s...) for transient slow-network glitches, capped at 15m
  const backoff = Math.min(20000 * 2 ** Math.max(0, failures - 1), 15 * 60000);
  const suggested = Number.isFinite(suggestedSeconds) && suggestedSeconds > 0 ? suggestedSeconds * 1000 : 0;
  return { failures, nextAttemptAt: now + Math.max(backoff, suggested) };
}

/**
 * Compute adaptive batch size and timeout based on browser connection info and recent latency.
 * Optimizes for both fast connections (larger batches) and slow/unstable connections (small batches, generous timeout).
 */
export function adaptiveNetworkProfile(job, connectionInfo = null) {
  if (job?.batchSize === 1) {
    return { batchSize: 1, timeoutMs: 60000, profile: 'single-item' };
  }
  const eff = connectionInfo?.effectiveType || '';
  const downlink = Number(connectionInfo?.downlink || 0);
  const lastLatency = Number(job?.lastLatencyMs || 0);

  if (eff === 'slow-2g' || eff === '2g' || (downlink > 0 && downlink < 0.8) || lastLatency > 12000) {
    return { batchSize: 1, timeoutMs: 65000, profile: 'slow-network' };
  }
  if (eff === '3g' || (downlink > 0 && downlink < 2.5) || lastLatency > 6000) {
    return { batchSize: 2, timeoutMs: 50000, profile: 'moderate-network' };
  }
  // Fast connection: batch up to 4 questions at once for speed
  return { batchSize: 4, timeoutMs: 35000, profile: 'fast-network' };
}

// On the next pass, visit not-yet-tried questions before repeating a failed
// question. Matching by content still works if the question ids change.
export function rotatePending(questions, nextQuestionKey) {
  const index = questions.findIndex(q => questionKey(q) === nextQuestionKey);
  return index > 0 ? [...questions.slice(index), ...questions.slice(0, index)] : questions;
}
