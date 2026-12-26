import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { restAfter, restWhenIdle } from "../src/pages/LandingPage/components/HeroSection/restWhenIdle";

const page = globalThis as Record<string, unknown>;
const original = { window: page.window, document: page.document };
let browser: EventTarget;
let tab: EventTarget;

beforeEach(() => {
  jest.useFakeTimers();
  page.window = browser = new EventTarget();
  page.document = tab = new EventTarget();
});
afterEach(() => {
  jest.useRealTimers();
  Object.assign(page, original);
});

test("the landing animations rest once without input and any input starts them again", () => {
  const changes: boolean[] = [];
  const controller = new AbortController();
  const stayAwake = restWhenIdle(resting => changes.push(resting), controller.signal);

  jest.advanceTimersByTime(restAfter - 1);
  browser.dispatchEvent(new Event("pointermove"));
  jest.advanceTimersByTime(restAfter - 1);
  expect(changes).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(changes).toEqual([true]);

  const wakes = [
    ...["pointermove", "pointerdown", "keydown", "click", "wheel", "scroll"].map(type => () => browser.dispatchEvent(new Event(type))),
    () => tab.dispatchEvent(new Event("visibilitychange")),
    stayAwake,
  ];
  for (const wake of wakes) {
    changes.length = 0;
    wake();
    wake();
    expect(changes).toEqual([false]);
    jest.advanceTimersByTime(restAfter);
    expect(changes).toEqual([false, true]);
  }

  changes.length = 0;
  browser.dispatchEvent(new Event("click"));
  controller.abort();
  jest.advanceTimersByTime(restAfter);
  browser.dispatchEvent(new Event("click"));
  expect(changes).toEqual([false]);
});
