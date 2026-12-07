import { describe, expect, it } from "vitest";
import { fetchDrpyExternal, isBlockedNetworkAddress, tryPublicAddresses } from "../../src/drpy/egressPolicy";

describe("DRPY egress policy", () => {
  it("blocks loopback, private, link-local, metadata, and IPv6 local ranges", () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "100.64.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1"
    ]) {
      expect(isBlockedNetworkAddress(address), address).toBe(true);
    }
    expect(isBlockedNetworkAddress("1.1.1.1")).toBe(false);
    expect(isBlockedNetworkAddress("2606:4700:4700::1111")).toBe(false);
  });

  it("rejects private targets before opening an HTTP connection", async () => {
    await expect(fetchDrpyExternal({ url: "http://127.0.0.1:8088/api/settings" })).rejects.toThrow("禁止访问内网或保留地址");
  });

  it("rejects non-HTTP protocols", async () => {
    await expect(fetchDrpyExternal({ url: "file:///data/baotvbox.sqlite" })).rejects.toThrow("只允许访问 HTTP 或 HTTPS 地址");
  });

  it("tries the next public DNS address when the first address is unreachable", async () => {
    const attempts: string[] = [];
    await expect(
      tryPublicAddresses(
        [
          { address: "104.18.42.163", family: 4 },
          { address: "104.18.40.152", family: 4 }
        ],
        async (record) => {
          attempts.push(record.address);
          if (record.address === "104.18.42.163") throw new Error("connect timeout");
          return "ok";
        }
      )
    ).resolves.toBe("ok");
    expect(attempts).toEqual(["104.18.42.163", "104.18.40.152"]);
  });
});
