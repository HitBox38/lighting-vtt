import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { ClerkAPIResponseError } from "@clerk/shared/error";

import { untilClerkAnswers } from "../src/lib/convexAuth";

const online = new Set<() => void>();
const original = globalThis.window;
beforeEach(() => {
  jest.useFakeTimers();
  globalThis.window = {
    addEventListener: (_type: string, run: () => void) => { online.add(run); },
    removeEventListener: (_type: string, run: () => void) => { online.delete(run); },
  } as never;
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.window = original;
  online.clear();
});
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const answer = (status: number) => new ClerkAPIResponseError("answer", { data: [], status });

test("a token request without a connection is repeated until it succeeds", async () => {
  const request = mock(async () => "token").mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(answer(503)).mockRejectedValueOnce(answer(429));
  const token = untilClerkAnswers(request);
  await settle();
  expect(request).toHaveBeenCalledTimes(1);
  // The browser reports the connection before the pause is over.
  for (const run of [...online]) run();
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  for (const calls of [3, 4]) {
    jest.advanceTimersByTime(5000);
    await settle();
    expect(request).toHaveBeenCalledTimes(calls);
  }
  expect(await token).toBe("token");
  expect(online.size).toBe(0);
});

test("a refusal by Clerk and a signed-out answer are final", async () => {
  for (const status of [401, 404, 422]) {
    const refused = mock(async () => { throw answer(status); });
    await expect(untilClerkAnswers(refused)).rejects.toThrow("answer");
    expect(refused).toHaveBeenCalledTimes(1);
  }
  const signedOut = mock(async () => null);
  expect(await untilClerkAnswers(signedOut)).toBeNull();
  expect(signedOut).toHaveBeenCalledTimes(1);
});
