import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import QRCode from "qrcode";
import type {
  CloudDriveLoginChallenge,
  CloudDriveProvider,
  MediaItem,
  ResolvedPlay,
  SourceActionInteractionCommand,
  SourceActionResult
} from "../shared/media";
import { resolveAdditionalCloudDrive } from "./cloudDriveProviders";

export type { CloudDriveProvider } from "../shared/media";

export interface CloudDrivePayload {
  directUrl?: string;
  etag?: string;
  fileId: string;
  fileName?: string;
  fileToken: string;
  headers?: Record<string, string>;
  ownerId?: string;
  provider: CloudDriveProvider;
  s3KeyFlag?: string;
  shareId: string;
  sharePwd?: string;
  shareShortUrl?: string;
  shareToken: string;
  size?: number;
}

export interface CloudDriveResolver {
  executeAction(action: string, signal?: AbortSignal): Promise<SourceActionResult | undefined>;
  interactAction(sessionId: string, command: SourceActionInteractionCommand, signal?: AbortSignal): Promise<SourceActionResult | undefined>;
  listActions(sourceId: string): MediaItem[] | Promise<MediaItem[]>;
  resolve(input: unknown, signal?: AbortSignal): Promise<ResolvedPlay | undefined>;
}

export interface CloudDriveCredentials {
  account?: string;
  cookie?: string;
  deviceId?: string;
  passport?: string;
  password?: string;
  refreshToken?: string;
  token?: string;
  userId?: string;
}

interface StoredCredentials {
  providers?: Partial<
    Record<
      CloudDriveProvider,
      {
        /** 兼容早期只保存 cookie 的格式。 */
        cookie?: string;
        credentials?: CloudDriveCredentials;
        updatedAt: string;
      }
    >
  >;
}

interface QrLoginSession {
  createdAt: number;
  kind: "qr";
  loginCookies: string[];
  provider: "quark" | "uc";
  qrContent: string;
  qrDataUrl: string;
  token: string;
}

interface CredentialLoginSession {
  createdAt: number;
  kind: "credential";
  provider: Exclude<CloudDriveProvider, "quark" | "uc">;
}

type CloudDriveLoginSession = CredentialLoginSession | QrLoginSession;

interface UcFamilyDefinition {
  accountInfoUrl: string;
  apiBaseUrl: string;
  clientId: string;
  loginApiUrl: string;
  loginQrPrefix: string;
  name: string;
  origin: string;
  provider: "quark" | "uc";
  referer: string;
  requestQuery: string;
  ticketApiUrl: string;
}

interface CloudDriveServiceOptions {
  credentialFile: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const LOGIN_ACTION_PREFIX = "baotvbox-cloud-login:";
const LOGIN_SESSION_PREFIX = "cloud_";
const LOGIN_SESSION_TTL_MS = 10 * 60_000;
const TEMPORARY_FOLDER_TTL_MS = 12 * 60 * 60_000;
const API_RESPONSE_LIMIT = 2 * 1024 * 1024;
const QR_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "Content-Type": "application/x-www-form-urlencoded",
  "User-Agent": "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36"
};

const UC_FAMILY: Record<"quark" | "uc", UcFamilyDefinition> = {
  quark: {
    accountInfoUrl: "https://pan.quark.cn/account/info",
    apiBaseUrl: "https://drive.quark.cn/1/clouddrive",
    clientId: "532",
    loginApiUrl: "https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin",
    loginQrPrefix: "https://su.quark.cn/4_eMHBJ",
    name: "夸克",
    origin: "https://pan.quark.cn",
    provider: "quark",
    referer: "https://pan.quark.cn/",
    requestQuery: "pr=ucpro&fr=pc",
    ticketApiUrl: "https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken"
  },
  uc: {
    accountInfoUrl: "https://drive.uc.cn/account/info",
    apiBaseUrl: "https://pc-api.uc.cn/1/clouddrive",
    clientId: "381",
    loginApiUrl: "https://api.open.uc.cn/cas/ajax/getTokenForQrcodeLogin",
    loginQrPrefix: "https://su.uc.cn/1_n0ZCv",
    name: "UC",
    origin: "https://drive.uc.cn",
    provider: "uc",
    referer: "https://drive.uc.cn/",
    requestQuery: "pr=UCBrowser&fr=pc",
    ticketApiUrl: "https://api.open.uc.cn/cas/ajax/getServiceTicketByQrcodeToken"
  }
};

