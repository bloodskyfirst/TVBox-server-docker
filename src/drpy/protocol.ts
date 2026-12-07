export const DRPY_OPERATIONS = ["home", "homeVod", "category", "detail", "play", "search", "action", "proxy"] as const;

export type DrpyOperation = (typeof DRPY_OPERATIONS)[number];

export interface DrpyExecuteRequest {
  args: unknown[];
  ext: string | Record<string, unknown>;
  operation: DrpyOperation;
  sourceKey: string;
}

export interface DrpyWorkerRequest extends DrpyExecuteRequest {
  localState?: Record<string, string>;
}

export interface DrpyWorkerResponse {
  localState?: Record<string, string>;
  result?: unknown;
  error?: string;
}

export interface DrpyServiceResponse {
  error?: string;
  result?: unknown;
}

export interface DrpyEgressRequest {
  options?: Record<string, unknown>;
  url: string;
}

export interface DrpyEgressResponse {
  code: number;
  content: string;
  headers: Record<string, string | string[]>;
}

export function isDrpyOperation(input: unknown): input is DrpyOperation {
  return typeof input === "string" && (DRPY_OPERATIONS as readonly string[]).includes(input);
}

export function drpyErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string" && error.message) {
    // vm.Context 内创建的 Error 不属于宿主 realm，不能只依赖 instanceof Error。
    return error.message;
  }
  return fallback;
}
