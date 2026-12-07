import { describe, expect, it } from "vitest";
import { buildControlDeviceCommand, parseCecRemoteLine, parseEvtestRemoteLine } from "../../src/server/controlDeviceRuntime";

describe("control device runtime", () => {
  it("maps CEC user-control commands to BaoTvBox remote keys", () => {
    expect(parseCecRemoteLine("ui-cmd: up (0x01)")).toBe("ArrowUp");
    expect(parseCecRemoteLine("ui-cmd: select (0x00)")).toBe("Enter");
    expect(parseCecRemoteLine("ui-cmd: play-pause (0x6b)")).toBe("MediaPlayPause");
    expect(parseCecRemoteLine("USER_CONTROL_RELEASED (0x45)")).toBeUndefined();
    expect(parseCecRemoteLine("CEC_MSG_PLAY (0x41)")).toBeUndefined();
  });

  it("maps grabbed evtest key presses while ignoring releases", () => {
    expect(parseEvtestRemoteLine("Event: time 1.0, type 1 (EV_KEY), code 103 (KEY_UP), value 1")).toBe("ArrowUp");
    expect(parseEvtestRemoteLine("Event: time 1.0, type 1 (EV_KEY), code 164 (KEY_PLAYPAUSE), value 2")).toBe("MediaPlayPause");
    expect(parseEvtestRemoteLine("Event: time 1.0, type 1 (EV_KEY), code 103 (KEY_UP), value 0")).toBeUndefined();
  });

  it("builds device-specific commands without a shell", () => {
    expect(
      buildControlDeviceCommand("/dev/cec0", {
        cecBinary: "cec-ctl-test",
        displayEdidPath: "/sys/class/drm/card0-HDMI-A-1/edid",
        evtestBinary: "evtest-test"
      })
    ).toEqual({
      args: [
        "--device",
        "/dev/cec0",
        "--osd-name",
        "BaoTvBox",
        "--playback",
        "--no-rc-passthrough",
        "--phys-addr-from-edid=/sys/class/drm/card0-HDMI-A-1/edid",
        "--monitor",
        "--monitor-time=0"
      ],
      binary: "cec-ctl-test",
      parser: "cec"
    });
    expect(buildControlDeviceCommand("/dev/input/event4", { cecBinary: "cec-ctl-test", evtestBinary: "evtest-test" })).toEqual({
      args: ["--grab", "/dev/input/event4"],
      binary: "evtest-test",
      parser: "evtest"
    });
    expect(() => buildControlDeviceCommand("/dev/sda", { cecBinary: "cec-ctl", evtestBinary: "evtest" })).toThrow("不支持的遥控设备");
    expect(() => buildControlDeviceCommand("/dev/hidraw0", { cecBinary: "cec-ctl", evtestBinary: "evtest" })).toThrow("不支持的遥控设备");
    expect(() => buildControlDeviceCommand("/dev/lirc0", { cecBinary: "cec-ctl", evtestBinary: "evtest" })).toThrow("不支持的遥控设备");
  });
});
