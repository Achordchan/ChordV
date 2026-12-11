import { normalizeUpdaterSignature, fetchUpdaterSignature, verifyUpdaterSignature } from "./updater-signature";
import type { Prisma } from "@prisma/client";
import { FileMaintenanceService } from "./file-maintenance.service";
import { downloadHostedArtifact, type ArtifactImportInput, type ArtifactImportProgress } from "./release-artifact-import";
import { workLifecycle } from "../../work-lifecycle";
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import * as path from "node:path";
import type {
  AdminReleaseRecordDto,
  ClientUpdateCheckDto,
  ClientReleaseHistoryItemDto,
  ClientUpdateCheckResultDto,
  CreateReleaseArtifactInputDto,
  CreateReleaseInputDto,
  PlatformTarget,
  ReleaseArtifactType,
  ReleaseChannel,
  ReleaseStatus,
  UpdateDeliveryMode,
  UpdateReleaseArtifactInputDto,
  UpdateReleaseInputDto,
  UploadReleaseArtifactInputDto
} from "@chordv/shared";
import { ClientEventsPublisher } from "./client-events.publisher";
import { AdminRuntimeEventsService } from "./admin-runtime-events.service";
import { PrismaService } from "./prisma.service";
import { builtInMirrorsWithSavedFallback, githubMirrorDownloadUrls, pinnedGithubReleaseAssetUrl } from "./github-mirror";
import { DownloadMirrorService } from "./download-mirror.service";
import { throwLocalReadAsServiceUnavailable, throwLocalSaveAsServiceUnavailable } from "./prisma-error.utils";
import {
  assertReleaseArtifactClientUsable,
  assertReleaseArtifactTypeAllowed,
  downloadExternalReleaseArtifactFileStrict,
  buildReleaseArtifactDownloadUrl,
  compareSemver,
  createId,
  defaultDeliveryModeForArtifact,
  defaultDeliveryModeForPlatform,
  ensureFileReadable,
  normalizeChangelog,
  normalizeNullableText,
  normalizeOptionalBoolean,
  normalizePublishedAt,
  normalizeReleaseChannel,
  parseArtifactBuildNumber,
  normalizeVersion,
  pickPrimaryReleaseArtifact,
  releaseChannelsVisibleTo,
  type ReleaseRowLike,
  readZipEntryData,
  releaseArtifactStorageRoot,
  resolveReleaseArtifactAbsolutePath,
  resolveReleaseArtifactDeliveryMode,
  resolveReleaseArtifactForClient,
  sanitizeReleaseArtifactFileName,
  toAdminReleaseArtifactRecord,
  toAdminReleaseRecord,
  toPrismaReleaseArtifactType,
  fromPrismaReleaseArtifactType
} from "./release-center.utils";
import { moveUploadedFile } from "./upload-file.utils";

type UploadedReleaseFile = {
  sourceUrl?: string | null;
  path: string;
  originalname: string;
  size: number;
};

type PreparedUploadedReleaseArtifactFile = {
  absolutePath: string;
  storedFilePath: string;
  fileName: string;
  fileSizeBytes: bigint;
  fileHash: string | null;
  downloadUrl: string;
};

type ReleaseFallbackArtifact = ReleaseRowLike["artifacts"][number];

const RELEASE_RESPONSE_REFRESH_BUDGET_MS = 300;

function normalizeReleaseArtifactFileHash(value: string | null | undefined) {
  const raw = value?.trim() ?? "";
  if (!raw) {
    return null;
  }
  if (!/^[a-fA-F0-9]{64}$/.test(raw)) {
    return null;
  }
  return raw.toLowerCase();
}

function normalizeOptionalReleaseFileSizeBytes(value: string | number | bigint | null | undefined) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const text = String(value).trim();
  if (!/^[1-9]\d*$/.test(text)) {
    throw new BadRequestException("安装包文件大小必须是正整数。");
  }
  return BigInt(text);
}


