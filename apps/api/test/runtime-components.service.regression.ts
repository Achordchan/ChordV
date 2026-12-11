import "reflect-metadata";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RuntimeComponentsService, buildGithubMirroredCandidates, DEFAULT_GITHUB_MIRROR_PREFIXES } from "../src/modules/common/runtime-components.service";
import {
  clearGithubLatestReleaseCacheForTest,
  resolveGithubLatestReleaseAsset
} from "../src/modules/common/github-latest-release";

function createRuntimeComponentsService(overrides: Record<string, unknown>) {
  return Object.assign(
    Object.create(RuntimeComponentsService.prototype),
    {
      downloadMirrorService: {
        getEffectiveConfig: async () => ({
          defaultMirrorPrefix: null,
          allowClientMirror: true,
          updatedAt: null
        })
      }
    },
    overrides
  ) as RuntimeComponentsService;
}

function makeUploadedComponent(overrides: Record<string, unknown> = {}) {
  return {
    id: "component_1",
    platform: "windows",
    architecture: "x64",
    kind: "xray",
    source: "uploaded",
    originUrl: "/api/downloads/runtime-components/component_1",
    defaultMirrorPrefix: null,
    allowClientMirror: false,
    fileName: "xray.zip",
    storedFilePath: "component_1/xray.zip",
    fileSizeBytes: 1024n,
    fileHash: "a".repeat(64),
    archiveEntryName: null,
    expectedHash: "a".repeat(64),
    enabled: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides
  };
}

function makeRemoteComponent(overrides: Record<string, unknown> = {}) {
  return makeUploadedComponent({
    source: "custom_remote",
    originUrl: "https://cdn.example.com/xray.exe",
    storedFilePath: null,
    fileSizeBytes: null,
    fileHash: null,
    expectedHash: null,
    ...overrides
  });
}

function makeRuntimeComponentListPrisma(rows: Array<Record<string, unknown>>, failureReports: Array<Record<string, unknown>> = []) {
  return {
    runtimeComponent: {
      findMany: async () => rows
    },
    runtimeComponentFailureReport: {
      findMany: async () => failureReports
    }
  };
}

async function testUploadedRuntimeComponentPatchIgnoresExpectedHash() {
  const updates: Array<Record<string, any>> = [];
  const current = makeUploadedComponent();
  const service = createRuntimeComponentsService({
    ensureRuntimeComponentExists: async () => current,
    prisma: {
      runtimeComponent: {
        update: async (payload: Record<string, any>) => {
          updates.push(payload);
          return {
            ...current,
            ...payload.data,
            updatedAt: new Date("2026-01-01T00:01:00.000Z")
          };
        }
      }
    },
    startSharedRulesetDuplicatesCleanup: () => undefined,
    startRuntimeComponentStoredFileCleanupBestEffort: () => undefined
  });

  const result = await service.updateAdminRuntimeComponent("component_1", { expectedHash: "b".repeat(64) });

  assert.equal(updates.length, 1);
  assert.equal(updates[0].data.expectedHash, null);
  assert.equal(updates[0].data.fileHash, undefined, "metadata save must not clear uploaded file metadata");
  assert.equal(result.expectedHash, null);
  assert.equal(result.fileHash, "a".repeat(64));
}

async function testUploadedRuntimeComponentUploadIgnoresExpectedHash() {
  const actualHash = "a".repeat(64);
  let createdData: Record<string, any> | null = null;
  let cleanupCalled = false;
  const preparedFile = {
    absolutePath: "C:/tmp/xray.zip",
    storedFilePath: "component_1/xray.zip",
    fileName: "xray.zip",
    fileSizeBytes: 1024n,
    fileHash: actualHash,
    downloadUrl: "/api/downloads/runtime-components/component_1"
  };
  const service = createRuntimeComponentsService({
    prepareUploadedRuntimeComponentFile: async () => preparedFile,
    withRuntimeComponentIdentityConflictGuard: async (task: () => Promise<unknown>) => task(),
    prisma: {
      runtimeComponent: {
        create: async (payload: Record<string, any>) => {
          createdData = payload.data;
          return makeUploadedComponent(payload.data);
        }
      }
    },
    startSharedRulesetDuplicatesCleanup: () => undefined,
    removeRuntimeComponentFileBestEffort: async () => {
      cleanupCalled = true;
    }
  });

  const result = await service.uploadAdminRuntimeComponent(
    {
      platform: "windows",
      architecture: "x64",
      kind: "xray",
      fileName: "xray.zip",
      expectedHash: "b".repeat(64),
      enabled: true
    },
    {
      path: "C:/tmp/upload.tmp",
      originalname: "xray.zip",
      size: 1024
    }
  );

  assert.equal(cleanupCalled, false, "expectedHash must not fail upload");
  assert.equal(createdData?.expectedHash, null);
  assert.equal(createdData?.fileHash, actualHash);
  assert.equal(result.expectedHash, null);
}

