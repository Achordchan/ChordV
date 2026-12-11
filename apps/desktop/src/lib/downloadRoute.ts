/**
 * 把下载地址翻成客户看得懂的线路名：哪个加速镜像、GitHub 直连，或官方服务器兜底。
 * 只用于展示，不参与任何信任判断（下载内容的哈希、签名校验不受它影响）。
 */
export function describeDownloadRoute(url: string | null | undefined): string | null {
  const raw = String(url ?? "").trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const host = parsed.host.toLowerCase();
  if (host === "github.com" || host.endsWith(".githubusercontent.com")) {
    return "GitHub 直连";
  }
  // 公共加速镜像的地址形如 https://镜像域名/https://github.com/...
  if (/\/https?:\/\/(?:www\.)?github\.com\//i.test(parsed.pathname + parsed.search) || /github\.com/i.test(safeDecode(parsed.pathname))) {
    return `加速镜像 ${host}`;
  }
  return "官方服务器（兜底）";
}

/** 路径里可能有不合法的百分号转义（如 100%.zip），展示用的解析不能因此抛错。 */
function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