async function calculateUploadedReleaseArtifactSha256(absolutePath: string) {
  const { createHash } = await import("node:crypto");
  const { createReadStream } = await import("node:fs");
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(absolutePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}


const MIN_WINDOWS_FULL_UPDATE_PE_BYTES = 1024 * 1024;
const MIN_WINDOWS_FULL_UPDATE_GEO_BYTES = 64 * 1024;

async function assertWindowsFullUpdateZipEntry(
  absolutePath: string,
  entryName: string,
  minimumBytes: number,
  requireMzHeader = false
) {
  const data = await readZipEntryData(absolutePath, entryName);
  if (data.byteLength < minimumBytes) {
    throw new BadRequestException(`Windows 全量更新 ZIP 中的 ${entryName} 过小。`);
  }
  if (requireMzHeader && (data[0] !== 0x4d || data[1] !== 0x5a)) {
    throw new BadRequestException(`Windows 全量更新 ZIP 中的 ${entryName} 不是有效的 PE 文件。`);
  }
}

async function assertWindowsFullUpdateZipContents(absolutePath: string) {
  await assertWindowsFullUpdateZipEntry(
    absolutePath,
    "ChordV.exe",
    MIN_WINDOWS_FULL_UPDATE_PE_BYTES,
    true
  );
  await assertWindowsFullUpdateZipEntry(
    absolutePath,
    "bin/xray.exe",
    MIN_WINDOWS_FULL_UPDATE_PE_BYTES,
    true
  );
  await assertWindowsFullUpdateZipEntry(
    absolutePath,
    "bin/geoip.dat",
    MIN_WINDOWS_FULL_UPDATE_GEO_BYTES
  );
  await assertWindowsFullUpdateZipEntry(
    absolutePath,
    "bin/geosite.dat",
    MIN_WINDOWS_FULL_UPDATE_GEO_BYTES
  );
}

@Injectable()
export class ReleaseCenterService {
  private readonly logger = new Logger(ReleaseCenterService.name);
  private readonly activeImports = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly clientEventsPublisher: ClientEventsPublisher,
    private readonly adminRuntimeEventsService: AdminRuntimeEventsService,
    private readonly downloadMirrorService: DownloadMirrorService,
    private readonly files: FileMaintenanceService) {}

  /**
   * 来自 GitHub Release 的安装包（远程获取后存了服务器副本，或直接登记的 GitHub 外链）都下发内置加速镜像地址，
   * 客户端测速选最快的。客户端仍会校验大小与 SHA256，Windows 还要过更新签名，所以镜像只影响速度，不影响装到什么。
   */
  private async installerMirrorDownloadUrls(artifact: { source: string; sourceUrl?: string | null; downloadUrl?: string | null; originDownloadUrl?: string | null; fileHash?: string | null }) {
    const githubAssetUrl = !artifact.fileHash
      ? null
      : artifact.source === "uploaded"
        ? pinnedGithubReleaseAssetUrl(artifact.sourceUrl)
        : artifact.source === "external"
          ? pinnedGithubReleaseAssetUrl(artifact.originDownloadUrl ?? artifact.downloadUrl)
          : null;
    if (!githubAssetUrl) return {};
    try {
      const mirror = await this.downloadMirrorService.getEffectiveConfig();
      return { mirrorDownloadUrls: githubMirrorDownloadUrls(githubAssetUrl, builtInMirrorsWithSavedFallback(mirror.defaultMirrorPrefix, mirror.legacyMirrorPrefix)) };
    } catch {
      return { mirrorDownloadUrls: githubMirrorDownloadUrls(githubAssetUrl, null) };
    }
  }

  async listAdminReleases(input?: { platform?: PlatformTarget; status?: ReleaseStatus }): Promise<AdminReleaseRecordDto[]> {
    try {
      const rows = await this.prisma.release.findMany({
        where: {
          ...(input?.platform ? { platform: input.platform } : {}),
          ...(input?.status ? { status: input.status } : {})
        },
        include: {
          artifacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
          }
        },
        orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }]
      });
      return rows.map(toAdminReleaseRecord);
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "发布列表暂时不可用，请稍后重试。");
    }
  }

  async createRelease(input: CreateReleaseInputDto): Promise<AdminReleaseRecordDto> {
    if ((input.status ?? "draft") === "published") {
      throw new BadRequestException("请先创建草稿并添加安装包，再发布版本。");
    }

    const releaseId = createId("release");
    const version = normalizeVersion(input.version);
    const minimumVersion = input.minimumVersion?.trim() ? normalizeVersion(input.minimumVersion) : version;
    const displayTitle = input.displayTitle?.trim() || version;
    assertMinimumVersionNotAboveRelease(version, minimumVersion);
    const baseReleaseData = {
      id: releaseId,
      platform: input.platform,
      channel: normalizeReleaseChannel(input.channel),
      version,
      displayTitle,
      changelog: normalizeChangelog(input.changelog),
      minimumVersion,
      forceUpgrade: input.forceUpgrade ?? false,
      status: input.status ?? "draft",
      publishedAt: normalizePublishedAt(input.status ?? "draft", input.publishedAt)
    };

    if (input.initialArtifact) {
      const preparedArtifact = await this.prepareInitialExternalReleaseArtifact(input.platform, releaseId, input.initialArtifact);
      const created = await this.createReleaseWithUniqueVersionGuard(async () =>
        this.prisma.$transaction(async (tx) => {
          const release = await tx.release.create({
            data: baseReleaseData,
            include: {
              artifacts: true
            }
          });
          const artifact = await tx.releaseArtifact.create({
            data: preparedArtifact
          });
          return { release, artifact };
        })
      );

      return this.getAdminReleaseBestEffort(
        created.release.id,
        toAdminReleaseRecord({
          ...created.release,
          artifacts: [created.artifact]
        }),
        "create release response refresh"
      ).finally(() => this.publishReleaseCenterUpdatedBestEffort());
    }

    const created = await this.createReleaseWithUniqueVersionGuard(() =>
      this.prisma.release.create({
        data: baseReleaseData,
        include: {
          artifacts: true
        }
      })
    );
    this.publishReleaseCenterUpdatedBestEffort();
    return toAdminReleaseRecord(created);
  }

  async updateRelease(releaseId: string, input: UpdateReleaseInputDto): Promise<AdminReleaseRecordDto> {
    const current = await this.ensureReleaseExists(releaseId);
    this.assertReleaseRecordMutable(current);
    const nextMinimumVersion = input.minimumVersion !== undefined ? normalizeVersion(input.minimumVersion) : current.minimumVersion;
    assertMinimumVersionNotAboveRelease(current.version, nextMinimumVersion);
    const nextChannel = input.channel !== undefined ? normalizeReleaseChannel(input.channel) : undefined;

    const baseData = {
      ...(nextChannel !== undefined ? { channel: nextChannel } : {}),
      ...(input.displayTitle !== undefined ? { displayTitle: input.displayTitle.trim() || current.version } : {}),
      ...(input.changelog !== undefined ? { changelog: normalizeChangelog(input.changelog) } : {}),
      ...(input.minimumVersion !== undefined ? { minimumVersion: nextMinimumVersion } : {}),
      ...(input.forceUpgrade !== undefined ? { forceUpgrade: input.forceUpgrade } : {}),
      ...(input.status === undefined && input.publishedAt !== undefined && current.status === "published"
        ? { publishedAt: input.publishedAt ? new Date(input.publishedAt) : null }
        : {})
    };

    if (input.status === "published") {
      await this.assertReleasePublishable(releaseId);
      let updated: ReleaseRowLike;
      try {
        updated = await this.writeReleaseEdit(releaseId, nextChannel, {
          ...baseData,
          status: "published",
          publishedAt: normalizePublishedAt("published", input.publishedAt ?? undefined)
        });
      } catch (error) {
        throwLocalSaveAsServiceUnavailable(error, "发布记录保存失败，请刷新发布中心后重试。");
      }
      this.publishVersionUpdatedBestEffort(
        updated.platform as PlatformTarget,
        updated.channel as ReleaseChannel
      );
      this.publishReleaseCenterUpdatedBestEffort();
      return toAdminReleaseRecord(updated);
    }

    if (input.status === "draft") {
      let updated: ReleaseRowLike;
      try {
        updated = await this.writeReleaseEdit(releaseId, nextChannel, {
          ...baseData,
          status: "draft",
          publishedAt: null
        });
      } catch (error) {
        throwLocalSaveAsServiceUnavailable(error, "发布记录保存失败，请刷新发布中心后重试。");
      }
      if (current.status === "published") {
        this.publishVersionUpdatedBestEffort(
          updated.platform as PlatformTarget,
          updated.channel as ReleaseChannel
        );
      }
      this.publishReleaseCenterUpdatedBestEffort();
      return toAdminReleaseRecord(updated);
    }

    if (Object.keys(baseData).length > 0) {
      let updated: ReleaseRowLike;
      try {
        updated = await this.writeReleaseEdit(releaseId, nextChannel, baseData);
      } catch (error) {
        throwLocalSaveAsServiceUnavailable(error, "发布记录保存失败，请刷新发布中心后重试。");
      }
      if (current.status === "published") {
        this.publishVersionUpdatedBestEffort(
          updated.platform as PlatformTarget,
          updated.channel as ReleaseChannel
        );
      }
      this.publishReleaseCenterUpdatedBestEffort();
      return toAdminReleaseRecord(updated);
    }

    return this.getAdminRelease(releaseId);
  }

  async publishRelease(releaseId: string, publishedAt?: string | null): Promise<AdminReleaseRecordDto> {
    await this.assertReleasePublishable(releaseId);
    let updated: ReleaseRowLike;
    try {
      updated = await this.withReleaseLineLock(releaseId, tx => tx.release.update({
        where: { id: releaseId },
        data: {
          status: "published",
          publishedAt: normalizePublishedAt("published", publishedAt)
        },
        include: {
          artifacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
          }
        }
      }));
    } catch (error) {
      throwLocalSaveAsServiceUnavailable(error, "发布记录保存失败，请刷新发布中心后重试。");
    }
    this.publishVersionUpdatedBestEffort(
      updated.platform as PlatformTarget,
      updated.channel as ReleaseChannel
    );
    this.publishReleaseCenterUpdatedBestEffort();
    return toAdminReleaseRecord(updated);
  }

  /** Ships the exact beta build that testers verified to stable users; no repackaging. */
  async promoteRelease(releaseId: string): Promise<AdminReleaseRecordDto> {
    const current = await this.ensureReleaseExists(releaseId);
    this.assertReleaseRecordMutable(current);
    if (current.channel !== "beta") {
      throw new BadRequestException("只有测试版可以转为正式版。");
    }
    if (current.status !== "published") {
      throw new BadRequestException("请先发布测试版并验证通过，再转为正式版。");
    }
    let promoted: number;
    try {
      promoted = await this.withReleaseLineLock(releaseId, async tx => {
        // Re-read under the lock: a concurrent promotion or stable publish may
        // have raised the stable line since the admin opened the dialog. Like
        // the client update check (findPublishedReleaseCandidates), this counts
        // every published stable release regardless of publishedAt: a
        // future-dated stable is already offered to clients, so promoting a
        // lower beta would never reach them.
        const stable = await tx.release.findMany({
          where: { platform: current.platform, channel: "stable", status: "published" },
          select: { version: true }
        });
        const latestStable = stable.map(row => row.version).sort((left, right) => compareSemver(right, left))[0];
        if (latestStable && compareSemver(latestStable, current.version) >= 0) {
          throw new BadRequestException(`正式版已是 ${latestStable}，不低于此测试版，无需转正。`);
        }
        const { count } = await tx.release.updateMany({
          where: { id: releaseId, channel: "beta", status: "published" },
          data: { channel: "stable", publishedAt: new Date() }
        });
        return count;
      });
    } catch (error) {
      throwLocalSaveAsServiceUnavailable(error, "转为正式版失败，请刷新发布中心后重试。");
    }
    if (promoted === 0) {
      throw new ConflictException("发布记录已被修改，请刷新发布中心后重试。");
    }
    this.publishVersionUpdatedBestEffort(current.platform as PlatformTarget, "stable");
    this.publishReleaseCenterUpdatedBestEffort();
    return this.getAdminRelease(releaseId);
  }

  async unpublishRelease(releaseId: string): Promise<AdminReleaseRecordDto> {
    const current = await this.ensureReleaseExists(releaseId);
    this.assertReleaseRecordMutable(current);
    let updated: ReleaseRowLike;
    try {
      updated = await this.prisma.release.update({
        where: { id: releaseId },
        data: {
          status: "draft",
          publishedAt: null
        },
        include: {
          artifacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
          }
        }
      });
    } catch (error) {
      throwLocalSaveAsServiceUnavailable(error, "发布记录保存失败，请刷新发布中心后重试。");
    }
    this.publishVersionUpdatedBestEffort(
      updated.platform as PlatformTarget,
      updated.channel as ReleaseChannel
    );
    this.publishReleaseCenterUpdatedBestEffort();
    return toAdminReleaseRecord(updated);
  }

  async deleteRelease(releaseId: string): Promise<{ ok: true; releaseId: string }> {
    let release: any;
    try {
      release = await this.prisma.release.findUnique({
        where: { id: releaseId },
        include: {
          artifacts: true
        }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "发布记录暂时不可用，请稍后重试。");
    }
    if (!release) {
      throw new NotFoundException("发布记录不存在。");
    }

    this.assertReleaseRecordMutable(release);

    try {
      await this.prisma.$transaction(async tx => {
        const locked = await this.lockRelease(tx,releaseId,true);
        await tx.release.delete({ where: { id: releaseId } });
        for (const artifact of locked.artifacts) if(artifact.storedFilePath) await this.files.enqueue(path.resolve(releaseArtifactStorageRoot(),artifact.storedFilePath), "删除发布安装包", tx);
      });
    } catch (error) {
      throwLocalSaveAsServiceUnavailable(error, "发布记录删除失败，请刷新发布中心后重试。");
    }


    if (release.status === "published") {
      this.publishVersionUpdatedBestEffort(
        release.platform as PlatformTarget,
        release.channel as ReleaseChannel
      );
    }
    this.publishReleaseCenterUpdatedBestEffort();

    return {
      ok: true,
      releaseId
    };
  }

  private publishReleaseCenterUpdatedBestEffort() {
    try {
      this.adminRuntimeEventsService.publishReleaseCenterUpdated();
    } catch (error) {
      this.logger.warn(
        `Local release change saved, but admin release_center_updated publish failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private publishVersionUpdatedBestEffort(
    platform?: PlatformTarget | null,
    channel: ReleaseChannel = "stable",
    latestVersion?: string | null
  ) {
    void workLifecycle.track(this.clientEventsPublisher.publishVersionUpdated(platform, channel, latestVersion)).catch((error) => {
      this.logger.warn(
        `Local release change saved, but version_updated publish failed: ${error instanceof Error ? error.message : String(error)}`
      );
    });
    try {
      this.adminRuntimeEventsService.publishVersionUpdated({
        platform: platform ?? null,
        channel,
        latestVersion: latestVersion ?? null
      });
    } catch (error) {
      this.logger.warn(
        `Local release change saved, but admin version_updated publish failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  async createReleaseArtifact(releaseId: string, input: CreateReleaseArtifactInputDto): Promise<AdminReleaseRecordDto> {
    const release = await this.ensureReleaseExists(releaseId);
    this.assertReleaseArtifactsMutable(release);
    assertReleaseArtifactTypeAllowed(release.platform as PlatformTarget, input.type);
    const deliveryMode = resolveReleaseArtifactDeliveryMode(
      release.platform as PlatformTarget,
      input.type,
      input.deliveryMode
    );
    const rawSource = (input as { source?: string }).source;
    if (rawSource === "uploaded") {
      throw new BadRequestException("上传型安装包请通过上传入口创建。");
    }

    if (rawSource !== undefined && rawSource !== "external") {
      throw new BadRequestException("安装包来源必须是外部链接。");
    }
    const source = "external";

    assertExternalReleaseArtifactDownloadUrl(input.downloadUrl);
    const artifactId = createId("artifact");
    const isPrimary = normalizeOptionalBoolean(input.isPrimary);
    let createdArtifact: ReleaseFallbackArtifact;
    try {
      createdArtifact = await this.prisma.$transaction(async (tx) => {
        if (isPrimary) {
          await tx.releaseArtifact.updateMany({
            where: { releaseId },
            data: { isPrimary: false }
          });
        }
        return tx.releaseArtifact.create({
          data: {
            id: artifactId,
            releaseId,
            source,
            type: toPrismaReleaseArtifactType(input.type),
            deliveryMode,
            downloadUrl: input.downloadUrl.trim(),
            defaultMirrorPrefix: null,
            allowClientMirror: false,
            fileName: normalizeNullableText(input.fileName),
            storedFilePath: null,
            fileSizeBytes: normalizeOptionalReleaseFileSizeBytes((input as { fileSizeBytes?: string | number | null }).fileSizeBytes),
            fileHash: normalizeReleaseArtifactFileHash((input as { fileHash?: string | null }).fileHash),
            updaterSignature: normalizeUpdaterSignature(input.updaterSignature),
            isPrimary: isPrimary ?? false,
            isFullPackage: true
          }
        });
      });
    } catch (error) {
      throwLocalSaveAsServiceUnavailable(error, "安装包信息保存失败，请刷新发布中心后重试。");
    }
    return this.getAdminReleaseBestEffort(
      releaseId,
      this.buildArtifactMutationFallback(release, [this.fallbackArtifactFromCreate(createdArtifact)]),
      "create release artifact response refresh"
    ).finally(() => this.publishReleaseCenterUpdatedBestEffort());
  }

  async updateReleaseArtifact(
    releaseId: string,
    artifactId: string,
    input: UpdateReleaseArtifactInputDto
  ): Promise<AdminReleaseRecordDto> {
    let current: any;
    try {
      current = await this.prisma.releaseArtifact.findFirst({
        where: { id: artifactId, releaseId }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "发布包信息读取失败，请稍后重试。");
    }
    if (!current) {
      throw new NotFoundException("安装包不存在。");
    }
    const release = await this.ensureReleaseExists(releaseId);
    this.assertReleaseArtifactsMutable(release);
    if (input.type !== undefined) {
      assertReleaseArtifactTypeAllowed(release.platform as PlatformTarget, input.type);
    }
    const platform = release.platform as PlatformTarget;
    const nextSource = input.source ?? current.source;
    const currentType = fromPrismaReleaseArtifactType(current.type);
    const nextDownloadUrl = input.downloadUrl ?? current.downloadUrl;
    const keepsExplicitWindowsFullReplace =
      platform === "windows" &&
      nextSource === "external" &&
      input.downloadUrl !== undefined &&
      input.type === undefined &&
      input.deliveryMode === undefined &&
      currentType === "zip" &&
      current.deliveryMode === "desktop_full_replace" &&
      !isClearlyNonZipWindowsDownloadUrl(nextDownloadUrl);
    const inferredExternalType =
      nextSource === "external" && input.downloadUrl !== undefined && input.type === undefined
        ? keepsExplicitWindowsFullReplace
          ? currentType
          : inferExternalReleaseArtifactType(platform, nextDownloadUrl, currentType)
        : undefined;
    const nextType = input.type ?? inferredExternalType ?? currentType;
    if (input.source === "uploaded" && current.source !== "uploaded") {
      throw new BadRequestException("切换为上传型安装包时，请使用上传入口。");
    }

    if (nextSource === "uploaded" && input.downloadUrl !== undefined && input.downloadUrl.trim() !== current.downloadUrl) {
      throw new BadRequestException("上传型安装包的下载地址由上传入口管理。");
    }
    if (nextSource === "uploaded" && !current.storedFilePath) {
      throw new BadRequestException("上传型安装包缺少已保存文件。");
    }

    if (nextSource === "external") {
      assertExternalReleaseArtifactDownloadUrl(nextDownloadUrl);
    }
    const nextDeliveryMode = resolveReleaseArtifactDeliveryMode(
      platform,
      nextType,
      input.deliveryMode ?? (input.type !== undefined || inferredExternalType !== undefined ? undefined : (current.deliveryMode as UpdateDeliveryMode))
    );
    const metadataIdentityChanged =
      input.source !== undefined ||
      input.type !== undefined ||
      input.deliveryMode !== undefined ||
      input.downloadUrl !== undefined;
    const nextExternalFileName =
      (input.fileName !== undefined ? normalizeNullableText(input.fileName) : metadataIdentityChanged ? null : current.fileName);
    const isPrimary = normalizeOptionalBoolean(input.isPrimary);
    if (nextSource === "uploaded") {
      if (platform === "windows" && nextType === "setup.exe") {
        await verifyUpdaterSignature(resolveReleaseArtifactAbsolutePath(current.storedFilePath), input.updaterSignature === undefined ? current.updaterSignature : input.updaterSignature);
      }
      const nextUploadedFileName = input.fileName !== undefined ? normalizeNullableText(input.fileName) : current.fileName;
      await this.assertUploadedReleaseArtifactValidForWindowsFullUpdate({
        platform,
        type: nextType,
        deliveryMode: nextDeliveryMode,
        absolutePath: resolveReleaseArtifactAbsolutePath(current.storedFilePath),
        fileName: nextUploadedFileName,
        version: release.version
      });
    }
    let updatedArtifact: ReleaseFallbackArtifact;
    try {
      updatedArtifact = await this.prisma.$transaction(async (tx) => {
        const locked = await this.lockRelease(tx,releaseId);
        const actual = locked.artifacts.find(item=>item.id===artifactId);
        if(!actual)throw new NotFoundException("安装包已被删除");

        if (isPrimary) {
          await tx.releaseArtifact.updateMany({
            where: { releaseId },
            data: { isPrimary: false }
          });
        }
        if (actual.storedFilePath && input.source === "external") await this.files.enqueue(path.resolve(releaseArtifactStorageRoot(),actual.storedFilePath), "切换外链后的旧安装包", tx);
        return tx.releaseArtifact.update({
          where: { id: artifactId },
          data: {
            ...(input.source !== undefined ? { source: input.source } : {}),
            ...(input.type !== undefined || inferredExternalType !== undefined ? { type: toPrismaReleaseArtifactType(nextType) } : {}),
            ...(input.deliveryMode !== undefined || input.type !== undefined || inferredExternalType !== undefined
              ? { deliveryMode: nextDeliveryMode }
              : {}),
            ...(input.downloadUrl !== undefined ? { downloadUrl: input.downloadUrl.trim() } : {}),
            ...(input.updaterSignature !== undefined ? { updaterSignature: normalizeUpdaterSignature(input.updaterSignature) }
              : (input.downloadUrl !== undefined && input.downloadUrl.trim() !== current.downloadUrl) ||
                (input.source !== undefined && input.source !== current.source) ||
                (input.type !== undefined && toPrismaReleaseArtifactType(input.type) !== current.type)
                ? { updaterSignature: null } : {}),
            ...(nextSource === "external" ? { defaultMirrorPrefix: null, allowClientMirror: false } : {}),
            ...(nextSource !== "external" ? { defaultMirrorPrefix: null } : {}),
            ...(nextSource === "external"
              ? {
                  fileName: nextExternalFileName,
                  // 外链地址变化后旧哈希作废；未显式提供新元数据时清空，避免继续信任失效校验值。
                  fileSizeBytes:
                    (input as { fileSizeBytes?: string | number | null }).fileSizeBytes !== undefined
                      ? normalizeOptionalReleaseFileSizeBytes((input as { fileSizeBytes?: string | number | null }).fileSizeBytes)
                      : input.downloadUrl !== undefined && input.downloadUrl.trim() !== current.downloadUrl
                        ? null
                        : current.fileSizeBytes,
                  fileHash:
                    (input as { fileHash?: string | null }).fileHash !== undefined
                      ? normalizeReleaseArtifactFileHash((input as { fileHash?: string | null }).fileHash)
                      : input.downloadUrl !== undefined && input.downloadUrl.trim() !== current.downloadUrl
                        ? null
                        : current.fileHash
                }
              : {}),
            ...(nextSource !== "external" && input.fileName !== undefined ? { fileName: normalizeNullableText(input.fileName) } : {}),
            ...(isPrimary !== undefined ? { isPrimary } : {}),
            ...(input.source === "external" ? { storedFilePath: null } : {}),
            ...(input.source === "uploaded" ? { allowClientMirror: false } : {})
          }
        });
      });
    } catch (error) {
      throwLocalSaveAsServiceUnavailable(error, "安装包信息保存失败，请刷新发布中心后重试。");
    }
    return this.getAdminReleaseBestEffort(
      releaseId,
      this.buildArtifactMutationFallback(release, [this.fallbackArtifactFromCreate(updatedArtifact)]),
      "update release artifact response refresh"
    ).finally(() => this.publishReleaseCenterUpdatedBestEffort());
  }

  async importReleaseArtifact(releaseId: string, input: ArtifactImportInput, progress: (value: ArtifactImportProgress) => void, signal: AbortSignal) {
    if (this.activeImports.has(releaseId)) throw new ConflictException("该版本正在获取安装包，请等待完成。");
    if (this.activeImports.size >= 2) throw new ConflictException("已有两个安装包获取任务，请稍后再试。");
    this.activeImports.add(releaseId);
    try {
      const release = await this.ensureReleaseExists(releaseId);
      this.assertReleaseArtifactsMutable(release);
      const file = await downloadHostedArtifact(input.sourceUrl, signal, progress);
      try {
        signal.throwIfAborted();
        const extension = release.platform === "windows" ? "setup.exe" : release.platform === "macos" ? "dmg" : release.platform === "android" ? "apk" : "ipa";
        const name = file.originalname.includes(".") ? file.originalname : `ChordV_${release.version}.${extension}`;
        if (release.platform === "windows" && !name.toLowerCase().endsWith(".exe")) throw new BadRequestException("Windows 新发布请使用 EXE 安装包及对应 .sig 签名。");
        const updaterSignature = release.platform === "windows" ? await fetchUpdaterSignature(input.sourceUrl, signal) : null;
        const upload = { type: extension as ReleaseArtifactType, isPrimary: input.isPrimary, fileName: name, updaterSignature };
        const stored = { path: file.path, size: file.size, originalname: name, sourceUrl: input.sourceUrl };
        return input.artifactId
          ? await this.replaceReleaseArtifactUpload(releaseId, input.artifactId, upload, stored)
          : await this.uploadReleaseArtifact(releaseId, upload, stored);
      } finally { await this.files.removeOrQueue(file.path,"远程获取临时文件清理"); }
    } finally { this.activeImports.delete(releaseId); }
  }

  async reuseReleaseArtifact(releaseId: string, sourceArtifactId: string, artifactId?: string, isPrimary?: boolean) {
    const target = await this.ensureReleaseExists(releaseId);
    this.assertReleaseArtifactsMutable(target);
    const source = await this.prisma.releaseArtifact.findUnique({ where: { id: sourceArtifactId }, include: { release: true } });
    if (!source || source.source !== "uploaded" || !source.storedFilePath || source.release.platform !== target.platform) throw new BadRequestException("请选择同平台的已托管安装包");
    const staged = await this.files.stageExisting(source.storedFilePath, source.fileHash, source.fileSizeBytes);
    try {
      const stat = await (await import("node:fs/promises")).stat(staged);
      const file = { path: staged, originalname: source.fileName || "package.bin", size: stat.size, sourceUrl: source.sourceUrl };
      const input = { updaterSignature: source.updaterSignature, type: fromPrismaReleaseArtifactType(source.type), fileName: source.fileName || undefined, ...(isPrimary!==undefined?{isPrimary}:artifactId?{}:{isPrimary:true}) };
      return artifactId ? await this.replaceReleaseArtifactUpload(releaseId, artifactId, input, file) : await this.uploadReleaseArtifact(releaseId, input, file);
    } finally { await this.files.removeOrQueue(staged, "复用安装包临时文件"); }
  }

  async uploadReleaseArtifact(
    releaseId: string,
    input: UploadReleaseArtifactInputDto,
    file?: UploadedReleaseFile
  ): Promise<AdminReleaseRecordDto> {
    const release = await this.ensureReleaseExists(releaseId);
    this.assertReleaseArtifactsMutable(release);
    if (!file) {
      throw new BadRequestException("请先选择要上传的安装包文件。");
    }
    const platform = release.platform as PlatformTarget;
    const uploadType = inferUploadedReleaseArtifactType(platform, input.fileName || file.originalname, input.type);
    assertUploadedReleaseArtifactFileAllowed(platform, file.originalname);
    if (input.fileName) {
      assertUploadedReleaseArtifactFileAllowed(platform, input.fileName);
    }
    assertReleaseArtifactTypeAllowed(platform, uploadType);
    const deliveryMode = resolveReleaseArtifactDeliveryMode(
      platform,
      uploadType,
      uploadType === input.type ? input.deliveryMode : null
    );
    const isPrimary = normalizeOptionalBoolean(input.isPrimary);

    const artifactId = createId("artifact");
    let prepared: PreparedUploadedReleaseArtifactFile | null = null;
    try {
      prepared = await this.prepareUploadedReleaseArtifactFile(releaseId, artifactId, file, input.fileName);
      const preparedFile = prepared;
      if (platform === "windows" && uploadType === "setup.exe") await verifyUpdaterSignature(preparedFile.absolutePath, input.updaterSignature);
      await this.assertUploadedReleaseArtifactValidForWindowsFullUpdate({
        platform,
        type: uploadType,
        deliveryMode,
        absolutePath: preparedFile.absolutePath,
        fileName: preparedFile.fileName,
        version: release.version
      });
      const createdArtifact = await this.prisma.$transaction(async (tx) => {
        await this.lockRelease(tx,releaseId);
        const duplicate = await tx.releaseArtifact.findFirst({ where: { releaseId, source: "uploaded", type: toPrismaReleaseArtifactType(uploadType), fileHash: preparedFile.fileHash, fileSizeBytes: preparedFile.fileSizeBytes } });

        if (isPrimary) {
          await tx.releaseArtifact.updateMany({
            where: { releaseId },
            data: { isPrimary: false }
          });
        }
        if (duplicate) {
          const oldPath = duplicate.storedFilePath ? resolveReleaseArtifactAbsolutePath(duplicate.storedFilePath) : null;
          // Preparation already verified and optionally deduplicated these immutable bytes.
          // Keep the record ID, replace its path, and retire the old path after commit.
          if (oldPath && oldPath !== preparedFile.absolutePath) await this.files.enqueue(oldPath, "替换重复安装包文件", tx);
          return tx.releaseArtifact.update({ where: { id: duplicate.id }, data: {
            storedFilePath:preparedFile.storedFilePath, fileName:preparedFile.fileName, downloadUrl:buildReleaseArtifactDownloadUrl(duplicate.id),
            deliveryMode, isFullPackage:true, defaultMirrorPrefix:null, allowClientMirror:false,
            updaterSignature: normalizeUpdaterSignature(input.updaterSignature),
            isPrimary: isPrimary ?? duplicate.isPrimary, sourceUrl: file.sourceUrl ?? null
          } });
        }
        return tx.releaseArtifact.create({
          data: {
            id: artifactId,
            releaseId,
            source: "uploaded",
            sourceUrl: file.sourceUrl ?? null,
            type: toPrismaReleaseArtifactType(uploadType),
            deliveryMode,
            downloadUrl: preparedFile.downloadUrl,
            defaultMirrorPrefix: null,
            allowClientMirror: false,
            fileName: preparedFile.fileName,
            storedFilePath: preparedFile.storedFilePath,
            fileSizeBytes: preparedFile.fileSizeBytes,
            fileHash: preparedFile.fileHash,
            updaterSignature: normalizeUpdaterSignature(input.updaterSignature),
            isPrimary: isPrimary ?? false,
            isFullPackage: true
          }
        });
      });
      const fallback = this.buildArtifactMutationFallback(release, [this.fallbackArtifactFromCreate(createdArtifact)]);
      return this.getAdminReleaseBestEffort(releaseId, fallback, "upload release artifact response refresh")
        .finally(() => this.publishReleaseCenterUpdatedBestEffort());
    } catch (error) {
      await this.cleanupFailedReleaseArtifactUpload(prepared ? prepared.absolutePath : file.path, "failed release artifact upload");
      throwLocalSaveAsServiceUnavailable(error, "安装包保存失败，请刷新发布中心后重试；已尝试清理本次上传文件。");
    }
  }

  async replaceReleaseArtifactUpload(
    releaseId: string,
    artifactId: string,
    input: UploadReleaseArtifactInputDto,
    file?: UploadedReleaseFile
  ): Promise<AdminReleaseRecordDto> {
    if (!file) {
      throw new BadRequestException("请先选择要上传的安装包文件。");
    }
    let current: any;
    try {
      current = await this.prisma.releaseArtifact.findFirst({
        where: { id: artifactId, releaseId }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "安装包信息暂时不可用，请稍后重试。");
    }
    if (!current) {
      throw new NotFoundException("安装包不存在。");
    }
    const release = await this.ensureReleaseExists(releaseId);
    this.assertReleaseArtifactsMutable(release);
    const platform = release.platform as PlatformTarget;
    const uploadType = inferUploadedReleaseArtifactType(platform, input.fileName || file.originalname, input.type);
    assertUploadedReleaseArtifactFileAllowed(platform, file.originalname);
    if (input.fileName) {
      assertUploadedReleaseArtifactFileAllowed(platform, input.fileName);
    }
    assertReleaseArtifactTypeAllowed(platform, uploadType);
    const deliveryMode = resolveReleaseArtifactDeliveryMode(
      platform,
      uploadType,
      uploadType === input.type ? input.deliveryMode : null
    );

    const isPrimary = normalizeOptionalBoolean(input.isPrimary);
    let prepared: PreparedUploadedReleaseArtifactFile | null = null;
    try {
      prepared = await this.prepareUploadedReleaseArtifactFile(releaseId, artifactId, file, input.fileName);
      const preparedFile = prepared;
      if (platform === "windows" && uploadType === "setup.exe") await verifyUpdaterSignature(preparedFile.absolutePath, input.updaterSignature);
      await this.assertUploadedReleaseArtifactValidForWindowsFullUpdate({
        platform,
        type: uploadType,
        deliveryMode,
        absolutePath: preparedFile.absolutePath,
        fileName: preparedFile.fileName,
        version: release.version
      });
      const updatedArtifact = await this.prisma.$transaction(async (tx) => {
        await this.lockRelease(tx,releaseId);
        const lockedArtifact = await tx.releaseArtifact.findUnique({ where: {id:artifactId} });
        if (!lockedArtifact || lockedArtifact.releaseId !== releaseId) throw new NotFoundException("安装包已被删除");

        if (isPrimary) {
          await tx.releaseArtifact.updateMany({
            where: { releaseId },
            data: { isPrimary: false }
          });
        }
        if (lockedArtifact.storedFilePath && lockedArtifact.storedFilePath !== preparedFile.storedFilePath) {
          await this.files.enqueue(path.resolve(releaseArtifactStorageRoot(),lockedArtifact.storedFilePath), "替换旧安装包", tx);
        }
        return tx.releaseArtifact.update({
          where: { id: artifactId },
          data: {
            source: "uploaded",
            sourceUrl: file.sourceUrl ?? null,
            type: toPrismaReleaseArtifactType(uploadType),
            deliveryMode,
            downloadUrl: preparedFile.downloadUrl,
            defaultMirrorPrefix: null,
            allowClientMirror: false,
            fileName: preparedFile.fileName,
            storedFilePath: preparedFile.storedFilePath,
            fileSizeBytes: preparedFile.fileSizeBytes,
            fileHash: preparedFile.fileHash,
            updaterSignature: normalizeUpdaterSignature(input.updaterSignature),
            isPrimary: isPrimary ?? lockedArtifact.isPrimary,
            isFullPackage: true
          }
        });
      });
      const fallback = this.buildArtifactMutationFallback(release, [this.fallbackArtifactFromCreate(updatedArtifact)]);
      return this.getAdminReleaseBestEffort(releaseId, fallback, "replace release artifact response refresh")
        .finally(() => this.publishReleaseCenterUpdatedBestEffort());
    } catch (error) {
      await this.cleanupFailedReleaseArtifactUpload(
        prepared ? prepared.absolutePath : file.path,
        "failed release artifact replacement upload"
      );
      throwLocalSaveAsServiceUnavailable(error, "安装包替换失败，请刷新发布中心后重试；已尝试清理本次上传文件。");
    }
  }

  async deleteReleaseArtifact(releaseId: string, artifactId: string): Promise<AdminReleaseRecordDto> {
    const release = await this.ensureReleaseExists(releaseId);
    this.assertReleaseArtifactsMutable(release);
    let artifact: any;
    try {
      artifact = await this.prisma.releaseArtifact.findFirst({
        where: { id: artifactId, releaseId }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "安装包信息暂时不可用，请稍后重试。");
    }
    if (!artifact) {
      throw new NotFoundException("安装包不存在。");
    }
    let siblings: any[];
    try {
      siblings = await this.prisma.releaseArtifact.findMany({
        where: { releaseId },
        orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "安装包列表暂时不可用，请稍后重试。");
    }
    let nextPrimary = artifact.isPrimary ? siblings.find((item) => item.id !== artifactId) ?? null : null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const locked=await this.lockRelease(tx,releaseId);
        const actual=locked.artifacts.find(item=>item.id===artifactId);
        if(!actual)throw new NotFoundException("安装包已被删除");
        siblings=locked.artifacts;
        nextPrimary=actual.isPrimary?siblings.find(item=>item.id!==artifactId)??null:null;

        await tx.releaseArtifact.delete({
          where: { id: artifactId }
        });
        if (actual.storedFilePath) await this.files.enqueue(path.resolve(releaseArtifactStorageRoot(),actual.storedFilePath), "删除安装包", tx);
        if (nextPrimary) {
          await tx.releaseArtifact.update({
            where: { id: nextPrimary.id },
            data: { isPrimary: true }
          });
        }
      });
    } catch (error) {
      throwLocalSaveAsServiceUnavailable(error, "安装包信息删除失败，请刷新发布中心后重试。");
    }
    const fallbackArtifacts = siblings
      .filter((item) => item.id !== artifactId)
      .map((item) =>
        nextPrimary && item.id === nextPrimary.id
          ? this.fallbackArtifactFromCreate({ ...item, isPrimary: true, updatedAt: new Date() })
          : this.fallbackArtifactFromCreate(item)
      );
    return this.getAdminReleaseBestEffort(
      releaseId,
      this.buildArtifactMutationFallback(release, fallbackArtifacts, { replaceArtifacts: true }),
      "delete release artifact response refresh"
    ).finally(() => this.publishReleaseCenterUpdatedBestEffort());
  }

  async getReleaseArtifactDownloadDescriptor(artifactId: string) {
    let artifact: any;
    try {
      artifact = await this.prisma.releaseArtifact.findUnique({
        where: { id: artifactId },
        include: { release: true }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "安装包下载信息暂时不可用，请稍后重试。");
    }
    if (!artifact || artifact.source !== "uploaded" || !artifact.storedFilePath || artifact.release.status !== "published") {
      throw new NotFoundException("安装包不存在。");
    }
    await this.assertStoredReleaseArtifactReadable(artifact);
    const absolutePath = resolveReleaseArtifactAbsolutePath(artifact.storedFilePath);
    return {
      absolutePath,
      fileName: artifact.fileName ?? path.basename(absolutePath)
    };
  }

  async checkClientUpdate(input: ClientUpdateCheckDto): Promise<ClientUpdateCheckResultDto> {
    const effectiveChannel = normalizeReleaseChannel(input.channel);
    let releases: ReleaseRowLike[];
    if (Object.prototype.hasOwnProperty.call(this, "findLatestPublishedRelease")) {
      const latestRelease = await this.findLatestPublishedRelease(effectiveChannel, input.platform);
      releases = latestRelease ? [latestRelease] : [];
    } else {
      releases = await this.findPublishedReleaseCandidates(effectiveChannel, input.platform);
    }
    const latestPublishedRelease = releases[0] ?? null;
    if (!latestPublishedRelease) {
      return {
        hasUpdate: false,
        forceUpgrade: false,
        blockedByMinimumVersion: false,
        forcedByRelease: false,
        updateRequirement: "optional",
        currentVersion: input.currentVersion,
        latestVersion: input.currentVersion,
        minimumVersion: input.currentVersion,
        platform: input.platform,
        channel: effectiveChannel,
        changelog: [],
        deliveryMode: "none",
        recommendedArtifact: null,
        downloadUrl: null,
        fileName: null,
        fileSizeBytes: null,
        fileHash: null,
        publishedAt: null
      };
    }

    const preferredArtifactType = input.platform === "windows" ? "setup.exe" : input.artifactType ?? null;
    const fallbackDeliveryMode = preferredArtifactType
      ? defaultDeliveryModeForArtifact(preferredArtifactType)
      : defaultDeliveryModeForPlatform(input.platform);

    // Only the stable line can require an update. A beta build is always optional
    // for testers, so its own force flag and minimum version never block anyone;
    // testers are forced only when the stable line itself forces the update.
    const stableLine = releases.find((release) =>
      normalizeReleaseChannel(release.channel) === "stable" && compareSemver(release.minimumVersion, release.version) <= 0
    ) ?? null;

    for (const release of releases) {
      if (compareSemver(release.minimumVersion, release.version) > 0) {
        continue;
      }
      const releaseChannel = normalizeReleaseChannel(release.channel);
      const requirementSource = releaseChannel === "stable" ? release : stableLine;
      const minimumVersion = requirementSource?.minimumVersion ?? input.currentVersion;
      const mustUpgrade = compareSemver(input.currentVersion, minimumVersion) < 0;
      const forcedByRelease = Boolean(
        requirementSource?.forceUpgrade && compareSemver(requirementSource.version, input.currentVersion) > 0
      );
      // A beta can inherit a stable requirement it cannot meet (e.g. the newest
      // stable has no artifact for this client); installing it would loop forever.
      const requiredVersion = forcedByRelease ? requirementSource!.version : mustUpgrade ? minimumVersion : null;
      if (requiredVersion && compareSemver(release.version, requiredVersion) < 0) {
        continue;
      }

      let resolvedArtifact = await this.pickClientUsableArtifact(
        release.artifacts,
        input.platform,
        preferredArtifactType,
        input.clientMirrorPrefix ?? null
      );
      if (!resolvedArtifact) {
        continue;
      }

      // Old clients cannot acquire the new updater retroactively. Hand them the
      // signed installer as a one-time external upgrade, never another ZIP job.
      if (input.platform === "windows" && input.artifactType !== "setup.exe") {
        resolvedArtifact = { ...resolvedArtifact, type: "external", deliveryMode: "external_download" };
      }
      const latestVersionComparison = compareSemver(release.version, input.currentVersion);
      const latestBuild = parseArtifactBuildNumber(resolvedArtifact);
      // Only clients that report their build can take a newer build of the same
      // version; everyone else keeps the version-only comparison.
      const newerBuild = latestVersionComparison === 0
        && typeof input.currentBuild === "number" && input.currentBuild > 0
        && latestBuild !== null && latestBuild > input.currentBuild;

      if (latestVersionComparison <= 0 && !mustUpgrade && !newerBuild) {
        return {
          hasUpdate: false,
          forceUpgrade: false,
          blockedByMinimumVersion: false,
          forcedByRelease: false,
          updateRequirement: "optional",
          currentVersion: input.currentVersion,
          latestVersion: input.currentVersion,
          minimumVersion,
          platform: input.platform,
          channel: effectiveChannel,
          releaseChannel,
          latestBuild,
          changelog: release.changelog,
          deliveryMode: (resolvedArtifact?.deliveryMode as ClientUpdateCheckResultDto["deliveryMode"] | undefined)
            ?? fallbackDeliveryMode,
          recommendedArtifact: resolvedArtifact ? toAdminReleaseArtifactRecord(resolvedArtifact, false) : null,
          downloadUrl: null,
          fileName: null,
          fileSizeBytes: null,
          fileHash: null,
          publishedAt: release.publishedAt?.toISOString() ?? null
        };
      }

      return {
        hasUpdate: latestVersionComparison > 0 || newerBuild,
        forceUpgrade: mustUpgrade || forcedByRelease,
        blockedByMinimumVersion: mustUpgrade,
        forcedByRelease,
        updateRequirement: mustUpgrade ? "required_minimum" : forcedByRelease ? "required_release" : "optional",
        currentVersion: input.currentVersion,
        latestVersion: release.version,
        minimumVersion,
        platform: input.platform,
        channel: effectiveChannel,
        releaseChannel,
        latestBuild,
        changelog: release.changelog,
        deliveryMode: (resolvedArtifact?.deliveryMode as ClientUpdateCheckResultDto["deliveryMode"] | undefined)
          ?? fallbackDeliveryMode,
        recommendedArtifact: resolvedArtifact
          ? { ...toAdminReleaseArtifactRecord(resolvedArtifact, false), ...(await this.installerMirrorDownloadUrls(resolvedArtifact)) }
          : null,
        downloadUrl: resolvedArtifact?.downloadUrl ?? null,
        fileName: resolvedArtifact?.fileName ?? null,
        fileSizeBytes: resolvedArtifact?.fileSizeBytes?.toString() ?? null,
        fileHash: resolvedArtifact?.fileHash ?? null,
        publishedAt: release.publishedAt?.toISOString() ?? null
      };
    }

    return {
      hasUpdate: false,
      forceUpgrade: false,
      blockedByMinimumVersion: false,
      forcedByRelease: false,
      updateRequirement: "optional",
      currentVersion: input.currentVersion,
      latestVersion: input.currentVersion,
      minimumVersion: latestPublishedRelease.minimumVersion,
      platform: input.platform,
      channel: effectiveChannel,
      changelog: latestPublishedRelease.changelog,
      deliveryMode: fallbackDeliveryMode,
      recommendedArtifact: null,
      downloadUrl: null,
      fileName: null,
      fileSizeBytes: null,
      fileHash: null,
      publishedAt: latestPublishedRelease.publishedAt?.toISOString() ?? null
    };
  }

  // Same visibility as the update check: stable clients see stable releases,
  // testers also see betas. Newest version first.
  async listClientReleaseHistory(input: { platform: ClientUpdateCheckDto["platform"]; channel?: ReleaseChannel | null; limit?: number | null }): Promise<ClientReleaseHistoryItemDto[]> {
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 30), 1), 50);
    const releases = await this.findPublishedReleaseCandidates(normalizeReleaseChannel(input.channel), input.platform);
    return releases.slice(0, limit).map((release) => ({
      version: release.version,
      releaseChannel: normalizeReleaseChannel(release.channel),
      title: release.displayTitle?.trim() || release.version,
      build: (() => { const primary = pickPrimaryReleaseArtifact(release.artifacts, null); return primary ? parseArtifactBuildNumber(primary) : null; })(),
      changelog: release.changelog,
      publishedAt: release.publishedAt?.toISOString() ?? null
    }));
  }

  async findLatestPublishedRelease(channel: ReleaseChannel, platform?: ClientUpdateCheckDto["platform"]) {
    return (await this.findPublishedReleaseCandidates(channel, platform))[0] ?? null;
  }

  private async findPublishedReleaseCandidates(channel: ReleaseChannel, platform?: ClientUpdateCheckDto["platform"]) {
    let rows: ReleaseRowLike[];
    try {
      rows = await this.prisma.release.findMany({
        where: {
          channel: { in: releaseChannelsVisibleTo(channel) },
          status: "published",
          ...(platform ? { platform } : {})
        },
        include: {
          artifacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
          }
        }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "已发布版本查询暂时不可用，请稍后重试。");
    }

    if (rows.length === 0) {
      return [];
    }

    return rows.sort((left, right) => {
      const versionDiff = compareSemver(right.version, left.version);
      if (versionDiff !== 0) {
        return versionDiff;
      }
      return (right.publishedAt?.getTime() ?? 0) - (left.publishedAt?.getTime() ?? 0);
    });
  }

  private async assertReleasePublishable(releaseId: string) {
    let release: ReleaseRowLike | null;
    try {
      release = await this.prisma.release.findUnique({
        where: { id: releaseId },
        include: {
          artifacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
          }
        }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "发布前检查暂时不可用，请稍后重试。");
    }
    if (!release) {
      throw new NotFoundException("发布记录不存在。");
    }
    this.assertReleaseRecordMutable(release);
    const primaryArtifact = release.artifacts.find((item) => item.isPrimary) ?? release.artifacts[0];
    if (!primaryArtifact) {
      throw new BadRequestException("发布前请至少添加一个安装包。");
    }
    let lastArtifactError: unknown = null;
    const publishArtifacts = release.platform === "windows"
      ? release.artifacts.filter(artifact => fromPrismaReleaseArtifactType(artifact.type) === "setup.exe")
      : release.artifacts;
    if (!publishArtifacts.length) throw new BadRequestException("Windows 发布需要签名的 EXE 安装包，不能继续发布旧 ZIP。");
    for (const artifact of publishArtifacts) {
      try {
        assertReleaseArtifactClientUsable(artifact, release.platform as PlatformTarget);
        await this.assertStoredReleaseArtifactReadable(artifact);
        await this.assertReleaseArtifactContentMatchesMetadata(
          artifact,
          release.platform as PlatformTarget
        );
        lastArtifactError = null;
        if (release.platform !== "windows") break;
      } catch (error) {
        // Every advertised Windows installer must be verified; a valid secondary
        // package must not hide a broken primary signature.
        if (release.platform === "windows") throw error;
        lastArtifactError = error;
      }
    }
    if (lastArtifactError) {
      throw new BadRequestException(
        `当前发布没有可供客户端下载的 ${release.platform} 安装包：${readReleaseErrorMessage(lastArtifactError)}`
      );
    }
    assertMinimumVersionNotAboveRelease(release.version, release.minimumVersion);
  }


  private async assertReleaseArtifactContentMatchesMetadata(
    artifact: ReleaseRowLike["artifacts"][number],
    platform: PlatformTarget
  ) {
    const expectedSize = artifact.fileSizeBytes;
    const expectedHash = normalizeReleaseArtifactFileHash(artifact.fileHash);
    if (expectedSize === null || expectedSize === undefined || expectedSize <= 0n) {
      throw new BadRequestException("安装包缺少可验证的文件大小。");
    }

    let absolutePath: string;
    let actualSize: bigint;
    let actualHash: string;
    let cleanup: (() => Promise<void>) | null = null;

    try {
      if (artifact.source === "uploaded") {
        if (!artifact.storedFilePath) {
          throw new BadRequestException("上传型安装包缺少已保存文件。");
        }
        absolutePath = resolveReleaseArtifactAbsolutePath(artifact.storedFilePath);
        const fs = await import("node:fs/promises");
        const stat = await fs.stat(absolutePath);
        actualSize = BigInt(stat.size);
        actualHash = await calculateUploadedReleaseArtifactSha256(absolutePath);
      } else {
        const downloaded = await this.downloadExternalReleaseArtifactForValidation(artifact.downloadUrl);
        absolutePath = downloaded.absolutePath;
        actualSize = downloaded.fileSizeBytes;
        actualHash = downloaded.fileHash.toLowerCase();
        cleanup = downloaded.cleanup;
      }

      if (actualSize !== expectedSize) {
        throw new BadRequestException(
          `安装包实际大小与填写值不一致：填写 ${expectedSize} 字节，实际 ${actualSize} 字节。`
        );
      }
      if (expectedHash && actualHash !== expectedHash) {
        throw new BadRequestException("安装包实际 SHA-256 与填写值不一致。");
      }

      if (platform === "windows" && fromPrismaReleaseArtifactType(artifact.type) === "setup.exe") {
        await verifyUpdaterSignature(absolutePath, artifact.updaterSignature);
      }
      if (
        platform === "windows" &&
        fromPrismaReleaseArtifactType(artifact.type) === "zip" &&
        artifact.deliveryMode === "desktop_full_replace"
      ) {
        await assertWindowsFullUpdateZipContents(absolutePath);
      }
    } finally {
      if (cleanup) {
        await cleanup().catch((error) => {
          this.logger.warn(
            `External release validation temp-file cleanup failed: ${error instanceof Error ? error.message : String(error)}`
          );
        });
      }
    }
  }

  private downloadExternalReleaseArtifactForValidation(rawUrl: string) {
    return downloadExternalReleaseArtifactFileStrict(rawUrl);
  }

  private async pickClientUsableArtifact(
    artifacts: ReleaseRowLike["artifacts"],
    platform: PlatformTarget,
    preferredType?: ReleaseArtifactType | null,
    clientMirrorPrefix?: string | null
  ) {
    const globalMirror = await this.downloadMirrorService.getEffectiveConfig();
    const scopedArtifacts = preferredType
      ? artifacts.filter((item) => {
          const artifactType = fromPrismaReleaseArtifactType(item.type);
          return artifactType === preferredType || (preferredType !== "setup.exe" && artifactType === "external");
        })
      : artifacts;
    const preferred = pickPrimaryReleaseArtifact(scopedArtifacts, preferredType);
    const candidates = preferred
      ? [preferred, ...scopedArtifacts.filter((item) => item.id !== preferred.id)]
      : scopedArtifacts;
    for (const artifact of candidates) {
      try {
        assertReleaseArtifactClientUsable(artifact, platform);
        await this.assertStoredReleaseArtifactReadable(artifact);
        const resolvedArtifact = resolveReleaseArtifactForClient(artifact, clientMirrorPrefix ?? null, { defaultMirrorPrefix: releaseArtifactMirrorPrefix(artifact, globalMirror), allowClientMirror: globalMirror.allowClientMirror });
        return resolvedArtifact;
      } catch {
        if (clientMirrorPrefix?.trim()) {
          try {
            assertReleaseArtifactClientUsable(artifact, platform);
            await this.assertStoredReleaseArtifactReadable(artifact);
            const resolvedArtifact = resolveReleaseArtifactForClient(artifact, null, { defaultMirrorPrefix: releaseArtifactMirrorPrefix(artifact, globalMirror), allowClientMirror: globalMirror.allowClientMirror });
            return resolvedArtifact;
          } catch {
          }
        }
      }
    }
    return null;
  }

  private async assertStoredReleaseArtifactReadable(artifact: ReleaseRowLike["artifacts"][number]) {
    if (artifact.source !== "uploaded") {
      return;
    }
    if (!artifact.storedFilePath) {
      throw new BadRequestException("上传型安装包缺少已保存文件。");
    }
    const absolutePath = resolveReleaseArtifactAbsolutePath(artifact.storedFilePath);
    await ensureFileReadable(absolutePath);
  }

  private async assertUploadedReleaseArtifactValidForWindowsFullUpdate(input: {
    platform: PlatformTarget;
    type: ReleaseArtifactType;
    deliveryMode: UpdateDeliveryMode;
    absolutePath: string | null;
    fileName?: string | null;
    version: string;
  }) {
    if (input.platform !== "windows" || input.type !== "zip" || input.deliveryMode !== "desktop_full_replace") {
      return;
    }
    const fileName = input.fileName?.trim() || (input.absolutePath ? path.basename(input.absolutePath) : "");
    if (!fileName.toLowerCase().endsWith(".zip")) {
      throw new BadRequestException("Windows 静默全量更新只支持 ZIP。");
    }
    if (!input.absolutePath) {
      throw new BadRequestException("Windows 静默全量更新 ZIP 不可用。");
    }
    await ensureFileReadable(input.absolutePath);
  }

  private async lockRelease(tx: Prisma.TransactionClient, releaseId: string, allowPublished = false) {
    await tx.$queryRaw`SELECT id FROM "Release" WHERE id = ${releaseId} FOR UPDATE`;
    const release=await tx.release.findUnique({where:{id:releaseId},include:{artifacts:true}});
    if(!release)throw new NotFoundException("发布记录不存在");
    if(allowPublished)this.assertReleaseRecordMutable(release);else this.assertReleaseArtifactsMutable(release);
    return release;
  }

  /** Applies an edit under the release-line lock. Status only becomes
   * "published" under this lock, so a channel change validated here against
   * the persisted draft status cannot land on a release published meanwhile. */
  private async writeReleaseEdit(releaseId: string, nextChannel: ReleaseChannel | undefined, data: Prisma.ReleaseUpdateInput) {
    return this.withReleaseLineLock(releaseId, async tx => {
      if (nextChannel !== undefined) {
        const persisted = await tx.release.findUnique({ where: { id: releaseId }, select: { status: true, channel: true } });
        if (persisted && persisted.channel !== nextChannel && persisted.status !== "draft") {
          throw new BadRequestException("已发布版本不能直接切换通道；测试版验证通过后请使用“转为正式版”。");
        }
      }
      return tx.release.update({
        where: { id: releaseId },
        data,
        include: {
          artifacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
          }
        }
      });
    });
  }

  /** Serializes every change that can raise a platform's published line
   * (publishing, promotion) so promotion's "above current stable" rule is
   * checked against committed state rather than a stale read. */
  private async withReleaseLineLock<T>(releaseId: string, task: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async tx => {
      const release = await tx.release.findUnique({ where: { id: releaseId }, select: { platform: true } });
      if (!release) throw new NotFoundException("发布记录不存在。");
      const key = `chordv:release-line:${release.platform}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      return task(tx);
    });
  }

  private assertReleaseArtifactsMutable(release: { status: string }) {
    if (release.status !== "draft") {
      throw new BadRequestException("请先撤回发布，再编辑安装包。");
    }
  }

  private assertReleaseRecordMutable(release: { status: string }) {
    if (release.status === "archived") {
      throw new BadRequestException("已归档的发布记录只读。");
    }
  }

  private async prepareInitialExternalReleaseArtifact(
    platform: PlatformTarget,
    releaseId: string,
    input: CreateReleaseArtifactInputDto
  ) {
    const source = input.source ?? "external";
    if (source !== "external") {
      throw new BadRequestException("创建发布时只能直接添加外链安装包；如需上传文件，请先创建草稿再使用上传入口。");
    }
    assertReleaseArtifactTypeAllowed(platform, input.type);
    const deliveryMode = resolveReleaseArtifactDeliveryMode(platform, input.type, input.deliveryMode);
    assertExternalReleaseArtifactDownloadUrl(input.downloadUrl);
    const artifactId = createId("artifact");

    return {
      id: artifactId,
      releaseId,
      source,
      type: toPrismaReleaseArtifactType(input.type),
      deliveryMode,
      downloadUrl: input.downloadUrl.trim(),
      defaultMirrorPrefix: null,
      allowClientMirror: false,
      fileName: normalizeNullableText(input.fileName),
      storedFilePath: null,
      fileSizeBytes: normalizeOptionalReleaseFileSizeBytes((input as { fileSizeBytes?: string | number | null }).fileSizeBytes),
      fileHash: normalizeReleaseArtifactFileHash((input as { fileHash?: string | null }).fileHash),
            updaterSignature: normalizeUpdaterSignature(input.updaterSignature),
      isPrimary: true,
      isFullPackage: true
    };
  }

  private async prepareUploadedReleaseArtifactFile(
    releaseId: string,
    artifactId: string,
    file: UploadedReleaseFile,
    preferredFileName?: string | null
  ) {
    const finalFileName = sanitizeReleaseArtifactFileName(preferredFileName?.trim() || file.originalname || `${artifactId}.bin`);
    const storedFilePath = path.join(releaseId, artifactId, `${createId("file")}_${finalFileName}`);
    const absolutePath = resolveReleaseArtifactAbsolutePath(storedFilePath);

    try {
      const fs = await import("node:fs/promises");
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await moveUploadedFile(file.path, absolutePath);
      const fileHash = await calculateUploadedReleaseArtifactSha256(absolutePath);
      await this.files.deduplicate(absolutePath, fileHash, BigInt(file.size));

      return {
        absolutePath,
        storedFilePath,
        fileName: finalFileName,
        fileSizeBytes: BigInt(file.size),
        fileHash,
        downloadUrl: buildReleaseArtifactDownloadUrl(artifactId)
      };
    } catch (error) {
      await this.files.removeOrQueue(absolutePath, "安装包准备失败");
      throw mapUploadedFilePreparationError(error, "release artifact upload");
    }
  }

  private async getAdminReleaseBestEffort(releaseId: string, fallback: AdminReleaseRecordDto, label: string) {
    const refreshTask = this.getAdminRelease(releaseId);
    void refreshTask.catch((error) => {
      this.logger.warn(
        `Local release change saved, but delayed ${label} failed: ${error instanceof Error ? error.message : String(error)}`
      );
    });

    try {
      // Budget covers the waiting window only, so a slow refresh stops holding a
      // drain work item; the read keeps running for the background logger above.
      return await workLifecycle.awaitWithBudgetElse(refreshTask, RELEASE_RESPONSE_REFRESH_BUDGET_MS, () => {
        this.logger.warn(`Local release change saved, but ${label} exceeded ${RELEASE_RESPONSE_REFRESH_BUDGET_MS}ms.`);
        return fallback;
      });
    } catch (error) {
      this.logger.warn(
        `Local release change saved, but ${label} failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return fallback;
    }
  }

  private async createReleaseWithUniqueVersionGuard<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      if (isPrismaUniqueConstraintError(error)) {
        throw new ConflictException("该平台已存在这个版本号；正式版和测试版的版本号不能重复。");
      }
      throwLocalSaveAsServiceUnavailable(error, "发布记录保存失败，请刷新发布中心后重试。");
    }
  }

  private async getAdminRelease(releaseId: string): Promise<AdminReleaseRecordDto> {
    let row: ReleaseRowLike | null;
    try {
      row = await this.prisma.release.findUnique({
        where: { id: releaseId },
        include: {
          artifacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
          }
        }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "发布记录暂时不可用，请稍后重试。");
    }
    if (!row) {
      throw new NotFoundException("发布记录不存在。");
    }
    return toAdminReleaseRecord(row);
  }

  private buildArtifactMutationFallback(
    release: {
      id: string;
      platform: string;
      channel?: string;
      status: string;
      version: string;
      displayTitle?: string;
      changelog?: string[];
      minimumVersion: string;
      forceUpgrade?: boolean;
      publishedAt?: Date | null;
      createdAt?: Date;
      updatedAt?: Date;
      artifacts?: ReleaseFallbackArtifact[];
    },
    changedArtifacts: ReleaseFallbackArtifact[],
    options: { replaceArtifacts?: boolean } = {}
  ): AdminReleaseRecordDto {
    const now = new Date();
    const artifacts = options.replaceArtifacts
      ? changedArtifacts
      : mergeReleaseFallbackArtifacts(release.artifacts ?? [], changedArtifacts);
    return toAdminReleaseRecord({
      id: release.id,
      platform: release.platform,
      channel: release.channel ?? "stable",
      version: release.version,
      displayTitle: release.displayTitle ?? release.version,
      changelog: release.changelog ?? [],
      minimumVersion: release.minimumVersion,
      forceUpgrade: release.forceUpgrade ?? false,
      status: release.status,
      publishedAt: release.publishedAt ?? null,
      createdAt: release.createdAt ?? now,
      updatedAt: release.updatedAt ?? now,
      artifacts
    });
  }

  private fallbackArtifactFromCreate(row: ReleaseFallbackArtifact): ReleaseFallbackArtifact {
    return row;
  }

  private async cleanupFailedReleaseArtifactUpload(absolutePath: string | null, label: string) {
    if (absolutePath) await this.files.removeOrQueue(absolutePath, label);
  }

  private async ensureReleaseExists(releaseId: string) {
    let row: any;
    try {
      row = await this.prisma.release.findUnique({
        where: { id: releaseId },
        select: {
          id: true,
          platform: true,
          channel: true,
          status: true,
          version: true,
          displayTitle: true,
          changelog: true,
          minimumVersion: true,
          forceUpgrade: true,
          publishedAt: true,
          createdAt: true,
          updatedAt: true,
          artifacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }]
          }
        }
      });
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "发布记录暂时不可用，请稍后重试。");
    }
    if (!row) {
      throw new NotFoundException("发布记录不存在。");
    }
    return row;
  }
}

