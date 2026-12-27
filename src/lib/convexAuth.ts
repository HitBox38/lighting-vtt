import { useCallback } from "react";
import { useAuth } from "@clerk/react";
import { isClerkAPIResponseError } from "@clerk/react/errors";

const FIRST_PAUSE_MS = 5000;
const LONGEST_PAUSE_MS = 30_000;

const pauseOrOnline = (pause: number) => new Promise<void>((resolve) => {
  const done = () => {
    clearTimeout(timer);
    window.removeEventListener("online", done);
    resolve();
  };
  const timer = setTimeout(done, pause);
  window.addEventListener("online", done);
});

/**
 * Repeats a token request until Clerk answers it. Clerk gives up after some seconds without a connection, and Convex
 * takes one failed request for signing out: it then refuses waiting edits and never asks again.
 */
export async function untilClerkAnswers<T>(request: () => Promise<T>): Promise<T> {
  for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LONGEST_PAUSE_MS)) {
    try {
      return await request();
    } catch (error) {
      // Clerk refused, for example because the session was revoked.
      if (isClerkAPIResponseError(error) && error.status >= 400 && error.status < 500 && error.status !== 429) throw error;
      console.warn("No sign-in token yet, asking Clerk again:", error);
      // Up to half of it is random, so that not every open tab asks at the same moment when Clerk is down.
      await pauseOrOnline(pause * (1 - Math.random() / 2));
    }
  }
}

/** Clerk's sign-in state for Convex. */
export function useConvexAuthFromClerk(): ReturnType<typeof useAuth> {
  const auth = useAuth();
  const { getToken: requestToken } = auth;
  const getToken = useCallback<typeof requestToken>((options) => untilClerkAnswers(() => requestToken(options)), [requestToken]);
  return { ...auth, getToken };
}
