import assert from "node:assert/strict";
import { DEFAULT_GITHUB_MIRROR_PREFIXES, githubMirrorDownloadUrls, pinnedGithubReleaseAssetUrl } from "../src/modules/common/github-mirror";
import { ReleaseCenterService, releaseArtifactMirrorPrefix } from "../src/modules/common/release-center.service";

async function main() {
  const dmg = "https://github.com/Achordchan/ChordV/releases/download/v1.1.11/ChordV_1.1.11_build23.dmg";
  const defaults = githubMirrorDownloadUrls(dmg, null);
  assert.equal(defaults.length, DEFAULT_GITHUB_MIRROR_PREFIXES.split("\n").length + 1);
  assert.equal(defaults.at(-1), dmg, "GitHub 直连排在镜像之后");
  assert.deepEqual(githubMirrorDownloadUrls(dmg, "https://m.example/{url}\nftp://bad/"), [`https://m.example/${dmg}`, dmg]);
  assert.equal(pinnedGithubReleaseAssetUrl(`${dmg}?x=1`), null);
  assert.deepEqual(
    githubMirrorDownloadUrls(dmg, "https://mirror.example/proxy?mode=download;url={url}\r\nhttps://a.example/,https://b.example/"),
    [`https://mirror.example/proxy?mode=download;url=${dmg}`, `https://a.example/${dmg}`, `https://b.example/${dmg}`, dmg],
    "分号属于模板地址本身，不能当分隔符"
  );

  const service = Object.assign(Object.create(ReleaseCenterService.prototype), {
    downloadMirrorService: { getEffectiveConfig: async () => ({ defaultMirrorPrefix: "https://m.example/", allowClientMirror: false, useMirrorForSystemUpdate: true, updatedAt: null }) }
  }) as any;
  assert.deepEqual(await service.installerMirrorDownloadUrls({ source: "uploaded", sourceUrl: dmg, fileHash: "a".repeat(64) }), { mirrorDownloadUrls: [`https://m.example/${dmg}`, dmg] });
  assert.deepEqual(await service.installerMirrorDownloadUrls({ source: "uploaded", sourceUrl: dmg, fileHash: null }), {}, "没有哈希的安装包不能走镜像");
  assert.deepEqual(await service.installerMirrorDownloadUrls({ source: "uploaded", sourceUrl: null, fileHash: "a".repeat(64) }), {}, "手动上传的安装包没有 GitHub 来源");
  assert.deepEqual(
    await service.installerMirrorDownloadUrls({ source: "external", downloadUrl: `https://m.example/${dmg}`, originDownloadUrl: dmg, fileHash: "a".repeat(64) }),
    { mirrorDownloadUrls: [`https://m.example/${dmg}`, dmg] },
    "GitHub 外链安装包同样下发镜像候选"
  );
  assert.deepEqual(await service.installerMirrorDownloadUrls({ source: "external", originDownloadUrl: dmg, fileHash: null }), {}, "没有哈希的外链不能走镜像");
  assert.deepEqual(await service.installerMirrorDownloadUrls({ source: "external", originDownloadUrl: "https://cdn.example/x.dmg", fileHash: "a".repeat(64) }), {}, "非 GitHub 外链不套镜像");
  const mirrors = { defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES, legacyMirrorPrefix: "https://proxy.example/" };
  const hash = "a".repeat(64);
  assert.equal(releaseArtifactMirrorPrefix({ downloadUrl: dmg, fileHash: hash }, mirrors), `${DEFAULT_GITHUB_MIRROR_PREFIXES}\nhttps://proxy.example/`, "GitHub 外链用内置镜像，保存的代理接在后面兜底");
  assert.equal(releaseArtifactMirrorPrefix({ downloadUrl: dmg, fileHash: hash }, { ...mirrors, legacyMirrorPrefix: null }), DEFAULT_GITHUB_MIRROR_PREFIXES);
  assert.equal(releaseArtifactMirrorPrefix({ downloadUrl: dmg, fileHash: null }, mirrors), "https://proxy.example/", "没有哈希的外链不交给公共镜像，只用以前保存的镜像");
  assert.equal(releaseArtifactMirrorPrefix({ downloadUrl: dmg, fileHash: null }, { ...mirrors, legacyMirrorPrefix: null }), null, "没有哈希也没保存镜像时走 GitHub 原地址");
  const withSavedProxy = Object.assign(Object.create(ReleaseCenterService.prototype), {
    downloadMirrorService: { getEffectiveConfig: async () => ({ defaultMirrorPrefix: "https://m.example/", legacyMirrorPrefix: "https://proxy.example/", allowClientMirror: false, useMirrorForSystemUpdate: true, updatedAt: null }) }
  }) as any;
  assert.deepEqual(
    await withSavedProxy.installerMirrorDownloadUrls({ source: "external", originDownloadUrl: dmg, fileHash: "a".repeat(64) }),
    { mirrorDownloadUrls: [`https://m.example/${dmg}`, `https://proxy.example/${dmg}`, dmg] },
    "外链安装包没有服务器副本，保存的代理留作镜像候选"
  );
  assert.equal(releaseArtifactMirrorPrefix({ downloadUrl: "https://cdn.example/ChordV.dmg" }, mirrors), "https://proxy.example/", "非 GitHub 外链沿用以前保存的镜像");
  assert.equal(releaseArtifactMirrorPrefix({ downloadUrl: "https://cdn.example/ChordV.dmg" }, { ...mirrors, legacyMirrorPrefix: null }), null);
  assert.equal(
    releaseArtifactMirrorPrefix({ downloadUrl: "https://github.com/Achordchan/ChordV/releases/latest/download/ChordV.dmg" }, { ...mirrors, legacyMirrorPrefix: null }),
    null,
    "latest 别名不套内置镜像，以免镜像缓存旧版"
  );
  console.log("github mirror regression passed");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