function inferUploadedReleaseArtifactType(
  platform: PlatformTarget,
  fileName: string | null | undefined,
  fallbackType: ReleaseArtifactType
): ReleaseArtifactType {
  if (platform !== "windows") {
    return fallbackType;
  }
  const normalized = fileName?.trim().toLowerCase() ?? "";
  if (normalized.endsWith(".exe")) return "setup.exe";
  if (normalized.endsWith(".zip")) {
    return "zip";
  }
  return fallbackType;
}

function inferExternalReleaseArtifactType(
  platform: PlatformTarget,
  downloadUrl: string,
  fallbackType: ReleaseArtifactType
): ReleaseArtifactType {
  const pathname = inferUrlPathname(downloadUrl);
  if (platform === "windows") {
    if (pathname.endsWith(".exe")) return "setup.exe";
    if (pathname.endsWith(".zip")) {
      return "zip";
    }
    return "external";
  }
  if (platform === "macos") {
    return pathname.endsWith(".dmg") ? "dmg" : fallbackType;
  }
  if (platform === "android") {
    return pathname.endsWith(".apk") ? "apk" : fallbackType;
  }
  return pathname.endsWith(".ipa") ? "ipa" : fallbackType;
}

function isClearlyNonZipWindowsDownloadUrl(downloadUrl: string) {
  const pathname = inferUrlPathname(downloadUrl);
  return pathname.endsWith(".exe") || pathname.endsWith(".dmg") || pathname.endsWith(".apk") || pathname.endsWith(".ipa");
}

