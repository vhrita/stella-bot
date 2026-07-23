import { config } from "./config.js";

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

const hits = new Map<string, number[]>();

function windowMs(): number {
  return config.IMAGE_RATE_WINDOW_MIN * 60 * 1000;
}

/**
 * Sliding-window rate limiter in-memory, usado só no caminho cloud do /imagine
 * (a rota local não gasta quota Gemini). Bot é single-instance — reset no
 * restart é aceitável. `IMAGE_RATE_LIMIT=0` desliga o throttle.
 */
export function consume(userId: string): RateLimitResult {
  if (config.IMAGE_RATE_LIMIT <= 0) {
    return { allowed: true, retryAfterSec: 0 };
  }

  const now = Date.now();
  const windowStart = now - windowMs();

  const timestamps = (hits.get(userId) || []).filter((ts) => ts > windowStart);

  if (timestamps.length >= config.IMAGE_RATE_LIMIT) {
    hits.set(userId, timestamps);
    const oldestInWindow = timestamps[0];
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldestInWindow + windowMs() - now) / 1000),
    );
    return { allowed: false, retryAfterSec };
  }

  timestamps.push(now);
  hits.set(userId, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}
