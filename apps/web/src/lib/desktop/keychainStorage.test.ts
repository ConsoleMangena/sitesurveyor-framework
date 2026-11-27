import { beforeEach, describe, expect, it, vi } from "vitest";
import { createKeychainStorage } from "./keychainStorage.ts";

const shell = vi.hoisted(() => ({
  tauri: true,
  invoke: vi.fn(),
}));

vi.mock("./tauri.ts", () => ({
  isTauri: () => shell.tauri,
  invokeShell: (command: string, args?: Record<string, unknown>) =>
    shell.invoke(command, args),
}));

let credentials: Map<string, string>;

function desktopStorage() {
  const storage = createKeychainStorage();
  if (!storage) throw new Error("Expected desktop keychain storage");
  return storage;
}

beforeEach(() => {
  shell.tauri = true;
  credentials = new Map();
  shell.invoke.mockReset();
  shell.invoke.mockImplementation(
    async (command: string, args?: Record<string, unknown>) => {
      const key = args?.key as string;
      if (command === "keychain_load") return credentials.get(key) ?? null;
      if (command === "keychain_store") {
        const value = args?.value as string;
        if (value.length * 2 > 2560) {
          throw new Error("Credential exceeds the Windows UTF-16 blob limit");
        }
        credentials.set(key, value);
        return null;
      }
      if (command === "keychain_delete") {
        credentials.delete(key);
        return null;
      }
      throw new Error(`Unexpected command: ${command}`);
    },
  );
});

describe("createKeychainStorage", () => {
  it("returns no custom storage in a browser", () => {
    shell.tauri = false;
    expect(createKeychainStorage()).toBeUndefined();
  });

  it("stores values that fit in one credential directly", async () => {
    const storage = desktopStorage();

    await storage.setItem("session", "small-session");

    expect(credentials.get("sb-session:session")).toBe("small-session");
    expect(await storage.getItem("session")).toBe("small-session");
  });

  it("round-trips oversized credentials without splitting surrogate pairs", async () => {
    const storage = desktopStorage();
    const value = `${"a".repeat(1999)}😀${"x".repeat(4000)}`;

    await storage.setItem("session", value);

    expect([...credentials.values()].every((entry) => entry.length * 2 <= 2560)).toBe(
      true,
    );
    expect(await storage.getItem("session")).toBe(value);
  });

  it("removes superseded chunks after replacing an oversized credential", async () => {
    const storage = desktopStorage();
    await storage.setItem("session", "a".repeat(5000));
    const oldChunkKeys = [...credentials.keys()].filter((key) =>
      key.includes(":chunk:"),
    );

    await storage.setItem("session", "b".repeat(5000));

    expect(oldChunkKeys.every((key) => !credentials.has(key))).toBe(true);
    expect(await storage.getItem("session")).toBe("b".repeat(5000));
  });

  it("removes the manifest and every chunk", async () => {
    const storage = desktopStorage();
    await storage.setItem("session", "a".repeat(5000));

    await storage.removeItem("session");

    expect(credentials.size).toBe(0);
    expect(await storage.getItem("session")).toBeNull();
  });

  it("keeps the previous credential when a chunk write fails", async () => {
    const storage = desktopStorage();
    await storage.setItem("session", "a".repeat(5000));
    const invoke = shell.invoke.getMockImplementation();
    if (!invoke) throw new Error("Expected the in-memory keychain mock");
    shell.invoke.mockImplementation(async (command, args) => {
      if (command === "keychain_store" && args?.key !== "sb-session:session") {
        throw new Error("Keychain write failed");
      }
      return invoke(command, args);
    });

    await expect(storage.setItem("session", "b".repeat(5000))).rejects.toThrow(
      "Keychain write failed",
    );

    expect(await storage.getItem("session")).toBe("a".repeat(5000));
  });

  it("reports an incomplete credential instead of returning a partial session", async () => {
    const storage = desktopStorage();
    await storage.setItem("session", "a".repeat(5000));
    const chunkKey = [...credentials.keys()].find((key) =>
      key.includes(":chunk:"),
    );
    if (!chunkKey) throw new Error("Expected a credential chunk");
    credentials.delete(chunkKey);

    await expect(storage.getItem("session")).rejects.toThrow(
      "stored sign-in session is incomplete",
    );
  });
});