function assertUploadedReleaseArtifactFileAllowed(platform: PlatformTarget, fileName: string | null | undefined) {
  if (platform !== "windows") {
    return;
  }
  const normalized = fileName?.trim().toLowerCase() ?? "";
  if (!normalized.endsWith(".exe")) {
    throw new BadRequestException("Windows 新发布请上传签名的 EXE 安装包。");
  }
}

function inferUrlPathname(downloadUrl: string) {
  try {
    return new URL(downloadUrl.trim()).pathname.toLowerCase();
  } catch {
    return downloadUrl.trim().toLowerCase();
  }
}

function assertMinimumVersionNotAboveRelease(version: string, minimumVersion: string) {
  if (compareSemver(minimumVersion, version) > 0) {
    throw new BadRequestException("最低可用版本不能高于发布版本。");
  }
}

function isPrismaUniqueConstraintError(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function mapUploadedFilePreparationError(error: unknown, label: string) {
  if (error instanceof BadRequestException || error instanceof NotFoundException || error instanceof ConflictException) {
    return error;
  }
  const code = readErrorCode(error);
  if (code === "ENOSPC" || code === "EACCES" || code === "EPERM") {
    return new ServiceUnavailableException(`${translateReleaseUploadPreparationLabel(label)}存储暂不可用，请检查服务器磁盘空间或目录权限。`);
  }
  if (code === "ENOENT") {
    return new BadRequestException(`${translateReleaseUploadPreparationLabel(label)}临时文件不存在，请重新选择文件后再上传。`);
  }
  return new ServiceUnavailableException(`${translateReleaseUploadPreparationLabel(label)}文件处理失败，请稍后重试。`);
}

function readErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : null;
}

