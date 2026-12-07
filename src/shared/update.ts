export interface ReleaseUpdateInfo {
  checkedAt: string;
  currentVersion: string;
  downloadUrl?: string;
  latestVersion: string;
  notes?: string;
  publishedAt?: string;
  releaseName: string;
  releaseUrl: string;
  updateAvailable: boolean;
}

/** 只接受当前项目采用的三段式稳定版本，避免把分支名或预发布标签当作正式更新。 */
export function normalizeReleaseVersion(input: unknown): string | null {
  if (typeof input !== "string") {
    return null;
  }

  const match = input.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/i);
  if (!match) {
    return null;
  }

  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
}

/** 按数字段比较版本，返回值语义与 Array.sort 比较函数一致。 */
export function compareReleaseVersions(left: string, right: string): -1 | 0 | 1 {
  const normalizedLeft = normalizeReleaseVersion(left);
  const normalizedRight = normalizeReleaseVersion(right);
  if (!normalizedLeft || !normalizedRight) {
    throw new Error("无法比较无效版本号");
  }

  const leftParts = normalizedLeft.split(".").map(Number);
  const rightParts = normalizedRight.split(".").map(Number);
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] > rightParts[index]) return 1;
    if (leftParts[index] < rightParts[index]) return -1;
  }
  return 0;
}
