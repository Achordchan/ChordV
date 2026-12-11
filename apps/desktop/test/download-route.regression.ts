import assert from "node:assert/strict";
import { describeDownloadRoute } from "../src/lib/downloadRoute";

const github = "https://github.com/XTLS/Xray-core/releases/download/v26.3.27/Xray-macos-arm64-v8a.zip";
assert.equal(describeDownloadRoute(github), "GitHub 直连");
assert.equal(describeDownloadRoute("https://objects.githubusercontent.com/github-production-release-asset/x"), "GitHub 直连");
assert.equal(describeDownloadRoute(`https://ghfast.top/${github}`), "加速镜像 ghfast.top");
assert.equal(describeDownloadRoute(`https://hk.gh-proxy.com/${github}`), "加速镜像 hk.gh-proxy.com");
assert.equal(describeDownloadRoute("https://v.achord.cn/api/downloads/runtime-versions/abc"), "官方服务器（兜底）");
assert.equal(describeDownloadRoute("https://cdn.example/100%.zip"), "官方服务器（兜底）", "非法百分号转义不能让进度面板崩溃");
assert.equal(describeDownloadRoute(null), null);
assert.equal(describeDownloadRoute("not a url"), null);
console.log("download route regression passed");
