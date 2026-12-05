export type SystemLogLevel = "debug" | "error" | "info" | "warn";

// 系统诊断页展示的轻量运行日志，只保留排障需要的请求摘要，不落完整请求体。
export interface SystemLogEntry {
  createdAt: string;
  durationMs?: number;
  id: number;
  level: SystemLogLevel;
  message: string;
  method?: string;
  path?: string;
  statusCode?: number;
}