async function testUploadedRuntimeComponentDeliverableIgnoresStaleExpectedHashMismatch() {
  const previousRoot = process.env.CHORDV_RELEASE_STORAGE_ROOT;
  const storageRoot = await fs.mkdtemp(path.join(tmpdir(), "chordv-runtime-components-"));
  try {
    process.env.CHORDV_RELEASE_STORAGE_ROOT = storageRoot;
    const storedFilePath = path.join("component_1", "xray.zip");
    const absolutePath = path.join(storageRoot, "runtime-components", storedFilePath);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    const body = Buffer.alloc(1024);
    await fs.writeFile(absolutePath, body);
    const actualHash = require("node:crypto").createHash("sha256").update(body).digest("hex");

    const service = createRuntimeComponentsService({
      prisma: makeRuntimeComponentListPrisma([
        makeUploadedComponent({
          storedFilePath,
          fileHash: actualHash,
          // stale expectedHash must not block uploaded deliverability when fileHash is valid
          expectedHash: "b".repeat(64)
        })
      ])
    });

    const [result] = await service.listAdminRuntimeComponents();

    assert.equal(result.clientDeliverable, true);
    assert.equal(result.clientDeliveryStatus, "ready");
  } finally {
    if (previousRoot === undefined) {
      delete process.env.CHORDV_RELEASE_STORAGE_ROOT;
    } else {
      process.env.CHORDV_RELEASE_STORAGE_ROOT = previousRoot;
    }
    await fs.rm(storageRoot, { recursive: true, force: true });
  }
}

async function testAdminRuntimeComponentMarksUnverifiedRemoteAsDeliverable() {
  const service = createRuntimeComponentsService({
    prisma: makeRuntimeComponentListPrisma([makeRemoteComponent({ expectedHash: null, fileSizeBytes: null, fileHash: null })])
  });

  const [result] = await service.listAdminRuntimeComponents();

  assert.equal(result.clientDeliverable, true);
  assert.equal(result.clientDeliveryStatus, "ready");
  assert.match(result.clientDeliveryMessage, /可下发|地址有效/);
}

async function testAdminRuntimeComponentMarksMissingUploadedFileAsNotDeliverable() {
  const service = createRuntimeComponentsService({
    prisma: makeRuntimeComponentListPrisma([
      makeUploadedComponent({
        storedFilePath: "component_1/definitely-missing.zip"
      })
    ])
  });

  const [result] = await service.listAdminRuntimeComponents();

  assert.equal(result.clientDeliverable, false);
  assert.equal(result.clientDeliveryStatus, "missing_file");
  assert.match(result.clientDeliveryMessage, /文件不可用|不会下发/);
}

async function testAdminRuntimeComponentMarksVerifiedRemoteAsDeliverable() {
  const hash = "a".repeat(64);
  const service = createRuntimeComponentsService({
    prisma: makeRuntimeComponentListPrisma([
      makeRemoteComponent({
        fileSizeBytes: 1024n,
        fileHash: hash.toUpperCase(),
        expectedHash: hash
      })
    ])
  });

  const [result] = await service.listAdminRuntimeComponents();

  assert.equal(result.clientDeliverable, true);
  assert.equal(result.clientDeliveryStatus, "ready");
  assert.match(result.clientDeliveryMessage, /可下发/);
}

