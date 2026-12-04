// Calm handling of brief hiccups on the request path. On 4 Dec 2026 the Asset Library answered 500 because D1 said
// "internal error" for a moment during its schema check. Essential reads retry briefly; writes are never retried here.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run fn; if it throws, try again (tries in all) after 100 ms, 400 ms… Only for reads or idempotent writes. */
export async function retryRead(fn, { tries = 3, wait = sleep, base = 100 } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await wait(base * i * i);
    }
  }
}
