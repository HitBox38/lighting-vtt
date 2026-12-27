import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { ClerkAPIResponseError } from "@clerk/shared/error";

import { untilClerkAnswers } from "../src/lib/convexAuth";

const online = new Set<() => void>();
const original = globalThis.window;
const [originalWarn, originalRandom] = [console.warn, Math.random];
const warn = mock();
beforeEach(() => {
  jest.useFakeTimers();
  console.warn = warn;
  Math.random = () => 0;
  globalThis.window = {
    addEventListener: (_type: string, run: () => void) => { online.add(run); },
    removeEventListener: (_type: string, run: () => void) => { online.delete(run); },
  } as never;
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.window = original;
  console.warn = originalWarn;
  Math.random = originalRandom;
  warn.mockClear();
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
  jest.advanceTimersByTime(10_000);
  await settle();
  expect(request).toHaveBeenCalledTimes(3);
  jest.advanceTimersByTime(20_000);
  expect(await token).toBe("token");
  expect(request).toHaveBeenCalledTimes(4);
  expect(warn).toHaveBeenCalledTimes(3);
  expect(online.size).toBe(0);
});

test("the pauses grow to 30 seconds and up to half of each is random", async () => {
  const request = mock(async () => { throw answer(503); });
  void untilClerkAnswers(request);
  await settle();
  let calls = 1;
  for (const pause of [5000, 10_000, 20_000, 30_000, 30_000]) {
    jest.advanceTimersByTime(pause - 1);
    await settle();
    expect(request).toHaveBeenCalledTimes(calls);
    jest.advanceTimersByTime(1);
    await settle();
    expect(request).toHaveBeenCalledTimes(++calls);
  }
  // The pause that is running was drawn before this change.
  Math.random = () => 1;
  jest.advanceTimersByTime(30_000);
  await settle();
  jest.advanceTimersByTime(15_000);
  await settle();
  expect(request).toHaveBeenCalledTimes(calls + 2);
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
