import { describe, expect, it } from "vitest";
import { buildRemoteAccessBaseUrl } from "../../src/server/remoteAccess";

describe("remote access URL helpers", () => {
  it("keeps a non-local request host for phone remote URLs", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        headers: {
          host: "baotvbox.local:8088"
        },
        interfaces: {}
      })
    ).toBe("http://baotvbox.local:8088");
  });

  it("uses forwarded host and protocol before the raw host header", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        headers: {
          "x-forwarded-host": "nas.example.test:9443",
          "x-forwarded-proto": "https",
          host: "127.0.0.1:8088"
        },
        interfaces: {}
      })
    ).toBe("https://nas.example.test:9443");
  });

  it("uses a LAN IPv4 address when the display browser connects through localhost", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        headers: {
          host: "127.0.0.1:8088"
        },
        interfaces: {
          br0: [{ address: "172.30.0.200", family: "IPv4", internal: false }],
          eth0: [{ address: "192.168.0.200", family: "IPv4", internal: false }]
        }
      })
    ).toBe("http://192.168.0.200:8088");
  });

  it("prefers the physical LAN address over a Docker 172 host header", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        headers: {
          host: "172.30.0.200:8088"
        },
        interfaces: {
          docker0: [{ address: "172.30.0.200", family: "IPv4", internal: false }],
          eth0: [{ address: "192.168.0.200", family: "IPv4", internal: false }]
        }
      })
    ).toBe("http://192.168.0.200:8088");
  });

  it("uses a non-container private address before a Docker bridge address", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        headers: {
          host: "127.0.0.1:8088"
        },
        interfaces: {
          docker0: [{ address: "172.30.0.200", family: "IPv4", internal: false }],
          enp3s0: [{ address: "10.0.0.20", family: "IPv4", internal: false }]
        }
      })
    ).toBe("http://10.0.0.20:8088");
  });

  it("does not append the container eth0 address after a reachable fnOS request host", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        headers: {
          host: "192.168.0.200:8088"
        },
        interfaces: {
          eth0: [{ address: "172.24.0.2", family: "IPv4", internal: false }]
        }
      })
    ).toBe("http://192.168.0.200:8088");
  });

  it("falls back to loopback when only a container eth0 address exists", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        headers: {
          host: "127.0.0.1:8088"
        },
        interfaces: {
          eth0: [{ address: "172.24.0.2", family: "IPv4", internal: false }]
        }
      })
    ).toBe("http://127.0.0.1:8088");
  });

  it("uses the detected fnOS LAN host when the browser connects through localhost", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        fallbackHost: "192.168.0.200",
        headers: {
          host: "127.0.0.1:8088"
        },
        interfaces: {
          eth0: [{ address: "172.24.0.2", family: "IPv4", internal: false }]
        }
      })
    ).toBe("http://192.168.0.200:8088");
  });

  it("keeps the request host ahead of the detected fnOS LAN fallback", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        fallbackHost: "192.168.0.200",
        headers: {
          host: "10.0.0.25:9090"
        },
        interfaces: {
          eth0: [{ address: "172.24.0.2", family: "IPv4", internal: false }]
        }
      })
    ).toBe("http://10.0.0.25:9090");
  });

  it("prefers the physical LAN address when no request host is reachable", () => {
    expect(
      buildRemoteAccessBaseUrl({
        fallbackPort: 8088,
        headers: {
          host: "127.0.0.1:8088"
        },
        interfaces: {
          lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
          eth0: [{ address: "192.168.0.200", family: "IPv4", internal: false }],
          fe80: [{ address: "fe80::1", family: "IPv6", internal: false }],
          wlan0: [{ address: "10.0.0.20", family: "IPv4", internal: false }],
          enp3s0: [{ address: "172.30.0.200", family: "IPv4", internal: false }]
        }
      })
    ).toBe("http://192.168.0.200:8088");
  });
});