const PROVIDER_NAMES: Record<CloudDriveProvider, string> = {
  ali: "阿里云盘",
  baidu: "百度网盘",
  mobile: "中国移动云盘",
  pan123: "123云盘",
  quark: "夸克",
  tianyi: "天翼云盘",
  uc: "UC",
  xunlei: "迅雷云盘"
};

const CREDENTIAL_INPUTS: Record<Exclude<CloudDriveProvider, "quark" | "uc">, { label: string; placeholder: string; subtitle: string }> = {
  ali: {
    label: "阿里云盘 Refresh Token",
    placeholder: '粘贴 refresh token，或输入 {"refreshToken":"..."}',
    subtitle: "用于账号转存并取得播放地址"
  },
  baidu: {
    label: "百度网盘 Cookie",
    placeholder: "粘贴包含 BDUSS 的完整 Cookie",
    subtitle: "用于转存嘟嘟盘等百度网盘线路"
  },
  mobile: {
    label: "中国移动云盘凭证",
    placeholder: '可选：输入 Cookie，或 {"cookie":"...","account":"..."}',
    subtitle: "公开分享播放通常无需填写"
  },
  pan123: {
    label: "123云盘凭证",
    placeholder: '输入 {"token":"..."}，或 {"passport":"...","password":"..."}',
    subtitle: "用于取得 123 云盘下载地址"
  },
  tianyi: {
    label: "天翼云盘 Cookie",
    placeholder: "可选：粘贴天翼云盘 Cookie",
    subtitle: "部分公开分享无需登录，受限线路需要 Cookie"
  },
  xunlei: {
    label: "迅雷云盘凭证",
    placeholder: '可选：输入 {"userId":"..."}',
    subtitle: "公开分享播放通常无需填写"
  }
};

export class CloudDriveLoginRequiredError extends Error {
  readonly challenge: CloudDriveLoginChallenge;

  constructor(provider: CloudDriveProvider) {
    const providerName = PROVIDER_NAMES[provider];
    const displayName = providerName.endsWith("网盘") ? providerName : `${providerName}网盘`;
    super(`需要先登录${displayName}。`);
    this.name = "CloudDriveLoginRequiredError";
    this.challenge = {
      action: `${LOGIN_ACTION_PREFIX}${provider}`,
      mode: provider === "quark" || provider === "uc" ? "qr" : "credential",
      provider,
      providerName
    };
  }
}

