import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { ResolvedPlay } from "../shared/media";
import type { CloudDriveCredentials, CloudDrivePayload } from "./cloudDriveService";

interface ResolveCloudDriveProviderOptions {
  credentials: CloudDriveCredentials;
  fetchImpl: typeof fetch;
  onCredentialsUpdated?(credentials: CloudDriveCredentials): Promise<void>;
  payload: CloudDrivePayload;
  signal?: AbortSignal;
}

const RESPONSE_LIMIT = 2 * 1024 * 1024;
const TEMPORARY_FOLDER_TTL_MS = 12 * 60 * 60_000;
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";
// 百度 d.pcs 下载地址会校验客户端标识。浏览器 UA 和网盘桌面客户端 UA 均可能命中
// 31329（illeage dlna），而网页端下载链路使用 pan.baidu.com 标识可以正常读取媒体字节。
const BAIDU_DOWNLOAD_USER_AGENT = "pan.baidu.com";

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function stringValue(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function httpUrl(value: unknown): string {
  const text = stringValue(value);
  if (!text) return "";
  try {
    const parsed = new URL(text);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

async function readText(response: Response, operation: string): Promise<string> {
  const text = await response.text();
  if (Buffer.byteLength(text) > RESPONSE_LIMIT) throw new Error(`${operation}响应过大。`);
  if (!response.ok) throw new Error(`${operation}失败，HTTP ${response.status}。`);
  return text;
}

async function readJson(response: Response, operation: string): Promise<Record<string, unknown>> {
  const text = await readText(response, operation);
  try {
    const parsed = recordValue(JSON.parse(text) as unknown);
    if (!parsed) throw new Error();
    return parsed;
  } catch {
    throw new Error(`${operation}返回格式无效。`);
  }
}

async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  body: unknown,
  operation: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  return readJson(
    await fetchImpl(url, {
      body: JSON.stringify(body),
      headers: { Accept: "application/json", "Content-Type": "application/json", ...headers },
      method: "POST",
      ...(signal ? { signal } : {})
    }),
    operation
  );
}

function playable(url: string, headers?: Record<string, string>): ResolvedPlay {
  if (!httpUrl(url)) throw new Error("网盘未返回可播放地址。");
  return {
    ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
    parse: 0,
    url
  };
}

function scheduleRequest(callback: () => Promise<unknown>): void {
  const timer = setTimeout(() => {
    void callback().catch(() => undefined);
  }, TEMPORARY_FOLDER_TTL_MS);
  timer.unref?.();
}

async function resolveAli(options: ResolveCloudDriveProviderOptions): Promise<ResolvedPlay> {
  const refreshToken = options.credentials.refreshToken || options.credentials.token;
  if (!refreshToken) throw new Error("需要先配置阿里云盘 refresh token。");
  if (!options.payload.shareId || !options.payload.fileId) throw new Error("阿里云盘返回的分享文件参数不完整。");

  const login = await postJson(
    options.fetchImpl,
    "https://auth.aliyundrive.com/v2/account/token",
    { grant_type: "refresh_token", refresh_token: refreshToken },
    "阿里云盘登录",
    { "User-Agent": DESKTOP_USER_AGENT },
    options.signal
  );
  const accessToken = stringValue(login.access_token);
  const driveId = stringValue(login.resource_drive_id ?? login.default_drive_id ?? login.drive_id);
  if (!accessToken || !driveId) throw new Error("阿里云盘登录响应缺少访问令牌或网盘 ID。");
  const refreshedToken = stringValue(login.refresh_token);
  if (refreshedToken && refreshedToken !== refreshToken) {
    await options.onCredentialsUpdated?.({ ...options.credentials, refreshToken: refreshedToken });
  }

  const authorization = `${stringValue(login.token_type) || "Bearer"} ${accessToken}`;
  const share = await postJson(
    options.fetchImpl,
    "https://api.aliyundrive.com/v2/share_link/get_share_token",
    { share_id: options.payload.shareId, share_pwd: options.payload.sharePwd || "" },
    "阿里云盘分享令牌",
    { "User-Agent": DESKTOP_USER_AGENT },
    options.signal
  );
  const shareToken = stringValue(share.share_token);
  if (!shareToken) throw new Error("阿里云盘未返回分享令牌。");

  const folderName = `BaoTvBox-${randomUUID().slice(0, 8)}`;
  const folder = await postJson(
    options.fetchImpl,
    "https://api.aliyundrive.com/adrive/v2/file/createWithFolders",
    {
      check_name_mode: "refuse",
      drive_id: driveId,
      name: folderName,
      parent_file_id: "root",
      type: "folder"
    },
    "阿里云盘临时目录",
    { Authorization: authorization, "User-Agent": DESKTOP_USER_AGENT },
    options.signal
  );
  const folderId = stringValue(folder.file_id);
  if (!folderId) throw new Error("阿里云盘临时目录创建失败。");

  const copied = await postJson(
    options.fetchImpl,
    "https://api.aliyundrive.com/adrive/v2/file/copy",
    {
      auto_rename: true,
      file_id: options.payload.fileId,
      share_id: options.payload.shareId,
      to_drive_id: driveId,
      to_parent_file_id: folderId
    },
    "阿里云盘转存",
    {
      Authorization: authorization,
      "User-Agent": DESKTOP_USER_AGENT,
      "X-Share-Token": shareToken
    },
    options.signal
  );
  const savedFileId = stringValue(copied.file_id);
  if (!savedFileId) throw new Error("阿里云盘转存未返回文件 ID。");

  const downloaded = await postJson(
    options.fetchImpl,
    "https://api.aliyundrive.com/v2/file/get_download_url",
    { drive_id: driveId, file_id: savedFileId },
    "阿里云盘下载地址",
    { Authorization: authorization, "User-Agent": DESKTOP_USER_AGENT },
    options.signal
  );
  const url = httpUrl(downloaded.url);
  if (!url) throw new Error("阿里云盘未返回可播放地址。");

  scheduleRequest(() =>
    postJson(
      options.fetchImpl,
      "https://api.aliyundrive.com/adrive/v3/file/delete",
      { drive_id: driveId, file_id: folderId, permanently: false },
      "阿里云盘临时目录清理",
      { Authorization: authorization, "User-Agent": DESKTOP_USER_AGENT }
    )
  );
  return playable(url, { Referer: "https://www.alipan.com/", "User-Agent": DESKTOP_USER_AGENT });
}

async function baiduRequest(
  options: ResolveCloudDriveProviderOptions,
  path: string,
  params: Record<string, string>,
  method: "GET" | "POST",
  operation: string,
  additionalHeaders: Record<string, string> = {}
): Promise<Record<string, unknown>> {
  const url = new URL(path, "https://pan.baidu.com/");
  const request: RequestInit = {
    headers: {
      Accept: "application/json, text/plain, */*",
      Cookie: options.credentials.cookie ?? "",
      "User-Agent": DESKTOP_USER_AGENT,
      ...additionalHeaders
    },
    method,
    ...(options.signal ? { signal: options.signal } : {})
  };
  if (method === "GET") {
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  } else {
    request.body = new URLSearchParams(params);
    (request.headers as Record<string, string>)["Content-Type"] = "application/x-www-form-urlencoded";
  }
  return readJson(await options.fetchImpl(url, request), operation);
}

function cookieField(cookie: string, name: string): string {
  for (const item of cookie.split(";")) {
    const pair = item.trim();
    const separator = pair.indexOf("=");
    if (separator > 0 && pair.slice(0, separator) === name) return pair.slice(separator + 1);
  }
  return "";
}

function setCookieField(cookie: string, name: string, value: string): string {
  const fields = new Map<string, string>();
  for (const item of cookie.split(";")) {
    const pair = item.trim();
    const separator = pair.indexOf("=");
    if (separator > 0) fields.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
  fields.set(name, value);
  return [...fields.entries()].map(([key, fieldValue]) => `${key}=${fieldValue}`).join("; ");
}

function queryString(params: Record<string, string>): string {
  return new URLSearchParams(Object.entries(params).filter((entry) => Boolean(entry[1]))).toString();
}

async function resolveBaidu(options: ResolveCloudDriveProviderOptions): Promise<ResolvedPlay> {
  const cookie = options.credentials.cookie ?? "";
  if (!cookie) throw new Error("需要先配置百度网盘 Cookie。");
  if (!options.payload.shareId || !options.payload.fileId || !options.payload.shareToken) {
    throw new Error("百度网盘返回的分享文件参数不完整。");
  }
  // 嘟嘟盘 JAR 返回的 seKey 通常已经过 URL 编码；先恢复原值，再由 URL 构造阶段编码一次。
  // 非法百分号序列保持原样，避免第三方源的非标准 token 在本地解码阶段直接中断。
  let shareToken = options.payload.shareToken;
  try {
    shareToken = decodeURIComponent(shareToken);
  } catch {
    // 保留原始 token，由百度接口返回明确的鉴权或参数错误。
  }
  const shortUrl = /^[A-Za-z0-9_-]{6,128}$/.test(options.payload.shareShortUrl ?? "") ? (options.payload.shareShortUrl ?? "") : "";
  const referer = shortUrl
    ? `https://pan.baidu.com/s/${shortUrl}`
    : `https://pan.baidu.com/share/link?shareid=${encodeURIComponent(options.payload.shareId)}${options.payload.ownerId ? `&uk=${encodeURIComponent(options.payload.ownerId)}` : ""}`;
  const baiduId = cookieField(cookie, "BAIDUID");
  const logid = baiduId ? Buffer.from(baiduId, "utf8").toString("base64") : "";
  const browserContextHeaders = {
    Cookie: setCookieField(cookie, "BDCLND", encodeURIComponent(shareToken)),
    Origin: "https://pan.baidu.com",
    Referer: referer,
    "X-Requested-With": "XMLHttpRequest"
  };
  const commonWriteQuery = {
    app_id: "250528",
    bdstoken: "",
    channel: "chunlei",
    clienttype: "0",
    logid,
    web: "1"
  };

  // 百度网盘的读取接口仅凭 Cookie 即可访问，但创建目录、转存和删除都要求 bdstoken。
  // 先通过只读接口取得当前会话令牌，并在后续所有写操作中复用，避免有效 Cookie 被误报为 -6。
  const tokenInfo = await baiduRequest(
    options,
    'api/gettemplatevariable?clienttype=0&app_id=250528&web=1&fields=["bdstoken"]',
    {},
    "GET",
    "百度网盘写入令牌",
    browserContextHeaders
  );
  const bdstoken = stringValue(recordValue(tokenInfo.result)?.bdstoken);
  if (!bdstoken) throw new Error("百度网盘 Cookie 已失效或未取得写入令牌，请重新配置。");
  commonWriteQuery.bdstoken = bdstoken;

  const folderPath = `/BaoTvBox-${randomUUID().slice(0, 8)}`;
  const created = await baiduRequest(
    options,
    `api/create?${queryString({ ...commonWriteQuery, a: "commit" })}`,
    { block_list: "[]", isdir: "1", path: folderPath },
    "POST",
    "百度网盘临时目录",
    browserContextHeaders
  );
  if (Number(created.errno) !== 0) throw new Error(`百度网盘临时目录创建失败，错误码 ${stringValue(created.errno) || "未知"}。`);

  // 目录一旦创建就登记延迟清理。这样后续转存或取直链失败时也不会永久残留，
  // 同时保留足够时间让播放器持续读取已经取得的下载地址。
  scheduleRequest(async () => {
    await baiduRequest(
      { ...options, signal: undefined },
      `api/filemanager?${queryString({ ...commonWriteQuery, async: "2", onnest: "fail", opera: "delete" })}`,
      { filelist: JSON.stringify([folderPath]) },
      "POST",
      "百度网盘临时目录清理",
      browserContextHeaders
    );
  });

  let ownerId = options.payload.ownerId;
  let shareId = options.payload.shareId;
  if (!ownerId) {
    const listed = await baiduRequest(
      options,
      "share/list",
      { num: "100", page: "1", root: "1", shareid: shareId, shorturl: shortUrl.replace(/^1/, "") || shareId },
      "GET",
      "百度网盘分享信息",
      browserContextHeaders
    );
    ownerId = stringValue(listed.uk ?? listed.share_uk);
    shareId = stringValue(listed.share_id) || shareId;
  }
  if (!ownerId) throw new Error("百度网盘分享数据缺少分享者 ID。");

  const transferred = await baiduRequest(
    options,
    `share/transfer?${queryString({
      ...commonWriteQuery,
      async: "1",
      from: ownerId,
      ondup: "newcopy",
      sekey: shareToken,
      shareid: shareId
    })}`,
    { fsidlist: JSON.stringify([options.payload.fileId]), path: folderPath },
    "POST",
    "百度网盘转存",
    browserContextHeaders
  );
  if (![0, 113].includes(Number(transferred.errno))) {
    throw new Error(`百度网盘转存失败，错误码 ${stringValue(transferred.errno) || "未知"}。`);
  }

  const transferredList = recordValue(transferred.extra)?.list;
  const transferredItem = recordValue(Array.isArray(transferredList) ? transferredList[0] : undefined);
  let savedPath = stringValue(transferredItem?.to);
  if (!savedPath && options.payload.fileName) savedPath = `${folderPath}/${options.payload.fileName}`;
  if (!savedPath) {
    const listed = await baiduRequest(
      options,
      "api/list",
      { app_id: "250528", desc: "1", dir: folderPath, order: "time", showempty: "0", web: "1" },
      "GET",
      "百度网盘转存目录",
      browserContextHeaders
    );
    const item = recordValue(Array.isArray(listed.list) ? listed.list[0] : undefined);
    savedPath = stringValue(item?.path) || (stringValue(item?.server_filename) ? `${folderPath}/${stringValue(item?.server_filename)}` : "");
  }
  if (!savedPath) throw new Error("百度网盘转存成功但未取得保存路径。");

  // 普通下载接口适用于更多账号；部分账号会被百度拒绝 DLNA mediainfo（31329）。
  // 只有普通下载未返回地址时才退回 DLNA，避免已经成功转存却在最终播放阶段被错误拦截。
  const downloaded = await baiduRequest(
    options,
    "api/download",
    { ...commonWriteQuery, path: savedPath, type: "download" },
    "GET",
    "百度网盘下载地址",
    browserContextHeaders
  );
  let url = httpUrl(recordValue(downloaded.info)?.dlink);
  if (!url) {
    const media = await baiduRequest(
      options,
      "api/mediainfo",
      { clienttype: "80", origin: "dlna", path: savedPath, type: "M3U8_FLV_264_480" },
      "GET",
      "百度网盘播放地址",
      browserContextHeaders
    );
    url = httpUrl(recordValue(media.info)?.dlink);
  }
  if (!url) throw new Error("百度网盘未返回可播放地址。");

  return playable(url, { Cookie: cookie, Referer: "https://pan.baidu.com/", "User-Agent": BAIDU_DOWNLOAD_USER_AGENT });
}

async function resolvePan123(options: ResolveCloudDriveProviderOptions): Promise<ResolvedPlay> {
  let token = options.credentials.token ?? "";
  if (!token && options.credentials.passport && options.credentials.password) {
    const login = await postJson(
      options.fetchImpl,
      "https://login.123pan.com/api/user/sign_in",
      { passport: options.credentials.passport, password: options.credentials.password, remember: true },
      "123云盘登录",
      {
        "App-Version": "43",
        Referer: "https://login.123pan.com/centerlogin",
        "User-Agent": DESKTOP_USER_AGENT
      },
      options.signal
    );
    token = stringValue(recordValue(login.data)?.token);
    if (token) await options.onCredentialsUpdated?.({ ...options.credentials, token });
  }
  if (!token) throw new Error("需要先配置 123 云盘 Token，或账号与密码。");
  const { payload } = options;
  if (!payload.shareId || !payload.fileId || !payload.s3KeyFlag || payload.size === undefined || !payload.etag) {
    throw new Error("123云盘返回的分享文件参数不完整。");
  }
  const downloaded = await postJson(
    options.fetchImpl,
    "https://www.123684.com/b/api/share/download/info",
    {
      Etag: payload.etag,
      FileID: payload.fileId,
      S3KeyFlag: payload.s3KeyFlag,
      ShareKey: payload.shareId,
      Size: payload.size
    },
    "123云盘下载地址",
    { Authorization: `Bearer ${token}`, platform: "android", "User-Agent": DESKTOP_USER_AGENT },
    options.signal
  );
  const data = recordValue(downloaded.data);
  let url = httpUrl(data?.DownloadURL);
  if (url) {
    try {
      const encoded = new URL(url).searchParams.get("params");
      const decoded = encoded ? Buffer.from(decodeURIComponent(encoded), "base64").toString("utf8") : "";
      url = httpUrl(decoded) || url;
    } catch {
      // 网关地址本身可播放时继续使用，不因可选 params 解包失败而中断。
    }
  }
  if (!url) throw new Error(`123云盘未返回可播放地址：${stringValue(downloaded.message) || "未知错误"}。`);
  return playable(url, { Authorization: `Bearer ${token}`, "User-Agent": DESKTOP_USER_AGENT });
}

async function resolveTianyi(options: ResolveCloudDriveProviderOptions): Promise<ResolvedPlay> {
  if (!options.payload.shareId || !options.payload.fileId) throw new Error("天翼云盘返回的分享文件参数不完整。");
  const url = new URL("https://cloud.189.cn/api/portal/getNewVlcVideoPlayUrl.action");
  url.searchParams.set("shareId", options.payload.shareId);
  url.searchParams.set("dt", "1");
  url.searchParams.set("fileId", options.payload.fileId);
  url.searchParams.set("type", "4");
  url.searchParams.set("key", "noCache");
  const headers = {
    Accept: "application/json;charset=UTF-8",
    ...(options.credentials.cookie ? { Cookie: options.credentials.cookie } : {}),
    "User-Agent": DESKTOP_USER_AGENT
  };
  const response = await readJson(
    await options.fetchImpl(url, { headers, ...(options.signal ? { signal: options.signal } : {}) }),
    "天翼云盘播放地址"
  );
  const candidate = httpUrl(recordValue(response.normal)?.url ?? response.url);
  if (!candidate) throw new Error("天翼云盘未返回可播放地址。");
  const redirected = await options.fetchImpl(candidate, {
    headers,
    redirect: "manual",
    ...(options.signal ? { signal: options.signal } : {})
  });
  const location = httpUrl(redirected.headers.get("location"));
  if (redirected.status >= 400) throw new Error(`天翼云盘播放地址校验失败，HTTP ${redirected.status}。`);
  return playable(location || candidate, headers);
}

const MOBILE_KEY = Buffer.from("PVGDwmcvfs1uV3d1", "utf8");

function encryptMobilePayload(value: unknown): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-128-cbc", MOBILE_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString("base64");
}

function parseMobileResponse(text: string): Record<string, unknown> {
  try {
    const plain = recordValue(JSON.parse(text) as unknown);
    if (plain) return plain;
  } catch {
    // 正式接口返回 AES-CBC 文本，模拟测试和兼容代理也可能直接返回 JSON。
  }
  try {
    const encoded = Buffer.from(text.replace(/^"|"$/g, ""), "base64");
    const iv = encoded.subarray(0, 16);
    const decipher = createDecipheriv("aes-128-cbc", MOBILE_KEY, iv);
    const decrypted = Buffer.concat([decipher.update(encoded.subarray(16)), decipher.final()]).toString("utf8");
    const parsed = recordValue(JSON.parse(decrypted) as unknown);
    if (parsed) return parsed;
  } catch {
    // 统一在下方抛出不含响应正文的安全错误，避免第三方内容进入日志。
  }
  throw new Error("中国移动云盘返回格式无效。");
}

async function resolveMobile(options: ResolveCloudDriveProviderOptions): Promise<ResolvedPlay> {
  if (!options.payload.shareId || !options.payload.fileId) throw new Error("中国移动云盘返回的分享文件参数不完整。");
  const contentId = options.payload.fileId.includes("/") ? options.payload.fileId.split("/").at(-1) ?? options.payload.fileId : options.payload.fileId;
  const body = encryptMobilePayload({
    commonAccountInfo: { account: "", accountType: 1 },
    getContentInfoFromOutLinkReq: { account: "", contentId, linkID: options.payload.shareId }
  });
  const response = await options.fetchImpl(
    "https://share-kd-njs.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/getContentInfoFromOutLink",
    {
      body,
      headers: {
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
        "User-Agent": DESKTOP_USER_AGENT,
        "hcy-cool-flag": "1",
        "x-deviceinfo": "||3|12.27.0|chrome|133.0.0.0||windows 10|1920X1080|zh-CN|||"
      },
      method: "POST",
      ...(options.signal ? { signal: options.signal } : {})
    }
  );
  const parsed = parseMobileResponse(await readText(response, "中国移动云盘播放地址"));
  const url = httpUrl(recordValue(recordValue(parsed.data)?.contentInfo)?.presentURL);
  if (!url) throw new Error("中国移动云盘未返回可播放地址。");
  return playable(url, { Referer: "https://yun.139.com/", "User-Agent": DESKTOP_USER_AGENT });
}

async function resolveXunlei(options: ResolveCloudDriveProviderOptions): Promise<ResolvedPlay> {
  if (!options.payload.shareId || !options.payload.fileId || !options.payload.shareToken) {
    throw new Error("迅雷云盘返回的分享文件参数不完整。");
  }
  const captcha = await postJson(
    options.fetchImpl,
    "https://xluser-ssl.xunlei.com/v1/shield/captcha/init",
    {
      action: "get:/drive/v1/share",
      captcha_token: "",
      client_id: "Xqp0kJBXWhwaTpB6",
      device_id: "1bf91caf40093318e8040916eb7ad16a",
      meta: {
        captcha_sign: "1.cbc20fd633c54023baab5b816228bf90",
        client_version: "1.92.9",
        email: "",
        package_name: "pan.xunlei.com",
        phone_number: "",
        timestamp: "1757383155459",
        user_id: options.credentials.userId || "",
        username: ""
      }
    },
    "迅雷云盘安全令牌",
    { "User-Agent": DESKTOP_USER_AGENT },
    options.signal
  );
  const captchaToken = stringValue(captcha.captcha_token);
  if (!captchaToken) throw new Error("迅雷云盘未返回安全令牌。");
  const url = new URL("https://api-pan.xunlei.com/drive/v1/share/file_info");
  url.searchParams.set("pass_code_token", options.payload.shareToken);
  url.searchParams.set("space", "");
  url.searchParams.set("file_id", options.payload.fileId);
  url.searchParams.set("share_id", options.payload.shareId);
  url.searchParams.set("pass_code", options.payload.sharePwd || "");
  const response = await readJson(
    await options.fetchImpl(url, {
      headers: {
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
        "User-Agent": DESKTOP_USER_AGENT,
        "x-captcha-token": captchaToken,
        "x-client-id": "Xqp0kJBXWhwaTpB6",
        "x-device-id": "1bf91caf40093318e8040916eb7ad16a"
      },
      ...(options.signal ? { signal: options.signal } : {})
    }),
    "迅雷云盘播放地址"
  );
  const medias = Array.isArray(recordValue(response.file_info)?.medias) ? (recordValue(response.file_info)?.medias as unknown[]) : [];
  const candidates = medias
    .map((item) => {
      const media = recordValue(item);
      return {
        name: stringValue(media?.media_name),
        url: httpUrl(recordValue(media?.link)?.url)
      };
    })
    .filter((item) => item.url);
  const selected = candidates.at(-1);
  if (!selected) throw new Error("迅雷云盘未返回可播放地址。");
  const proxyUrl = `https://web-vod-xdrive.xunlei.com/ts_downloader?url=${encodeURIComponent(selected.url)}`;
  return playable(proxyUrl, { Referer: "https://pan.xunlei.com/", "User-Agent": DESKTOP_USER_AGENT });
}

export async function resolveAdditionalCloudDrive(options: ResolveCloudDriveProviderOptions): Promise<ResolvedPlay | undefined> {
  switch (options.payload.provider) {
    case "ali":
      return resolveAli(options);
    case "baidu":
      return resolveBaidu(options);
    case "pan123":
      return resolvePan123(options);
    case "tianyi":
      return resolveTianyi(options);
    case "mobile":
      return resolveMobile(options);
    case "xunlei":
      return resolveXunlei(options);
    default:
      return undefined;
  }
}
