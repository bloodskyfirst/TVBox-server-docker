import { describe, expect, it, vi } from "vitest";
import { fetchPosterResource } from "../../src/server/posterProxy";

function connectionResetError(): TypeError {
  const error = new TypeError("fetch failed");
  Object.defineProperty(error, "cause", {
    value: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })
  });
  return error;
}

describe("poster proxy fetch", () => {
  it("returns the normal fetch response without resolving addresses", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response("poster", {
        headers: { "content-type": "image/jpeg" },
        status: 200
      })
    ) as unknown as typeof fetch;
    const resolveAddresses = vi.fn(async () => ["203.0.113.10"]);
    const fetchAddress = vi.fn();

    await expect(fetchPosterResource("https://img.example/poster.jpg", { fetchAddress, fetchImpl, resolveAddresses })).resolves.toMatchObject({
      body: Buffer.from("poster"),
      contentType: "image/jpeg",
      status: 200
    });
    expect(resolveAddresses).not.toHaveBeenCalled();
    expect(fetchAddress).not.toHaveBeenCalled();
  });

  it("re-resolves the hostname and tries every returned address after ECONNRESET", async () => {
    const fetchImpl = vi.fn(async () => Promise.reject(connectionResetError())) as unknown as typeof fetch;
    const resolveAddresses = vi.fn(async () => ["203.0.113.10", "203.0.113.11"]);
    const fetchAddress = vi
      .fn()
      .mockRejectedValueOnce(connectionResetError())
      .mockResolvedValueOnce({ body: Buffer.from("recovered"), contentType: "image/webp", status: 200 });

    await expect(fetchPosterResource("https://img.example/poster.webp", { fetchAddress, fetchImpl, resolveAddresses })).resolves.toMatchObject({
      body: Buffer.from("recovered"),
      contentType: "image/webp",
      status: 200
    });
    expect(resolveAddresses).toHaveBeenCalledWith("img.example");
    expect(fetchAddress.mock.calls.map((call) => call[1])).toEqual(["203.0.113.10", "203.0.113.11"]);
  });

  it("also retries when the connection resets while reading the image body", async () => {
    const response = new Response("ignored", {
      headers: { "content-type": "image/png" },
      status: 200
    });
    response.arrayBuffer = vi.fn(async () => Promise.reject(connectionResetError()));
    const fetchImpl = vi.fn(async () => response) as unknown as typeof fetch;
    const fetchAddress = vi.fn(async () => ({ body: Buffer.from("fallback"), contentType: "image/png", retried: true, status: 200 }));

    await expect(
      fetchPosterResource("https://img.example/poster.png", {
        fetchAddress,
        fetchImpl,
        resolveAddresses: async () => ["203.0.113.12"]
      })
    ).resolves.toMatchObject({ body: Buffer.from("fallback") });
  });

  it("does not retry programming errors that are unrelated to the network", async () => {
    const fetchImpl = vi.fn(async () => Promise.reject(new Error("invalid image state"))) as unknown as typeof fetch;
    const resolveAddresses = vi.fn(async () => ["203.0.113.10"]);

    await expect(
      fetchPosterResource("https://img.example/poster.jpg", {
        fetchAddress: vi.fn(),
        fetchImpl,
        resolveAddresses
      })
    ).rejects.toThrow("invalid image state");
    expect(resolveAddresses).not.toHaveBeenCalled();
  });
});
