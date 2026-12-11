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
  if (/\/https?:\/\/(?:www\.)?github\.com\//i.test(parsed.pathname + parsed.search) || /github\.com/i.test(decodeURIComponent(parsed.pathname))) {
    return `加速镜像 ${host}`;
  }
  return "官方服务器（兜底）";
}
