/**
 * 遥控器按键常量。纯 API 网关架构下服务端不再有遥控事件队列，
 * 这些按键只供控制台前端做本地键盘/遥控导航映射。
 */
export const REMOTE_CONTROL_KEYS = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Enter",
  "Escape",
  "Home",
  "GoHome",
  "GoLive",
  "GoHistory",
  "GoSettings",
  "EpisodeSelector",
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "ContextMenu",
  "Menu",
  "MediaFastForward",
  "MediaPlayPause",
  "MediaRewind",
  "MediaTrackNext",
  "MediaTrackPrevious",
  "VolumeUp",
  "VolumeDown"
] as const;

export type RemoteControlKey = (typeof REMOTE_CONTROL_KEYS)[number];