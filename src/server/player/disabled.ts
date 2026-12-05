import type { PlayerStatus } from "../../shared/media";
import type { PlayerController } from "../playbackRuntime";

/**
 * 纯 API 网关架构下的退役播放器占位实现。
 * 视频解码已下沉到客户端（LG webOS 电视自带播放器 / 浏览器 hls.js），
 * 服务端不再运行 mpv 本地播放进程。所有控制入口保持可用且幂等：
 * 状态恒为“未运行”，暂停/继续/跳转/音量/停止均为无副作用空操作，
 * 旧客户端轮询这些接口时不会收到错误。
 */
export class DisabledPlayer implements PlayerController {
  async getStatus(): Promise<PlayerStatus> {
    return {
      durationSeconds: 0,
      paused: false,
      positionSeconds: 0,
      running: false,
      url: ""
    };
  }

  async pause(): Promise<void> {}

  async play(): Promise<void> {
    // 服务端播放已退役；调用方应改用浏览器内播放或 T4 客户端直连播放。
    throw new Error("服务端本地播放已退役，请使用客户端播放（浏览器页面播放或 LG 电视 T4 接口）");
  }

  async resume(): Promise<void> {}

  async seek(): Promise<void> {}

  async setVolume(): Promise<void> {}

  async stop(): Promise<void> {}

  isRunning(): boolean {
    return false;
  }
}
