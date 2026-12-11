import assert from "node:assert/strict";
import { normalizeRuntimeComponentPlanItem } from "../src/api/client";

const github = "https://github.com/XTLS/Xray-core/releases/download/v26.3.27/Xray-macos-arm64-v8a.zip";
const server = "https://v.achord.cn/api/downloads/runtime-versions/xray-version";
const base = {
  id: "xray_macos_arm64",
  platform: "macos" as const,
  architecture: "arm64" as const,
  kind: "xray" as const,
  fileName: "Xray-macos-arm64-v8a.zip",
  fileSizeBytes: "19674387",
  archiveEntryName: "xray",
  expectedHash: null,
  versionLabel: "v26.3.27",
  updatedAt: "2026-12-11T00:00:00.000Z",
  allowClientMirror: false,
  originUrl: server,
  defaultMirrorPrefix: null,
  resolvedUrl: `https://ghfast.top/${github}`,
  candidates: [
    { label: "default_mirror" as const, url: `https://ghfast.top/${github}` },
    { label: "default_mirror" as const, url: github },
    { label: "origin" as const, url: server }
  ]
};

const verified = normalizeRuntimeComponentPlanItem({ ...base, archiveSha256: "A".repeat(64) }, "macos");
assert.equal(verified.checksumSha256, "a".repeat(64), "Xray 下载按压缩包哈希校验");
assert.equal(verified.candidates.length, 3, "有压缩包哈希时保留镜像候选");
assert.equal(verified.candidates.at(-1)?.source, "origin");

const unverified = normalizeRuntimeComponentPlanItem({ ...base, archiveSha256: null }, "macos");
assert.equal(unverified.checksumSha256, null);
assert.deepEqual(unverified.candidates.map((candidate) => candidate.url), [server], "没有压缩包哈希绝不从公共镜像下载内核");
assert.equal(unverified.selectedUrl, server);

const geo = normalizeRuntimeComponentPlanItem({ ...base, kind: "geosite", fileName: "geosite.dat", archiveEntryName: null, expectedHash: "b".repeat(64) }, "macos");
assert.equal(geo.checksumSha256, "b".repeat(64), "GEO 仍用 expectedHash");
assert.equal(geo.candidates.length, 3, "GEO 镜像候选不受影响");

console.log("xray archive mirror plan regression passed");