async function testAdminRuntimeComponentMarksRemoteHashMismatchAsDeliverable() {
  const service = createRuntimeComponentsService({
    prisma: makeRuntimeComponentListPrisma([
      makeRemoteComponent({
        fileSizeBytes: 1024n,
        fileHash: "b".repeat(64),
        expectedHash: "a".repeat(64)
      })
    ])
  });

  const [result] = await service.listAdminRuntimeComponents();

  assert.equal(result.clientDeliverable, true);
  assert.equal(result.clientDeliveryStatus, "ready");
  assert.match(result.clientDeliveryMessage, /可下发|有效/);
}

async function testAdminRuntimeComponentIgnoresBackgroundValidationFailureForDelivery() {
  const service = createRuntimeComponentsService({
    prisma: makeRuntimeComponentListPrisma(
      [
        makeRemoteComponent({
          expectedHash: "a".repeat(64)
        })
      ],
      [
        {
          reason: "unreachable",
          message: "远端不可达",
          effectiveUrl: "https://example.com/xray.exe",
          createdAt: new Date()
        }
      ]
    )
  });

  const [result] = await service.listAdminRuntimeComponents();

  assert.equal(result.clientDeliverable, true);
  assert.equal(result.clientDeliveryStatus, "ready");
}

async function testAdminRuntimeComponentIgnoresStaleBackgroundValidationFailure() {
  const service = createRuntimeComponentsService({
    prisma: makeRuntimeComponentListPrisma(
      [
        makeRemoteComponent({
          expectedHash: "a".repeat(64),
          updatedAt: new Date("2026-01-01T00:02:00.000Z")
        })
      ],
      [
        {
          componentId: "component_1",
          reason: "unreachable",
          message: "Old validation timed out",
          effectiveUrl: "https://cdn.example.com/xray.exe",
          createdAt: new Date("2026-01-01T00:01:00.000Z")
        }
      ]
    )
  });

  const [result] = await service.listAdminRuntimeComponents();

  assert.equal(result.clientDeliverable, true);
  assert.equal(result.clientDeliveryStatus, "ready");
  assert.notEqual(result.clientDeliveryMessage, "Old validation timed out");
}

async function testRemoteRuntimeComponentValidationReturnsReadyWithoutStartingHashDownload() {
  let validationStarted = false;
  const service = createRuntimeComponentsService({
    prisma: {
      runtimeComponent: {
        findUnique: async () =>
          makeRemoteComponent({
            expectedHash: "a".repeat(64)
          })
      }
    },
    startRemoteRuntimeComponentValidation: () => {
      validationStarted = true;
    }
  });

  const result = await service.validateAdminRuntimeComponent("component_1");

  // Assert the no-download contract directly; shared CI CPU scheduling is not API latency.
  assert.equal(validationStarted, false, "remote validation no longer downloads or hashes remote files");
  assert.equal(result.status, "ready");
  assert.equal(result.componentId, "component_1");
}


async function testRemoteCreateAllowsMissingOrInvalidExpectedHash() {
  const created: Array<Record<string, any>> = [];
  const service = createRuntimeComponentsService({
    prisma: {
      runtimeComponent: {
        create: async (payload: Record<string, any>) => {
          created.push(payload);
          return makeRemoteComponent(payload.data);
        }
      }
    },
    withRuntimeComponentIdentityConflictGuard: async (task: () => Promise<unknown>) => task(),
    findSharedRulesetRecord: async () => null,
    publishRuntimeComponentUpdatedBestEffort: () => undefined
  });
  const input = {
    platform: "windows" as const,
    architecture: "x64" as const,
    kind: "xray" as const,
    source: "custom_remote" as const,
    originUrl: "https://cdn.example.com/xray.exe",
    fileName: "xray.exe"
  };

  const missing = await service.createAdminRuntimeComponent(input);
  const invalid = await service.createAdminRuntimeComponent({ ...input, expectedHash: "invalid" });

  assert.equal(created.length, 2);
  assert.equal(missing.expectedHash, null);
  assert.equal(invalid.expectedHash, null);
}