function readReleaseErrorMessage(error: unknown) {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : String(error);
}

function assertExternalReleaseArtifactDownloadUrl(rawUrl: string) {
  const normalized = rawUrl.trim();
  if (!normalized || !/^https?:\/\//i.test(normalized)) {
    throw new BadRequestException("外链安装包下载地址必须是完整的 http/https 地址。");
  }
}

function translateReleaseUploadPreparationLabel(label: string) {
  if (label === "release artifact upload") {
    return "安装包上传";
  }
  return label;
}

function mergeReleaseFallbackArtifacts(
  currentArtifacts: ReleaseFallbackArtifact[],
  changedArtifacts: ReleaseFallbackArtifact[]
) {
  const changedById = new Map(changedArtifacts.map((artifact) => [artifact.id, artifact]));
  const changedHasPrimary = changedArtifacts.some((artifact) => artifact.isPrimary);
  const merged = currentArtifacts.map((artifact) => {
    const changed = changedById.get(artifact.id);
    if (changed) {
      changedById.delete(artifact.id);
      return changed;
    }
    return changedHasPrimary ? { ...artifact, isPrimary: false } : artifact;
  });
  merged.push(...changedById.values());
  return merged.sort((left, right) => {
    if (left.isPrimary !== right.isPrimary) {
      return left.isPrimary ? -1 : 1;
    }
    return left.createdAt.getTime() - right.createdAt.getTime();
  });
}

/**
 * 单一下载地址（旧客户端只用 downloadUrl）的镜像前缀：管理员以前保存过镜像就照旧用它，与本 PR 之前一致，
 * 只能经那个代理下载的用户不会被换成公共镜像。没保存过时，固定标签且登记了 SHA256 的 GitHub 外链才套
 * 内置公共镜像（公共镜像是第三方，客户端必须能按哈希校验）；其他外链（含 releases/latest）保持原地址。
 * 新客户端另有 mirrorDownloadUrls（内置镜像在前、保存的代理在后），测速后选最快的。
 */
export function releaseArtifactMirrorPrefix(
  artifact: { downloadUrl?: string | null; fileHash?: string | null },
  mirror: { defaultMirrorPrefix: string | null; legacyMirrorPrefix: string | null }
) {
  if (mirror.legacyMirrorPrefix) return mirror.legacyMirrorPrefix;
  return pinnedGithubReleaseAssetUrl(artifact.downloadUrl) && artifact.fileHash?.trim()
    ? mirror.defaultMirrorPrefix
    : null;
}
