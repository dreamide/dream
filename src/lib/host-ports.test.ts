import { expect, test, vi } from "vitest";
import { toLoadableUrl } from "./host-ports";

const bridge = vi.hoisted(() => ({ externalOrigin: "" }));
vi.mock("./electron", () => ({ getDesktopApi: () => bridge }));
test("local previews stay local, External never opens the client's loopback", async () => {
  const url = "http://localhost:3000/";
  expect(await toLoadableUrl(url)).toBe(url);
  bridge.externalOrigin = "https://example.org";
  for (const value of [
    url,
    "file:///tmp/preview.html",
    "http://127.1",
    "http://[::1]",
    "http://app.localhost",
    "http://[::ffff:127.0.0.1]",
  ])
    await expect(toLoadableUrl(value)).rejects.toThrow();
  expect(await toLoadableUrl("https://example.org")).toBe(
    "https://example.org",
  );
});
