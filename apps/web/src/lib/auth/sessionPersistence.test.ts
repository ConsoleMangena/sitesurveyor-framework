import { beforeEach, describe, expect, it } from "vitest";

import {
  browserSessionStorage,
  isRememberingDevice,
  setRememberDevice,
} from "./sessionPersistence";

const KEY = "sb-test-auth-token";

/**
 * The adapter behind the login page's "Keep me sign in". What matters is that
 * the two stores are mutually exclusive: a session in both places would keep
 * one alive after the reader asked for it to end.
 */
describe("session persistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    setRememberDevice(true);
  });

  it("remembers by default, in the long-lived store", () => {
    expect(isRememberingDevice()).toBe(true);

    browserSessionStorage.setItem(KEY, "token");

    expect(window.localStorage.getItem(KEY)).toBe("token");
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it("keeps an unremembered session to the tab", () => {
    setRememberDevice(false);

    browserSessionStorage.setItem(KEY, "token");

    expect(window.sessionStorage.getItem(KEY)).toBe("token");
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("erases the long-lived copy the moment the box is unticked", () => {
    browserSessionStorage.setItem(KEY, "old-token");

    setRememberDevice(false);
    browserSessionStorage.setItem(KEY, "new-token");

    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(window.sessionStorage.getItem(KEY)).toBe("new-token");
  });

  it("reads a session from whichever store holds it", () => {
    window.localStorage.setItem(KEY, "remembered");
    expect(browserSessionStorage.getItem(KEY)).toBe("remembered");

    window.localStorage.clear();
    window.sessionStorage.setItem(KEY, "tab-only");
    expect(browserSessionStorage.getItem(KEY)).toBe("tab-only");
  });

  it("signs out of both, so a tab session cannot outlive a sign-out", () => {
    window.localStorage.setItem(KEY, "remembered");
    window.sessionStorage.setItem(KEY, "tab-only");

    browserSessionStorage.removeItem(KEY);

    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it("reports nothing rather than throwing when storage is blocked", () => {
    const original = Object.getOwnPropertyDescriptor(
      window,
      "localStorage",
    ) as PropertyDescriptor;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage disabled");
      },
    });

    try {
      expect(() => browserSessionStorage.setItem(KEY, "token")).not.toThrow();
      expect(browserSessionStorage.getItem(KEY)).toBeNull();
    } finally {
      Object.defineProperty(window, "localStorage", original);
    }
  });
});