async function testRemoteUpdateAllowsInvalidExpectedHashAsMissing() {
  const updates: Array<Record<string, any>> = [];
  const current = makeRemoteComponent({ expectedHash: "a".repeat(64) });
  const service = createRuntimeComponentsService({
    ensureRuntimeComponentExists: async () => current,
    prisma: {
      runtimeComponent: {
        update: async (payload: Record<string, any>) => {
          updates.push(payload);
          return { ...current, ...payload.data };
        }
      }
    },
    withRuntimeComponentIdentityConflictGuard: async (task: () => Promise<unknown>) => task(),
    startSharedRulesetDuplicatesCleanup: () => undefined,
    startRuntimeComponentStoredFileCleanupBestEffort: () => undefined,
    publishRuntimeComponentUpdatedBestEffort: () => undefined
  });

  const result = await service.updateAdminRuntimeComponent("component_1", { expectedHash: "invalid" });

  assert.equal(updates[0].data.expectedHash, null);
  assert.equal(result.expectedHash, null);
}

async function testLegacyRemoteWithoutHashAllowsUnrelatedPatch() {
  const updates: Array<Record<string, any>> = [];
  const current = makeRemoteComponent({ expectedHash: null });
  const service = createRuntimeComponentsService({
    ensureRuntimeComponentExists: async () => current,
    prisma: {
      runtimeComponent: {
        update: async (payload: Record<string, any>) => {
          updates.push(payload);
          return {
            ...current,
            ...payload.data,
            updatedAt: new Date("2026-01-01T00:01:00.000Z")
          };
        }
      }
    },
    withRuntimeComponentIdentityConflictGuard: async (task: () => Promise<unknown>) => task(),
    startSharedRulesetDuplicatesCleanup: () => undefined,
    startRuntimeComponentStoredFileCleanupBestEffort: () => undefined,
    publishRuntimeComponentUpdatedBestEffort: () => undefined
  });

  const result = await service.updateAdminRuntimeComponent("component_1", {
    fileName: "xray-renamed.exe"
  });

  assert.equal(updates.length, 1);
  assert.equal(updates[0].data.expectedHash, null);
  assert.equal(result.expectedHash, null);
  assert.equal(result.fileName, "xray-renamed.exe");
}
async function testRemoteOriginUrlChangeClearsHashWithoutBlocking() {
  const updates: Array<Record<string, any>> = [];
  const current = makeRemoteComponent({
    id: "component_1",
    originUrl: "https://cdn.example.com/xray.exe",
    expectedHash: "a".repeat(64)
  });
  const service = createRuntimeComponentsService({
    prisma: {
      runtimeComponent: {
        update: async (payload: Record<string, any>) => {
          updates.push(payload);
          return { ...current, ...payload.data };
        }
      }
    },
    ensureRuntimeComponentExists: async () => current,
    withRuntimeComponentIdentityConflictGuard: async (task: () => Promise<unknown>) => task(),
    startSharedRulesetDuplicatesCleanup: () => undefined,
    startRuntimeComponentStoredFileCleanupBestEffort: () => undefined,
    publishRuntimeComponentUpdatedBestEffort: () => undefined
  });

  const result = await service.updateAdminRuntimeComponent("component_1", {
    originUrl: "https://cdn.example.com/xray-new.exe"
  });

  assert.equal(updates[0].data.expectedHash, null);
  assert.equal(result.expectedHash, null);
  assert.equal(result.originUrl, "https://cdn.example.com/xray-new.exe");
}

async function testRuntimeComponentMutationsPublishAdminRefreshEvent() {
  let publishedCount = 0;
  const created = makeRemoteComponent({ id: "component_created", expectedHash: "a".repeat(64) });
  const updated = makeRemoteComponent({ id: "component_1", fileName: "xray-new.exe", expectedHash: "b".repeat(64) });
  const service = createRuntimeComponentsService({
    prisma: {
      $transaction: async (task: (tx: unknown)=>Promise<unknown>) => task({
        $queryRaw: async()=>[], runtimeComponentVersion:{findMany:async()=>[]},
        runtimeComponent:{delete:async()=>({id:"component_1"})}
      }),
      runtimeComponent: {
        create: async (payload: Record<string, any>) => makeRemoteComponent(payload.data),
        update: async (payload: Record<string, any>) => ({ ...updated, ...payload.data }),
        delete: async () => ({ id: "component_1" })
      }
    },
    adminRuntimeEventsService: {
      publishRuntimeComponentUpdated: () => {
        publishedCount += 1;
      }
    },
    withRuntimeComponentIdentityConflictGuard: async (task: () => Promise<unknown>) => task(),
    ensureRuntimeComponentExists: async () => makeRemoteComponent({ id: "component_1", expectedHash: "a".repeat(64) }),
    findSharedRulesetRecord: async () => null,
    startSharedRulesetDuplicatesCleanup: () => undefined,
    startRuntimeComponentStoredFileCleanupBestEffort: () => undefined
  });

  await service.createAdminRuntimeComponent({
    platform: "windows",
    architecture: "x64",
    kind: "xray",
    source: "custom_remote",
    originUrl: created.originUrl,
    fileName: created.fileName,
    expectedHash: created.expectedHash
  });
  await service.updateAdminRuntimeComponent("component_1", {
    originUrl: "https://cdn.example.com/xray-new.exe",
    fileName: "xray-new.exe",
    expectedHash: "b".repeat(64)
  });
  await service.deleteAdminRuntimeComponent("component_1");

  assert.equal(publishedCount, 3, "runtime component create, update, and delete should notify admin pages");
}

