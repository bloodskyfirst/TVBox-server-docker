import { describe, expect, it } from "vitest";
import { drpyErrorMessage } from "../../src/drpy/protocol";

describe("DRPY protocol errors", () => {
  it("keeps messages from errors created inside a VM context", () => {
    expect(drpyErrorMessage({ message: "上游请求超时" }, "DRPY 执行失败")).toBe("上游请求超时");
    expect(drpyErrorMessage("unknown", "DRPY 执行失败")).toBe("DRPY 执行失败");
  });
});
