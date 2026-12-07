import { networkInterfaces } from "node:os";

interface RemoteAccessNetworkAddress {
  address: string;
  family: number | string;
  internal: boolean;
}

type NetworkInterfaces = Record<string, RemoteAccessNetworkAddress[] | undefined>;

interface LanAddressCandidate {
  address: string;
  family: number | string;
  interfaceName: string;
}

interface BuildRemoteAccessBaseUrlInput {
  fallbackPort: number;
  fallbackHost?: string;
  headers: Record<string, string | string[] | undefined>;
  interfaces?: NetworkInterfaces;
}

function readHeader(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim() ?? "";
}

function readHostname(host: string): string {
  const value = host.trim();
  if (!value) {
    return "";
  }

  if (value.startsWith("[") && value.includes("]")) {
    return value.slice(1, value.indexOf("]"));
  }

  return value.split(":")[0] ?? "";
}

function isLocalHost(host: string): boolean {
  const hostname = readHostname(host).toLowerCase();
  return hostname === "localhost" || hostname.startsWith("127.") || hostname === "::1";
}

function isPrivateLanIpv4(address: string): boolean {
  return address.startsWith("192.168.") || address.startsWith("10.") || /^172\.(1[6-9]|2\d|3[0-1])\./.test(address);
}

function isPrivateLanIpv6(address: string): boolean {
  const normalized = address.toLowerCase();
  return normalized.startsWith("fc") || normalized.startsWith("fd");
}

function isIpv6LinkLocal(address: string): boolean {
  return address.toLowerCase().startsWith("fe80:");
}

function scoreLanAddress(address: string): number {
  if (address.startsWith("192.168.")) {
    return 0;
  }
  if (address.startsWith("10.")) {
    return 100;
  }
  return 200;
}

function isContainerInterfaceName(name: string): boolean {
  return /^(br-|cni|docker|flannel|kube|podman|veth|virbr)/i.test(name);
}

function isContainerOnlyCandidate(candidate: LanAddressCandidate): boolean {
  if (isContainerInterfaceName(candidate.interfaceName)) {
    return true;
  }

  // BaoTvBox 主服务运行在 Docker 中，容器内部通常只暴露名为 eth0 的 172.x 地址。
  // 该地址只能在 Docker 网络内访问，不能作为手机扫码地址展示。
  return /^eth\d+$/i.test(candidate.interfaceName) && candidate.address.startsWith("172.");
}

function scoreLanAddressCandidate(candidate: LanAddressCandidate): number {
  const ipv6Penalty = String(candidate.family).toLowerCase() === "ipv6" ? 500 : 0;
  return scoreLanAddress(candidate.address) + ipv6Penalty;
}

function isRemoteScannableHost(host: string): boolean {
  const hostname = readHostname(host).toLowerCase();
  return Boolean(hostname && !isLocalHost(host) && !isIpv6LinkLocal(hostname));
}

function isLanNetworkAddress(item: RemoteAccessNetworkAddress): boolean {
  if (item.internal) {
    return false;
  }
  if (item.family === "IPv4") {
    return isPrivateLanIpv4(item.address);
  }
  if (item.family === "IPv6") {
    return isPrivateLanIpv6(item.address) && !isIpv6LinkLocal(item.address);
  }
  return false;
}

function listAllLanAddressCandidates(interfaces: NetworkInterfaces): LanAddressCandidate[] {
  return Object.entries(interfaces)
    .flatMap(([interfaceName, items]) => (items ?? []).map((item) => ({ ...item, interfaceName })))
    .filter(isLanNetworkAddress)
    .map((item) => ({
      address: item.address,
      family: item.family,
      interfaceName: item.interfaceName
    }));
}

function listLanAddressCandidates(interfaces: NetworkInterfaces): LanAddressCandidate[] {
  return listAllLanAddressCandidates(interfaces)
    .filter((candidate) => !isContainerOnlyCandidate(candidate))
    .sort((left, right) => scoreLanAddressCandidate(left) - scoreLanAddressCandidate(right));
}

function isContainerOnlyHost(host: string, interfaces: NetworkInterfaces): boolean {
  const hostname = readHostname(host);
  return listAllLanAddressCandidates(interfaces).some((candidate) => candidate.address === hostname && isContainerOnlyCandidate(candidate));
}

function chooseLanAddress(interfaces: NetworkInterfaces): string {
  return listLanAddressCandidates(interfaces)[0]?.address ?? "";
}

function shouldPreferLanAddressOverHost(lanAddress: string, host: string): boolean {
  const hostname = readHostname(host);
  return Boolean(lanAddress && isPrivateLanIpv4(hostname) && scoreLanAddress(lanAddress) < scoreLanAddress(hostname));
}

function hostHasPort(host: string): boolean {
  const value = host.trim();
  if (!value) {
    return false;
  }
  if (value.startsWith("[") && value.includes("]")) {
    return /^.+\]:\d+$/.test(value);
  }

  return value.split(":").length === 2 && /:\d+$/.test(value);
}

function formatHostForUrl(host: string, fallbackPort: number): string {
  const value = host.trim();
  if (!value) {
    return `127.0.0.1:${fallbackPort}`;
  }
  if (value.startsWith("[") && value.includes("]")) {
    return hostHasPort(value) ? value : `${value}:${fallbackPort}`;
  }
  if (hostHasPort(value)) {
    return value;
  }
  if (value.includes(":")) {
    // IPv6 地址必须用中括号包起来，否则 URL 解析会把冒号误判成端口分隔。
    return `[${value}]:${fallbackPort}`;
  }
  return `${value}:${fallbackPort}`;
}

function pushUnique(values: string[], value: string): void {
  if (!values.includes(value)) {
    values.push(value);
  }
}

export function buildRemoteAccessBaseUrl(input: BuildRemoteAccessBaseUrlInput): string {
  return buildRemoteAccessBaseUrls(input)[0] ?? `http://127.0.0.1:${input.fallbackPort}`;
}

function buildRemoteAccessBaseUrls(input: BuildRemoteAccessBaseUrlInput): string[] {
  const protocol = readHeader(input.headers["x-forwarded-proto"]) === "https" ? "https" : "http";
  const forwardedHost = readHeader(input.headers["x-forwarded-host"]);
  const rawHost = readHeader(input.headers.host);
  const fallbackHost = input.fallbackHost?.trim() ?? "";
  const interfaces = input.interfaces ?? networkInterfaces();
  const lanAddress = chooseLanAddress(interfaces);
  const urls: string[] = [];
  const requestHost =
    forwardedHost && isRemoteScannableHost(forwardedHost) && !isContainerOnlyHost(forwardedHost, interfaces)
      ? forwardedHost
      : rawHost && isRemoteScannableHost(rawHost) && !isContainerOnlyHost(rawHost, interfaces) && !shouldPreferLanAddressOverHost(lanAddress, rawHost)
        ? rawHost
        : "";
  // 本机显示界面通过 127.0.0.1 访问服务时，容器只能看到自身的 Docker 地址。
  // 生命周期脚本在宿主机侧探测到的局域网地址仅作为这种场景的回退，不覆盖正常网页请求中的 Host。
  const host = requestHost || (isRemoteScannableHost(fallbackHost) ? fallbackHost : lanAddress);
  if (host && isRemoteScannableHost(host)) {
    pushUnique(urls, `${protocol}://${formatHostForUrl(host, input.fallbackPort)}`);
  }

  for (const candidate of listLanAddressCandidates(interfaces)) {
    pushUnique(urls, `${protocol}://${formatHostForUrl(candidate.address, input.fallbackPort)}`);
  }

  return urls;
}