async function testClientPlanResolvesGithubLatestForCustomRemoteSource() {
  clearGithubLatestReleaseCacheForTest();
  const latestUrl = "https://github.com/XTLS/Xray-core/releases/latest/download/Xray-windows-64.zip";
  const geoLatestUrl = "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geoip.dat";
  const releasePayload = JSON.stringify({
    tag_name: "v26.3.27",
    published_at: "2026-03-27T17:51:11Z",
    assets: [{
      name: "Xray-windows-64.zip",
      size: 20_913_304,
      digest: `sha256:${"d".repeat(64)}`,
      updated_at: "2026-03-27T17:55:33Z",
      browser_download_url: "https://github.com/XTLS/Xray-core/releases/download/v26.3.27/Xray-windows-64.zip"
    }]
  });
  await resolveGithubLatestReleaseAsset(
    latestUrl,
    (async () => ({
      response: new Response(releasePayload, { status: 200 }),
      resolvedUrl: "https://api.github.com/repos/XTLS/Xray-core/releases/latest"
    })) as never
  );
  await resolveGithubLatestReleaseAsset(
    geoLatestUrl,
    (async () => ({
      response: new Response(JSON.stringify({
        tag_name: "202607290012",
        published_at: "2026-07-29T00:12:00Z",
        assets: [{
          name: "geoip.dat",
          size: 12_345_678,
          digest: `sha256:${"e".repeat(64)}`,
          updated_at: "2026-07-29T00:13:00Z",
          browser_download_url: "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/download/202607290012/geoip.dat"
        }]
      }), { status: 200 }),
      resolvedUrl: "https://api.github.com/repos/Loyalsoldier/v2ray-rules-dat/releases/latest"
    })) as never
  );

  try {
    const xray = makeRemoteComponent({
      id: "runtime_xray_windows_x64",
      source: "custom_remote",
      kind: "xray",
      originUrl: latestUrl,
      fileName: "Xray-windows-64.zip",
      expectedHash: null
    });
    const geoip = makeRemoteComponent({
      id: "runtime_geoip_shared",
      platform: "shared",
      architecture: "universal",
      kind: "geoip",
      originUrl: geoLatestUrl,
      fileName: "geoip.dat",
      expectedHash: null
    });
    const service = createRuntimeComponentsService({
      prisma: {
        runtimeComponent: {
          findMany: async (input: Record<string, any>) => input.where?.kind === "xray" ? [xray] : [geoip]
        }
      }
    });

    const plan = await service.getClientRuntimeComponentsPlan({
      platform: "windows",
      architecture: "x64"
    });

    const xrayPlan = plan.components.find((component) => component.kind === "xray");
    const geoipPlan = plan.components.find((component) => component.kind === "geoip");
    assert.equal(xrayPlan?.versionLabel, "26.3.27");
    assert.equal(xrayPlan?.fileSizeBytes, "20913304");
    assert.equal(xrayPlan?.expectedHash, null, "Xray ZIP hash must not be used to validate the extracted executable");
    assert.match(xrayPlan?.originUrl ?? "", /\/releases\/download\/v26\.3\.27\//);
    assert.equal(geoipPlan?.expectedHash, "e".repeat(64), "GEO assets must retain their downloadable-file hash");
  } finally {
    clearGithubLatestReleaseCacheForTest();
  }
}

async function testClientPlanReturnsPartialComponentsWithoutHash() {
  const xray = makeRemoteComponent({
    id: "xray_without_hash",
    kind: "xray",
    expectedHash: null,
    fileHash: null,
    updatedAt: new Date("2026-07-22T10:00:00.000Z")
  });
  const service = createRuntimeComponentsService({
    prisma: {
      runtimeComponent: {
        findMany: async (input: Record<string, any>) => input.where?.kind === "xray" ? [xray] : []
      }
    }
  });

  const plan = await service.getClientRuntimeComponentsPlan({
    platform: "windows",
    architecture: "x64"
  });

  assert.equal(plan.components.length, 1, "后台部分配置不能被整套清空");
  assert.equal(plan.components[0].kind, "xray");
  assert.equal(plan.components[0].expectedHash, null, "无哈希组件仍应下发");
  assert.equal(plan.components[0].updatedAt, "2026-07-22T10:00:00.000Z");
}
function testGithubMirroredCandidatesKeepServerCopyAsLastOrigin() {
  const github = "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/download/202611102204/geosite.dat";
  const server = "https://v.achord.cn/api/downloads/runtime-versions/f73b6e5f-3aa8-4769-ab03-a1df1a78b2de";
  const candidates = buildGithubMirroredCandidates({
    githubAssetUrl: github,
    serverCopyUrl: server,
    mirrorPrefixes: "https://ghfast.top/\nhttps://mirror.example/{url}\njavascript:alert(1)/"
  });
  assert.deepEqual(candidates, [
    { label: "default_mirror", url: `https://ghfast.top/${github}` },
    { label: "default_mirror", url: `https://mirror.example/${github}` },
    { label: "default_mirror", url: github },
    { label: "origin", url: server }
  ], "镜像在前、GitHub 直连其次、服务器副本作为唯一 origin 放最后");
  const defaults = buildGithubMirroredCandidates({ githubAssetUrl: github, serverCopyUrl: server, mirrorPrefixes: DEFAULT_GITHUB_MIRROR_PREFIXES });
  assert.ok(defaults.length >= 4, "后台未配置镜像时使用内置公共镜像");
  assert.equal(defaults.filter((candidate) => candidate.label === "origin").length, 1);
  assert.equal(defaults.at(-1)?.url, server);
}

async function testXrayMirrorsOnlyForClientsVerifyingArchiveHash() {
  const github = "https://github.com/XTLS/Xray-core/releases/download/v26.3.27/Xray-macos-arm64-v8a.zip";
  const server = "https://v.achord.cn/api/downloads/runtime-versions/xray-version";
  const previousRoot = process.env.CHORDV_RELEASE_STORAGE_ROOT;
  const storageRoot = await fs.mkdtemp(path.join(tmpdir(), "chordv-runtime-xray-mirror-"));
  process.env.CHORDV_RELEASE_STORAGE_ROOT = storageRoot;
  const storedFilePath = path.join("versions", "xray-version");
  const body = Buffer.alloc(2048, 7);
  await fs.mkdir(path.dirname(path.join(storageRoot, "runtime-components", storedFilePath)), { recursive: true });
  await fs.writeFile(path.join(storageRoot, "runtime-components", storedFilePath), body);
  const archiveHash = require("node:crypto").createHash("sha256").update(body).digest("hex") as string;
  const managedXray = (fileHash: string | null) => ({
    ...makeRemoteComponent({ id: "xray_macos_arm64", kind: "xray", platform: "macos", architecture: "arm64", fileName: "Xray-macos-arm64-v8a.zip" }),
    source: "uploaded",
    originUrl: server,
    storedFilePath,
    fileSizeBytes: BigInt(body.length),
    fileHash,
    expectedHash: fileHash,
    runtimeVersionLabel: "v26.3.27",
    githubAssetUrl: github
  });
  const planFor = async (row: Record<string, unknown>, xrayArchiveSha256?: boolean) => {
    const service = createRuntimeComponentsService({
      prisma: {
        runtimeComponent: {
          findMany: async (input: Record<string, any>) => input.where?.kind === "xray" ? [row] : []
        }
      }
    });
    const plan = await service.getClientRuntimeComponentsPlan({ platform: "macos", architecture: "arm64", xrayArchiveSha256 });
    return plan.components[0] as (typeof plan.components)[number] & { archiveSha256?: string | null };
  };

  try {
    const legacy = await planFor(managedXray(archiveHash));
    assert.deepEqual(legacy.candidates, [{ label: "origin", url: server }], "旧客户端不校验 Xray 压缩包，只能拿到服务器副本");
    assert.equal(legacy.archiveSha256, undefined);
    assert.equal(legacy.expectedHash, null, "Xray 的 expectedHash 仍不下发，避免旧客户端拿压缩包哈希校验可执行文件");

    const capable = await planFor(managedXray(archiveHash), true);
    assert.equal(capable.archiveSha256, archiveHash, "声明会校验的客户端拿到压缩包哈希");
    assert.equal(capable.expectedHash, null);
    assert.equal(capable.candidates.at(-1)?.url, server, "服务器副本仍是最后的唯一 origin");
    assert.equal(capable.candidates.filter((candidate) => candidate.label === "origin").length, 1);
    assert.ok(capable.candidates.some((candidate) => candidate.url === github), "包含 GitHub 直连");
    assert.ok(capable.candidates.some((candidate) => candidate.url.endsWith(github) && candidate.url !== github), "包含加速镜像");
    assert.equal(capable.resolvedUrl, capable.candidates[0].url);

    const noHash = await planFor(managedXray(null), true);
    assert.deepEqual(noHash.candidates, [{ label: "origin", url: server }], "没有压缩包哈希就不交给公共镜像");
    assert.equal(noHash.archiveSha256, undefined);
  } finally {
    if (previousRoot === undefined) delete process.env.CHORDV_RELEASE_STORAGE_ROOT;
    else process.env.CHORDV_RELEASE_STORAGE_ROOT = previousRoot;
    await fs.rm(storageRoot, { recursive: true, force: true });
  }
}

async function testLegacyRemoteXrayKeepsSavedProxies() {
  const xray = makeRemoteComponent({ id: "legacy_xray", kind: "xray", originUrl: "https://cdn.example.com/Xray-windows-64.zip", fileName: "Xray-windows-64.zip" });
  const geo = makeRemoteComponent({ id: "legacy_geo", kind: "geosite", platform: "shared", architecture: "universal", originUrl: "https://cdn.example.com/geosite.dat", fileName: "geosite.dat" });
  const service = createRuntimeComponentsService({
    downloadMirrorService: {
      getEffectiveConfig: async () => ({
        defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
        legacyMirrorPrefix: "https://proxy.example/{url}",
        allowClientMirror: false,
        useMirrorForSystemUpdate: true,
        updatedAt: null
      })
    },
    prisma: {
      runtimeComponent: {
        findMany: async (input: Record<string, any>) => input.where?.kind === "xray" ? [xray] : [geo]
      }
    }
  });
  const plan = await service.getClientRuntimeComponentsPlan({ platform: "windows", architecture: "x64", xrayArchiveSha256: true });
  const xrayPlan = plan.components.find((component) => component.kind === "xray");
  const geoPlan = plan.components.find((component) => component.kind === "geosite");
  assert.deepEqual(xrayPlan?.candidates.map((candidate) => candidate.url), [
    "https://proxy.example/https://cdn.example.com/Xray-windows-64.zip",
    "https://cdn.example.com/Xray-windows-64.zip"
  ], "旧式远程 Xray 保留管理员保存的代理（本 PR 之前的行为），绝不套内置公共镜像");
  assert.equal(xrayPlan?.allowClientMirror, false, "后台没允许客户端镜像时 Xray 也不接受");
  const permissive = createRuntimeComponentsService({
    downloadMirrorService: {
      getEffectiveConfig: async () => ({
        defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
        legacyMirrorPrefix: null,
        allowClientMirror: true,
        useMirrorForSystemUpdate: true,
        updatedAt: null
      })
    },
    prisma: { runtimeComponent: { findMany: async (input: Record<string, any>) => input.where?.kind === "xray" ? [xray] : [] } }
  });
  const withClientProxy = await permissive.getClientRuntimeComponentsPlan({ platform: "windows", architecture: "x64", clientMirrorPrefix: "https://my-proxy.example/" });
  assert.deepEqual(withClientProxy.components.find((component) => component.kind === "xray")?.candidates.map((candidate) => candidate.url), [
    "https://my-proxy.example/https://cdn.example.com/Xray-windows-64.zip",
    "https://cdn.example.com/Xray-windows-64.zip"
  ], "旧式远程 Xray 照旧接受客户端保存的代理（本 PR 之前的行为）");
  assert.deepEqual(geoPlan?.candidates.map((candidate) => candidate.url), [
    "https://proxy.example/https://cdn.example.com/geosite.dat",
    "https://cdn.example.com/geosite.dat"
  ], "非 GitHub 的旧式远程组件沿用以前保存的自定义镜像，而不是只代理 GitHub 的内置镜像");
}

async function testPinnedGithubComponentKeepsSavedProxyAfterBuiltInMirrors() {
  const github = "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/download/202612110000/geosite.dat";
  const geo = {
    ...makeRemoteComponent({ id: "pinned_geo", kind: "geosite", platform: "shared", architecture: "universal", originUrl: github, fileName: "geosite.dat" }),
    githubAssetUrl: github
  };
  const service = createRuntimeComponentsService({
    downloadMirrorService: {
      getEffectiveConfig: async () => ({
        defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
        legacyMirrorPrefix: "https://proxy.example/{url}",
        allowClientMirror: false,
        useMirrorForSystemUpdate: true,
        updatedAt: null
      })
    },
    prisma: {
      runtimeComponent: {
        findMany: async (input: Record<string, any>) => input.where?.kind === "xray" ? [] : [geo]
      }
    }
  });
  const plan = await service.getClientRuntimeComponentsPlan({ platform: "macos", architecture: "arm64" });
  const urls = plan.components.find((component) => component.kind === "geosite")?.candidates.map((candidate) => candidate.url) ?? [];
  const builtIn = DEFAULT_GITHUB_MIRROR_PREFIXES.split("\n").map((prefix) => `${prefix}${github}`);
  assert.deepEqual(urls.slice(0, builtIn.length), builtIn, "内置镜像排在前面");
  assert.ok(urls.includes(`https://proxy.example/${github}`), "管理员以前保存的代理留作候选，只能经代理访问 GitHub 的部署仍能下载");
  assert.ok(urls.indexOf(`https://proxy.example/${github}`) > urls.indexOf(builtIn.at(-1)!), "保存的代理排在内置镜像之后");
}

async function main() {
  testGithubMirroredCandidatesKeepServerCopyAsLastOrigin();
  await testPinnedGithubComponentKeepsSavedProxyAfterBuiltInMirrors();
  await testLegacyRemoteXrayKeepsSavedProxies();
  await testXrayMirrorsOnlyForClientsVerifyingArchiveHash();
  await testUploadedRuntimeComponentPatchIgnoresExpectedHash();
  await testUploadedRuntimeComponentUploadIgnoresExpectedHash();
  await testUploadedRuntimeComponentDeliverableIgnoresStaleExpectedHashMismatch();
  await testAdminRuntimeComponentMarksUnverifiedRemoteAsDeliverable();
  await testAdminRuntimeComponentMarksMissingUploadedFileAsNotDeliverable();
  await testAdminRuntimeComponentMarksVerifiedRemoteAsDeliverable();
  await testAdminRuntimeComponentMarksRemoteHashMismatchAsDeliverable();
  await testAdminRuntimeComponentIgnoresBackgroundValidationFailureForDelivery();
  await testAdminRuntimeComponentIgnoresStaleBackgroundValidationFailure();
  await testRemoteRuntimeComponentValidationReturnsReadyWithoutStartingHashDownload();
  await testRemoteCreateAllowsMissingOrInvalidExpectedHash();
  await testRemoteUpdateAllowsInvalidExpectedHashAsMissing();
  await testLegacyRemoteWithoutHashAllowsUnrelatedPatch();
  await testRemoteOriginUrlChangeClearsHashWithoutBlocking();
  await testRuntimeComponentMutationsPublishAdminRefreshEvent();
  await testClientPlanResolvesGithubLatestForCustomRemoteSource();
  await testClientPlanReturnsPartialComponentsWithoutHash();
  console.log("runtime component service regression checks passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
