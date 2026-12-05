import { describe, expect, it } from "vitest";
import { readSystemRuntimeInfo } from "../../src/server/systemInfo";

describe("readSystemRuntimeInfo", () => {
  it("returns data directory and fnOS FPK runtime label from explicit env", () => {
    expect(
      readSystemRuntimeInfo({
        dataDir: "/data",
        env: { BAOTVBOX_RUNTIME_MODE: "fnos-fpk" },
        isContainer: false
      })
    ).toMatchObject({
      dataDir: "/data",
      runtimeLabel: "飞牛 FPK",
      runtimeMode: "fnos-fpk"
    });
  });

  it("falls back to Docker/FPK label when the app runs inside a container", () => {
    expect(
      readSystemRuntimeInfo({
        dataDir: "/data",
        env: {},
        isContainer: true
      })
    ).toMatchObject({
      runtimeLabel: "Docker / FPK 容器",
      runtimeMode: "docker"
    });
  });
});