/** 以结构校验代替 instanceof，兼容路由测试替身及跨模块错误包装。 */
export function readCloudDriveLoginChallenge(error: unknown): CloudDriveLoginChallenge | undefined {
  if (!error || typeof error !== "object") return undefined;
  const challenge = recordValue((error as { challenge?: unknown }).challenge);
  const provider = stringValue(challenge?.provider) as CloudDriveProvider;
  const mode = stringValue(challenge?.mode);
  const action = stringValue(challenge?.action);
  const providerName = stringValue(challenge?.providerName);
  if (!(provider in PROVIDER_NAMES) || (mode !== "credential" && mode !== "qr") || action !== `${LOGIN_ACTION_PREFIX}${provider}` || !providerName) {
    return undefined;
  }
  return { action, mode, provider, providerName };
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function stringValue(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function numberValue(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(stringValue(value));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function safeHttpUrl(value: unknown): string | undefined {
  const text = stringValue(value);
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function safeHeaders(value: unknown): Record<string, string> | undefined {
  const input = recordValue(value);
  if (!input) return undefined;
  const headers: Record<string, string> = {};
  for (const [key, raw] of Object.entries(input)) {
    const name = key.trim();
    const content = stringValue(raw);
    if (!name || !content || name.length > 128 || content.length > 8_192 || /[\r\n]/.test(name + content)) continue;
    headers[name] = content;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function parseJsonValue(input: unknown): unknown {
  if (typeof input !== "string") return input;
  const text = input.trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return input;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return input;
  }
}

/** 只识别字段组合足够明确的网盘负载，避免把普通 TVBox JSON 误送到账号接口。 */
function parseCloudDrivePayloadAtDepth(input: unknown, depth: number): CloudDrivePayload | undefined {
  if (depth > 2) return undefined;
  const parsed = parseJsonValue(input);
  if (Array.isArray(parsed)) {
    for (const candidate of parsed) {
      const payload = parseCloudDrivePayloadAtDepth(candidate, depth + 1);
      if (payload) return payload;
    }
    return undefined;
  }
  const value = recordValue(parsed);
  if (!value) return undefined;
  const flag = stringValue(value.flag ?? value.provider ?? value.drive_type ?? value.driveType ?? value.vod_play_from).toLocaleLowerCase();
  const directUrl = safeHttpUrl(value.url ?? value.download_url ?? value.downloadUrl ?? value.play_url ?? value.playUrl ?? value.dlink);
  const headers = safeHeaders(value.headers ?? value.header);

  const quarkLike = stringValue(value.sId) && stringValue(value.fid) && stringValue(value.share_fid_token);
  if (quarkLike) {
    const provider: "quark" | "uc" = /(?:^|[^a-z])uc(?:盘|drive|$)/i.test(flag) ? "uc" : "quark";
    return {
      fileId: stringValue(value.fid),
      fileToken: stringValue(value.share_fid_token),
      ...(directUrl ? { directUrl } : {}),
      ...(headers ? { headers } : {}),
      provider,
      shareId: stringValue(value.sId),
      shareToken: stringValue(value.sToken)
    };
  }

  if (stringValue(value.share_id) && stringValue(value.fs_id) && (flag.includes("百度") || flag.includes("嘟嘟"))) {
    return {
      ...(directUrl ? { directUrl } : {}),
      fileId: stringValue(value.fs_id),
      fileName: stringValue(value.file_name ?? value.fileName ?? value.filename),
      fileToken: "",
      ...(headers ? { headers } : {}),
      ownerId: stringValue(value.from ?? value.uk ?? value.share_uk),
      provider: "baidu",
      shareId: stringValue(value.share_id),
      sharePwd: stringValue(value.share_pwd ?? value.sharePwd ?? value.pwd),
      shareShortUrl: stringValue(value.surl),
      shareToken: stringValue(value.seKey)
    };
  }

  const providerByFlag: Array<[RegExp, CloudDriveProvider]> = [
    [/(?:阿里|alipan|aliyun)/i, "ali"],
    [/(?:123盘|123pan)/i, "pan123"],
    [/(?:天翼|189云盘)/i, "tianyi"],
    [/(?:移动云盘|139云盘)/i, "mobile"],
    [/(?:迅雷|xunlei)/i, "xunlei"]
  ];
  const matched = providerByFlag.find(([pattern]) => pattern.test(flag));
  if (!matched) {
    // 部分 JAR 会把 playerContent 结果再包一层 data/result/url/playUrl；只检查有限的已知字段，
    // 不递归遍历任意第三方对象，避免误判和异常超深结构。
    for (const candidate of [value.data, value.result, value.url, value.playUrl, value.play_url]) {
      const nested = parseCloudDrivePayloadAtDepth(candidate, depth + 1);
      if (nested) return nested;
    }
    return undefined;
  }
  return {
    ...(directUrl ? { directUrl } : {}),
    etag: stringValue(value.Etag ?? value.etag),
    fileId: stringValue(value.file_id ?? value.fileId ?? value.FileId ?? value.fid ?? value.contentId),
    fileName: stringValue(value.file_name ?? value.fileName ?? value.FileName ?? value.filename),
    fileToken: stringValue(value.file_token ?? value.fileToken),
    ...(headers ? { headers } : {}),
    ownerId: stringValue(value.from ?? value.uk ?? value.share_uk),
    provider: matched[1],
    s3KeyFlag: stringValue(value.S3KeyFlag ?? value.s3KeyFlag),
    shareId: stringValue(value.share_id ?? value.shareId ?? value.ShareKey ?? value.sId ?? value.linkID),
    sharePwd: stringValue(value.share_pwd ?? value.sharePwd ?? value.SharePwd ?? value.pass_code ?? value.pwd),
    shareToken: stringValue(value.share_token ?? value.shareToken ?? value.sToken ?? value.pass_code_token ?? value.seKey),
    size: numberValue(value.Size ?? value.size)
  };
}

export function parseCloudDrivePayload(input: unknown): CloudDrivePayload | undefined {
  return parseCloudDrivePayloadAtDepth(input, 0);
}

function splitSetCookieHeader(headers: Headers): string[] {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === "function") return getSetCookie.call(headers);
  const combined = headers.get("set-cookie");
  if (!combined) return [];
  return combined.split(/,(?=\s*[^;,=\s]+=[^;,]*)/);
}

function mergeCookies(...groups: string[][]): string {
  const values = new Map<string, string>();
  for (const raw of groups.flat()) {
    const pair = raw.split(";", 1)[0]?.trim();
    const separator = pair?.indexOf("=") ?? -1;
    if (!pair || separator <= 0) continue;
    values.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
  return [...values.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
}

function formBody(input: Record<string, string>): URLSearchParams {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) body.set(key, value);
  return body;
}

async function readResponseJson(response: Response, operation: string): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (Buffer.byteLength(text) > API_RESPONSE_LIMIT) throw new Error(`${operation}响应过大。`);
  if (!response.ok) throw new Error(`${operation}失败，HTTP ${response.status}。`);
  try {
    const value = JSON.parse(text) as unknown;
    const record = recordValue(value);
    if (!record) throw new Error();
    return record;
  } catch {
    throw new Error(`${operation}返回格式无效。`);
  }
}

function nestedRecord(value: unknown, ...path: string[]): Record<string, unknown> | undefined {
  let current: unknown = value;
  for (const key of path) current = recordValue(current)?.[key];
  return recordValue(current);
}

function nestedArray(value: unknown, ...path: string[]): unknown[] {
  let current: unknown = value;
  for (const key of path) current = recordValue(current)?.[key];
  return Array.isArray(current) ? current : [];
}

class CloudDriveCredentialStore {
  constructor(private readonly filePath: string) {}

  async read(provider: CloudDriveProvider): Promise<CloudDriveCredentials> {
    try {
      const value = JSON.parse(await readFile(this.filePath, "utf8")) as StoredCredentials;
      const stored = value.providers?.[provider];
      if (!stored) return {};
      if (stored.credentials) return stored.credentials;
      return stored.cookie?.trim() ? { cookie: stored.cookie.trim() } : {};
    } catch {
      return {};
    }
  }

  async write(provider: CloudDriveProvider, credentials: CloudDriveCredentials): Promise<void> {
    let current: StoredCredentials = {};
    try {
      current = JSON.parse(await readFile(this.filePath, "utf8")) as StoredCredentials;
    } catch {
      // 首次登录或旧文件损坏时从空配置开始；凭证不会写入普通应用设置。
    }
    const next: StoredCredentials = {
      ...current,
      providers: {
        ...current.providers,
        [provider]: { credentials, updatedAt: new Date().toISOString() }
      }
    };
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(next), { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, this.filePath);
  }
}

export class DefaultCloudDriveService implements CloudDriveResolver {
  private readonly credentialStore: CloudDriveCredentialStore;
  private readonly fetchImpl: typeof fetch;
  private readonly loginSessions = new Map<string, CloudDriveLoginSession>();
  private readonly now: () => number;

  constructor(options: CloudDriveServiceOptions) {
    this.credentialStore = new CloudDriveCredentialStore(options.credentialFile);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async listActions(sourceId: string): Promise<MediaItem[]> {
    const providers: CloudDriveProvider[] = ["quark", "uc", "baidu", "ali", "pan123", "tianyi", "mobile", "xunlei"];
    const credentials = await Promise.all(providers.map((provider) => this.credentialStore.read(provider)));
    return providers.map((provider, index) => {
      const configured = Object.values(credentials[index]).some((value) => Boolean(value?.trim()));
      const qrLogin = provider === "quark" || provider === "uc";
      return {
        action: `${LOGIN_ACTION_PREFIX}${provider}`,
        id: `${LOGIN_ACTION_PREFIX}${provider}`,
        sourceId,
        title: configured
          ? qrLogin
            ? `${UC_FAMILY[provider].name}已登录（重新登录）`
            : `${PROVIDER_NAMES[provider]}已配置（重新配置）`
          : qrLogin
            ? `${UC_FAMILY[provider].name}扫码登录`
            : `配置${PROVIDER_NAMES[provider]}凭证`,
        subtitle: configured
          ? qrLogin
            ? "播放凭证已保存；选择后可重新扫码切换账号"
            : "播放凭证已保存；选择后可重新配置"
          : qrLogin
            ? "用于网盘转存并取得播放地址"
            : CREDENTIAL_INPUTS[provider].subtitle,
        tags: ["BaoTvBox", "网盘登录", ...(configured ? ["已登录"] : [])]
      };
    });
  }

  async executeAction(action: string, signal?: AbortSignal): Promise<SourceActionResult | undefined> {
    if (!action.startsWith(LOGIN_ACTION_PREFIX)) return undefined;
    const provider = action.slice(LOGIN_ACTION_PREFIX.length) as CloudDriveProvider;
    if (!(provider in PROVIDER_NAMES)) throw new Error("当前网盘登录方式不受支持。");
    return provider === "quark" || provider === "uc" ? this.startQrLogin(provider, signal) : this.startCredentialLogin(provider);
  }

  async interactAction(sessionId: string, command: SourceActionInteractionCommand, signal?: AbortSignal): Promise<SourceActionResult | undefined> {
    if (!sessionId.startsWith(LOGIN_SESSION_PREFIX)) return undefined;
    const session = this.loginSessions.get(sessionId);
    if (!session || this.now() - session.createdAt > LOGIN_SESSION_TTL_MS) {
      this.loginSessions.delete(sessionId);
      throw new Error("网盘登录会话已过期，请重新打开对应配置。");
    }
    if (session.kind === "credential") {
      if (command.type !== "text") {
        return {
          interaction: this.credentialInteraction(sessionId, session.provider),
          message: `请输入${CREDENTIAL_INPUTS[session.provider].label}。`
        };
      }
      const credentials = this.parseCredentialText(session.provider, command.text);
      await this.credentialStore.write(session.provider, credentials);
      this.loginSessions.delete(sessionId);
      return { message: `${PROVIDER_NAMES[session.provider]}凭证已安全保存。` };
    }
    const status = await this.pollQrLogin(session, signal);
    if (status === "confirmed") {
      this.loginSessions.delete(sessionId);
      return { message: `${UC_FAMILY[session.provider].name}登录成功，已安全保存播放凭证。` };
    }
    if (status === "expired") {
      this.loginSessions.delete(sessionId);
      throw new Error("网盘登录二维码已过期，请重新打开扫码登录。");
    }
    return {
      interaction: this.loginInteraction(sessionId, session),
      message: status === "scanned" ? "已扫码，请在手机上确认登录。" : `请使用${UC_FAMILY[session.provider].name} App 扫码登录。`
    };
  }

  async resolve(input: unknown, signal?: AbortSignal): Promise<ResolvedPlay | undefined> {
    const payload = parseCloudDrivePayload(input);
    if (!payload) return undefined;
    if (payload.directUrl) {
      return {
        ...(payload.headers ? { headers: payload.headers } : {}),
        parse: 0,
        url: payload.directUrl
      };
    }
    const credentials = await this.credentialStore.read(payload.provider);
    if (this.requiresCredentials(payload.provider, credentials)) {
      throw new CloudDriveLoginRequiredError(payload.provider);
    }
    if (payload.provider !== "quark" && payload.provider !== "uc") {
      return resolveAdditionalCloudDrive({
        credentials,
        fetchImpl: this.fetchImpl,
        onCredentialsUpdated: (next) => this.credentialStore.write(payload.provider, next),
        payload,
        signal
      });
    }
    if (!payload.shareId || !payload.fileId || !payload.fileToken) {
      throw new Error(`${this.providerName(payload.provider)}网盘返回的分享文件参数不完整。`);
    }
    const cookie = credentials.cookie ?? "";
    return this.resolveUcFamily(payload, cookie, signal);
  }

  /**
   * 公开分享可直接解析的网盘不能被预先要求登录；这里只拦截已确认必须依赖账号凭证的提供方。
   * 天翼、移动和迅雷仍先走公开分享接口，只有提供方返回明确鉴权错误时才由对应解析器报错。
   */
  private requiresCredentials(provider: CloudDriveProvider, credentials: CloudDriveCredentials): boolean {
    if (provider === "quark" || provider === "uc" || provider === "baidu") return !credentials.cookie;
    if (provider === "ali") return !(credentials.refreshToken || credentials.token);
    if (provider === "pan123") return !(credentials.token || (credentials.passport && credentials.password));
    return false;
  }

  private providerName(provider: CloudDriveProvider): string {
    return PROVIDER_NAMES[provider];
  }

  private loginInteraction(sessionId: string, session: QrLoginSession): NonNullable<SourceActionResult["interaction"]> {
    return {
      imageDataUrl: session.qrDataUrl,
      kind: "qr",
      sessionId,
      viewportHeight: 400,
      viewportWidth: 400
    };
  }

  private credentialInteraction(sessionId: string, provider: Exclude<CloudDriveProvider, "quark" | "uc">): NonNullable<SourceActionResult["interaction"]> {
    const input = CREDENTIAL_INPUTS[provider];
    return {
      inputLabel: input.label,
      inputPlaceholder: input.placeholder,
      inputSecret: true,
      kind: "credential",
      sessionId,
      viewportHeight: 0,
      viewportWidth: 0
    };
  }

  private startCredentialLogin(provider: Exclude<CloudDriveProvider, "quark" | "uc">): SourceActionResult {
    const sessionId = `${LOGIN_SESSION_PREFIX}credential_${randomUUID().replaceAll("-", "")}`;
    this.loginSessions.set(sessionId, { createdAt: this.now(), kind: "credential", provider });
    return {
      interaction: this.credentialInteraction(sessionId, provider),
      message: `${CREDENTIAL_INPUTS[provider].subtitle}。凭证只保存在 BaoTvBox 独立数据文件中。`
    };
  }

  private parseCredentialText(provider: Exclude<CloudDriveProvider, "quark" | "uc">, input: string): CloudDriveCredentials {
    const text = input.trim();
    if (!text || text.length > 16_384 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
      throw new Error("网盘凭证为空、过长或包含非法控制字符。");
    }
    if (text.startsWith("{")) {
      try {
        const parsed = recordValue(JSON.parse(text) as unknown);
        if (!parsed) throw new Error();
        const allowedKeys = ["account", "cookie", "deviceId", "passport", "password", "refreshToken", "token", "userId"] as const;
        const credentials: CloudDriveCredentials = {};
        for (const key of allowedKeys) {
          const value = stringValue(parsed[key]);
          if (value) credentials[key] = value;
        }
        if (Object.keys(credentials).length === 0) throw new Error();
        return credentials;
      } catch {
        throw new Error("网盘凭证 JSON 格式无效，或没有可识别字段。");
      }
    }
    if (provider === "ali") return { refreshToken: text };
    if (provider === "pan123") return { token: text };
    if (provider === "xunlei") return { userId: text };
    return { cookie: text };
  }

  private async startQrLogin(provider: "quark" | "uc", signal?: AbortSignal): Promise<SourceActionResult> {
    const definition = UC_FAMILY[provider];
    const requestId = randomUUID();
    const response = await this.fetchImpl(definition.loginApiUrl, {
      body: formBody({ client_id: definition.clientId, request_id: requestId, v: "1.2" }),
      headers: QR_HEADERS,
      method: "POST",
      ...(signal ? { signal } : {})
    });
    const body = await readResponseJson(response, `${definition.name}登录二维码`);
    const token = stringValue(nestedRecord(body, "data", "members")?.token);
    if (!token) throw new Error(`${definition.name}登录二维码接口未返回 token。`);
    const qrContent =
      provider === "quark"
        ? `${definition.loginQrPrefix}?token=${encodeURIComponent(token)}&client_id=${definition.clientId}&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400`
        : `${definition.loginQrPrefix}?token=${encodeURIComponent(token)}&client_id=${definition.clientId}&uc_param_str=&uc_biz_str=S%3Acustom%7CC%3Atitlebar_fix`;
    const sessionId = `${LOGIN_SESSION_PREFIX}${randomUUID().replaceAll("-", "")}`;
    const session: QrLoginSession = {
      createdAt: this.now(),
      kind: "qr",
      // 部分 CAS 节点会将二维码 token 与响应 Cookie 关联；保留 Cookie 兼容这些节点，
      // 同时仍使用 token 与动态 request_id 完成标准扫码状态查询。
      loginCookies: splitSetCookieHeader(response.headers),
      provider,
      qrContent,
      qrDataUrl: await QRCode.toDataURL(qrContent, { errorCorrectionLevel: "M", margin: 1, width: 400 }),
      token
    };
    this.loginSessions.set(sessionId, session);
    return {
      interaction: this.loginInteraction(sessionId, session),
      message: `请使用${definition.name} App 扫码登录；扫码后页面会自动确认。`
    };
  }

  private async pollQrLogin(session: QrLoginSession, signal?: AbortSignal): Promise<"confirmed" | "expired" | "new" | "scanned"> {
    const definition = UC_FAMILY[session.provider];
    const loginCookie = mergeCookies(session.loginCookies);
    // 夸克和 UC 的扫码状态接口要求每次查询使用新的 request_id，
    // 不能复用获取二维码 token 时的请求 ID。
    const requestId = randomUUID();
    const url = new URL(definition.ticketApiUrl);
    if (session.provider === "quark") {
      url.searchParams.set("request_id", requestId);
      url.searchParams.set("client_id", definition.clientId);
      url.searchParams.set("v", "1.2");
      url.searchParams.set("token", session.token);
    }
    const response = await this.fetchImpl(url, {
      ...(session.provider === "uc"
        ? {
            body: formBody({ client_id: definition.clientId, request_id: requestId, token: session.token, v: "1.2" }),
            method: "POST"
          }
        : {}),
      headers: { ...QR_HEADERS, ...(loginCookie ? { Cookie: loginCookie } : {}) },
      ...(signal ? { signal } : {})
    });
    const body = await readResponseJson(response, `${definition.name}扫码状态`);
    // 夸克成功响应的状态位于顶层，票据位于 data.members；
    // 同时保留旧版 UC/第三方代理可能返回的嵌套结构。
    const serviceTicket = stringValue(nestedRecord(body, "data", "members")?.service_ticket ?? nestedRecord(body, "data", "data", "members")?.service_ticket);
    if (serviceTicket) {
      return this.completeQrLogin(session, definition, serviceTicket, loginCookie, signal);
    }
    const status = Number(body.status ?? recordValue(body.data)?.status);
    if (status === 50004002) return "expired";
    if (status !== 2000000) return status === 2000001 ? "scanned" : "new";
    if (!serviceTicket) throw new Error(`${definition.name}扫码成功但未返回登录票据。`);
    return this.completeQrLogin(session, definition, serviceTicket, loginCookie, signal);
  }

  private async completeQrLogin(
    session: QrLoginSession,
    definition: UcFamilyDefinition,
    serviceTicket: string,
    loginCookie: string,
    signal?: AbortSignal
  ): Promise<"confirmed"> {
    const accountUrl = new URL(definition.accountInfoUrl);
    accountUrl.searchParams.set("st", serviceTicket);
    if (session.provider === "quark") accountUrl.searchParams.set("lw", "scan");
    const accountResponse = await this.fetchImpl(accountUrl, {
      headers: { ...QR_HEADERS, ...(loginCookie ? { Cookie: loginCookie } : {}) },
      redirect: "manual",
      ...(signal ? { signal } : {})
    });
    const initialCookies = splitSetCookieHeader(accountResponse.headers);
    let cookie = mergeCookies(initialCookies);
    if (!cookie) throw new Error(`${definition.name}登录成功但未取得 Cookie。`);

    const selfUrl = `${definition.apiBaseUrl}/file/sort?${definition.requestQuery}&pdir_fid=0&_page=1&_size=1&_fetch_total=1`;
    const selfResponse = await this.fetchImpl(selfUrl, {
      headers: { ...QR_HEADERS, Cookie: cookie, Origin: definition.origin, Referer: definition.referer },
      ...(signal ? { signal } : {})
    });
    if (!selfResponse.ok) throw new Error(`${definition.name}登录状态校验失败，HTTP ${selfResponse.status}。`);
    cookie = mergeCookies(initialCookies, splitSetCookieHeader(selfResponse.headers));
    await this.credentialStore.write(session.provider, { cookie });
    return "confirmed";
  }

  private async resolveUcFamily(payload: CloudDrivePayload, cookie: string, signal?: AbortSignal): Promise<ResolvedPlay> {
    const definition = UC_FAMILY[payload.provider as "quark" | "uc"];
    const headers = {
      Accept: "application/json, text/plain, */*",
      Cookie: cookie,
      Origin: definition.origin,
      Referer: definition.referer,
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36"
    };
    const api = async (path: string, body?: unknown): Promise<Record<string, unknown>> => {
      const response = await this.fetchImpl(`${definition.apiBaseUrl}/${path}`, {
        ...(body === undefined ? {} : { body: JSON.stringify(body), method: "POST" }),
        headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(signal ? { signal } : {})
      });
      return readResponseJson(response, `${definition.name}网盘`);
    };

    // 每次使用唯一目录，后续清理只处理本次创建的目录，绝不清空用户已有同名目录。
    const folderName = `BaoTvBox-${randomUUID().slice(0, 8)}`;
    const created = await api(`file?${definition.requestQuery}`, {
      dir_init_lock: false,
      dir_path: "",
      file_name: folderName,
      pdir_fid: "0"
    });
    const folderId = stringValue(recordValue(created.data)?.fid);
    if (!folderId) throw new Error(`${definition.name}网盘临时目录创建失败。`);

    const saved = await api(`share/sharepage/save?${definition.requestQuery}`, {
      fid_list: [payload.fileId],
      fid_token_list: [payload.fileToken],
      pdir_fid: "0",
      pwd_id: payload.shareId,
      scene: "link",
      stoken: payload.shareToken,
      to_pdir_fid: folderId
    });
    const savedData = recordValue(saved.data);
    let savedFileId = stringValue(nestedArray(savedData?.task_resp, "data", "save_as", "save_as_top_fids")[0]);
    const taskId = stringValue(savedData?.task_id);
    for (let retry = 0; !savedFileId && taskId && retry < 8; retry += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const task = await api(`task?${definition.requestQuery}&task_id=${encodeURIComponent(taskId)}&retry_index=${retry}`);
      savedFileId = stringValue(nestedArray(task.data, "save_as", "save_as_top_fids")[0]);
    }
    if (!savedFileId) throw new Error(`${definition.name}网盘转存任务未在预期时间内完成。`);

    let downloadUrl = "";
    if (payload.provider === "uc") {
      const downloaded = await api(`file/download?${definition.requestQuery}`, { fids: [savedFileId] });
      downloadUrl = stringValue(recordValue(Array.isArray(downloaded.data) ? downloaded.data[0] : undefined)?.download_url);
    } else {
      downloadUrl = await this.resolveQuarkDownload(savedFileId, headers, signal);
    }
    if (!/^https?:\/\//i.test(downloadUrl)) throw new Error(`${definition.name}网盘未返回可播放地址。`);

    this.scheduleFolderCleanup(definition, folderId, headers);
    return {
      headers: { Cookie: cookie, Referer: definition.referer, "User-Agent": headers["User-Agent"] },
      parse: 0,
      url: downloadUrl
    };
  }

  private scheduleFolderCleanup(definition: UcFamilyDefinition, folderId: string, headers: Record<string, string>): void {
    const timer = setTimeout(() => {
      // 只回收本次由 BaoTvBox 创建并持有明确 fid 的唯一目录；失败不会影响已返回的播放地址，
      // 也绝不按目录名称扫描或删除用户原有文件。
      void this.fetchImpl(`${definition.apiBaseUrl}/file/delete?${definition.requestQuery}`, {
        body: JSON.stringify({ action_type: 2, exclude_fids: [], filelist: [folderId] }),
        headers: { ...headers, "Content-Type": "application/json" },
        method: "POST"
      }).catch(() => undefined);
    }, TEMPORARY_FOLDER_TTL_MS);
    timer.unref?.();
  }

  private async resolveQuarkDownload(savedFileId: string, headers: Record<string, string>, signal?: AbortSignal): Promise<string> {
    const query = "pr=ucpro&fr=pc";
    const downloadUrl = `https://drive-pc.quark.cn/1/clouddrive/file/download?${query}`;
    const quarkPcHeaders = {
      ...headers,
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.23.2 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 Channel/pckk_other_ch"
    };
    const post = async (url: string, body: unknown, operation: string): Promise<Record<string, unknown>> => {
      const response = await this.fetchImpl(url, {
        body: JSON.stringify(body),
        headers: { ...quarkPcHeaders, "Content-Type": "application/json" },
        method: "POST",
        ...(signal ? { signal } : {})
      });
      return readResponseJson(response, operation);
    };

    // 文件已经转存到用户自己的临时目录时，可以直接取得原画地址。
    // 优先走此路径，避免旧版固定聊天会话失效后返回 HTTP 400，也不会向夸克聊天写入消息。
    const directResponse = await this.fetchImpl(downloadUrl, {
      body: JSON.stringify({ fids: [savedFileId] }),
      headers: { ...quarkPcHeaders, "Content-Type": "application/json" },
      method: "POST",
      ...(signal ? { signal } : {})
    });
    if (directResponse.ok) {
      const direct = await readResponseJson(directResponse, "夸克原画地址");
      const directUrl = stringValue(recordValue(Array.isArray(direct.data) ? direct.data[0] : undefined)?.download_url);
      if (directUrl) return directUrl;
    }

    // 少数账号或文件需要下载令牌。使用动态会话参数获取令牌，不复用已经失效的固定聊天会话。
    const epochSeconds = String(Math.floor(this.now() / 1_000));
    const tokenResponse = await post(
      "https://drive-social-api.quark.cn/1/clouddrive/chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc&sys=darwin&ve=3.19",
      {
        conversation_id: `300000${epochSeconds}`,
        conversation_type: 3,
        msg_id: `${epochSeconds}000`
      },
      "夸克动态下载令牌"
    );
    const token = stringValue(recordValue(tokenResponse.data)?.token);
    if (!token) throw new Error("夸克网盘未返回动态下载令牌。");
    const downloaded = await post(
      downloadUrl,
      {
        fids: [savedFileId],
        speedup_session: "",
        token
      },
      "夸克原画地址"
    );
    return stringValue(recordValue(Array.isArray(downloaded.data) ? downloaded.data[0] : undefined)?.download_url);
  }
}
