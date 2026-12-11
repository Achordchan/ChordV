import { publicSiteOrigin } from "../common/site-address.context";
import type { Request, Response } from "express";
import { ReportNodeProbesDto } from "./report-node-probes.dto";
import { ClientAccessService } from "../common/client-access.service";
import { Body, Req, Res, Controller, Delete, Get, Headers, Param, Patch, Post, Query, Sse, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { Type } from "class-transformer";
import { FileInterceptor } from "@nestjs/platform-express";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { diskStorage } from "multer";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type {
  ConnectionMode,
  ClientRoutingRuleAction,
  PlatformTarget,
  ReleaseArtifactType,
  ReleaseChannel,
  RuntimeComponentArchitecture,
  RuntimeComponentKind,
  RuntimeDownloadFailureReason
} from "@chordv/shared";
import { ClientAuthGuard } from "../common/client-auth.guard";
import { LegacyClientTicketWriteGuard } from "../common/legacy-support-tickets.guard";
import { RuntimeComponentsService } from "../common/runtime-components.service";
import { UploadedTempFileCleanupInterceptor } from "../common/uploaded-temp-file-cleanup.interceptor";
import { SUPPORT_TICKET_ATTACHMENT_MAX_BYTES } from "../common/upload-limits";
import { ClientService } from "./client.service";
import { isPresencePingDeclared } from "../common/client-presence.service";

type UploadedTicketAttachmentFile = {
  path: string;
  originalname: string;
  mimetype: string;
  size: number;
};

type MulterCallback = (error: Error | null, filename: string) => void;

class ConnectDto {
  @IsString()
  @IsNotEmpty()
  nodeId!: string;

  @IsString()
  @IsIn(["global", "rule", "direct"])
  mode!: ConnectionMode;

  @IsString()
  @IsOptional()
  strategyGroupId?: string;
}

class SessionLeaseDto {
  @IsString()
  @IsNotEmpty()
  sessionId!: string;
}

class RuntimeQueryDto {
  @IsString()
  @IsOptional()
  sessionId?: string;
}

class ProbeNodesDto {
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  nodeIds!: string[];
}

class TauriUpdateQueryDto {
  @IsString()
  @MaxLength(64)
  @Matches(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/)
  currentVersion!: string;

  @IsOptional()
  @IsIn(["stable", "beta"])
  channel?: ReleaseChannel;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(999_999_999)
  currentBuild?: number;
}

class UpdateCheckDto {
  @IsString()
  @IsNotEmpty()
  currentVersion!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999_999_999)
  currentBuild?: number | null;

  @IsString()
  @IsIn(["macos", "windows", "android", "ios"])
  platform!: PlatformTarget;

  @IsString()
  @IsIn(["stable", "beta"])
  channel!: ReleaseChannel;

  @IsOptional()
  @IsString()
  @IsIn(["dmg", "app", "exe", "setup.exe", "zip", "apk", "ipa", "external"])
  artifactType?: ReleaseArtifactType | null;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  clientMirrorPrefix?: string | null;
}

class ReleaseHistoryQueryDto {
  @IsString()
  @IsIn(["macos", "windows", "android", "ios"])
  platform!: PlatformTarget;

  @IsOptional()
  @IsString()
  @IsIn(["stable", "beta"])
  channel?: ReleaseChannel;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

class CreateRoutingRuleDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  value!: string;

  @IsString()
  @IsIn(["proxy", "direct"])
  action!: ClientRoutingRuleAction;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

class UpdateRoutingRuleDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  value?: string;

  @IsOptional()
  @IsString()
  @IsIn(["proxy", "direct"])
  action?: ClientRoutingRuleAction;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

class VersionQueryDto {
  @IsOptional()
  @IsString()
  @IsIn(["macos", "windows", "android", "ios"])
  platform?: PlatformTarget;
}

class RuntimeComponentsPlanDto {
  @IsString()
  @IsIn(["macos", "windows", "android", "ios"])
  platform!: PlatformTarget;

  @IsString()
  @IsIn(["x64", "arm64"])
  architecture!: RuntimeComponentArchitecture;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  clientMirrorPrefix?: string | null;

  /** 新客户端声明会先校验 Xray 压缩包哈希再解压；只有这样才给它下发 Xray 的公共镜像地址。 */
  @IsOptional()
  @IsString()
  @IsIn(["1", "true"])
  xrayArchiveSha256?: string;
}

class RuntimeComponentFailureDto {
  @IsOptional()
  @IsString()
  componentId?: string | null;

  @IsString()
  @IsIn(["macos", "windows", "android", "ios"])
  platform!: PlatformTarget;

  @IsString()
  @IsIn(["x64", "arm64"])
  architecture!: RuntimeComponentArchitecture;

  @IsString()
  @IsIn(["xray", "geoip", "geosite"])
  kind!: RuntimeComponentKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  reason!: RuntimeDownloadFailureReason | string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  effectiveUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  appVersion?: string | null;
}

class CreateSupportTicketDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  body!: string;
}

class UploadedSupportTicketAttachmentReferenceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  uploadToken!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  providerFileId?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  mimeType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  fileSizeBytes?: string | null;
}

class ReplySupportTicketDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  body?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => UploadedSupportTicketAttachmentReferenceDto)
  attachment?: UploadedSupportTicketAttachmentReferenceDto | null;
}

class ReplySupportTicketAttachmentDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  body?: string | null;
}

class MarkAnnouncementsReadDto {
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  announcementIds!: string[];

  @IsString()
  @IsIn(["seen", "ack"])
  action!: "seen" | "ack";
}

@Controller("client")
export class ClientController {
  constructor(
    private readonly clientService: ClientService,
    private readonly runtimeComponentsService: RuntimeComponentsService,
    private readonly clientAccessService: ClientAccessService
  ) {}

  @Get("bootstrap")
  @UseGuards(ClientAuthGuard)
  getBootstrap(@Query() query: VersionQueryDto, @Headers("authorization") authorization?: string) {
    return this.clientService.getBootstrap(authorization, query.platform);
  }

  @Get("subscription")
  @UseGuards(ClientAuthGuard)
  getSubscription(@Headers("authorization") authorization?: string) {
    return this.clientService.getSubscription(authorization);
  }

  @Get("nodes")
  @UseGuards(ClientAuthGuard)
  getNodes(@Headers("authorization") authorization?: string) {
    return this.clientService.getNodes(authorization);
  }

  @Post("nodes/probe-results")
  @UseGuards(ClientAuthGuard)
  reportNodeProbes(@Body() body: ReportNodeProbesDto, @Headers("authorization") authorization?: string) {
    return this.clientAccessService.reportClientNodeProbes(body.results, authorization);
  }

  @Post("nodes/probe")
  @UseGuards(ClientAuthGuard)
  probeNodes(@Body() body: ProbeNodesDto, @Headers("authorization") authorization?: string) {
    return this.clientService.probeNodes(body.nodeIds ?? [], authorization);
  }

  @Get("policies")
  @UseGuards(ClientAuthGuard)
  getPolicies() {
    return this.clientService.getPolicies();
  }

  @Get("announcements")
  @UseGuards(ClientAuthGuard)
  getAnnouncements(@Headers("authorization") authorization?: string) {
    return this.clientService.getAnnouncements(authorization);
  }

  @Post("announcements/read")
  @UseGuards(ClientAuthGuard)
  markAnnouncementsRead(@Body() body: MarkAnnouncementsReadDto, @Headers("authorization") authorization?: string) {
    return this.clientService.markAnnouncementsRead(body, authorization);
  }

  @Get("version")
  getVersion(@Query() query: VersionQueryDto) {
    return this.clientService.getVersion(query.platform);
  }

  @Get("ping")
  @UseGuards(ClientAuthGuard)
  ping(@Headers("authorization") authorization?: string) {
    return this.clientService.ping(authorization);
  }

  @Get("update/tauri")
  async tauriUpdate(@Query() query: TauriUpdateQueryDto, @Req() request: Request, @Res() response: Response) {
    const result = await this.clientService.checkUpdate({ currentVersion: query.currentVersion, currentBuild: query.currentBuild ?? null, platform: "windows", channel: query.channel ?? "stable", artifactType: "setup.exe" });
    const artifact = result.recommendedArtifact;
    response.setHeader("Cache-Control", "no-store");
    if (!result.hasUpdate || !artifact?.updaterSignature || !result.downloadUrl) {
      return response.status(204).send();
    }
    const origin = publicSiteOrigin() || `${request.protocol}://${request.get("host")}`;
    const downloadUrl = new URL(result.downloadUrl, origin).toString();
    const originDownloadUrl = new URL(artifact.originDownloadUrl ?? result.downloadUrl, origin).toString();
    // Build metadata only for clients that reported a build: their comparator
    // understands it, and older updaters keep seeing the plain version.
    const version = query.currentBuild && result.latestBuild ? `${result.latestVersion}+${result.latestBuild}` : result.latestVersion;
    return response.json({ version, notes: result.changelog.join("\n"),
      url: downloadUrl, originDownloadUrl,
      ...(artifact.mirrorDownloadUrls?.length ? { mirrorDownloadUrls: artifact.mirrorDownloadUrls } : {}),
      signature: artifact.updaterSignature,
      fileSizeBytes: result.fileSizeBytes, fileHash: result.fileHash });
  }

  @Post("update/check")
  checkUpdate(@Body() body: UpdateCheckDto, @Headers("authorization") authorization?: string) {
    // 公开接口；已登录客户端带着登录凭证来检查更新时，顺带记录其版本供后台查看。
    return this.clientService.checkUpdate(body, authorization);
  }

  @Get("releases/history")
  getReleaseHistory(@Query() query: ReleaseHistoryQueryDto) {
    return this.clientService.listReleaseHistory({ platform: query.platform, channel: query.channel ?? "stable", limit: query.limit ?? null });
  }

  @Get("routing-rules")
  @UseGuards(ClientAuthGuard)
  getRoutingRules(@Headers("authorization") authorization?: string) {
    return this.clientService.listRoutingRules(authorization);
  }

  @Post("routing-rules")
  @UseGuards(ClientAuthGuard)
  createRoutingRule(@Body() body: CreateRoutingRuleDto, @Headers("authorization") authorization?: string) {
    return this.clientService.createRoutingRule(body, authorization);
  }

  @Patch("routing-rules/:ruleId")
  @UseGuards(ClientAuthGuard)
  updateRoutingRule(
    @Param("ruleId") ruleId: string,
    @Body() body: UpdateRoutingRuleDto,
    @Headers("authorization") authorization?: string
  ) {
    return this.clientService.updateRoutingRule(ruleId, body, authorization);
  }

  @Delete("routing-rules/:ruleId")
  @UseGuards(ClientAuthGuard)
  deleteRoutingRule(@Param("ruleId") ruleId: string, @Headers("authorization") authorization?: string) {
    return this.clientService.deleteRoutingRule(ruleId, authorization);
  }

  @Get("runtime-components/plan")
  getRuntimeComponentsPlan(@Query() query: RuntimeComponentsPlanDto) {
    return this.runtimeComponentsService.getClientRuntimeComponentsPlan({
      platform: query.platform,
      architecture: query.architecture,
      clientMirrorPrefix: query.clientMirrorPrefix ?? null,
      xrayArchiveSha256: query.xrayArchiveSha256 === "1" || query.xrayArchiveSha256 === "true"
    });
  }

  @Post("runtime-components/report-failure")
  @UseGuards(ClientAuthGuard)
  reportRuntimeComponentFailure(@Body() body: RuntimeComponentFailureDto, @Headers("authorization") authorization?: string) {
    return this.runtimeComponentsService.reportRuntimeComponentFailure(body, authorization);
  }

  @Get("runtime")
  @UseGuards(ClientAuthGuard)
  getRuntime(@Query() query: RuntimeQueryDto, @Headers("authorization") authorization?: string) {
    return this.clientService.getRuntime(query.sessionId, authorization);
  }

  // 自建工单只读保留：旧版客户端仍可查看历史工单；新建、回复、上传附件由 LegacyClientTicketWriteGuard 拒绝。
  @Get("tickets")
  @UseGuards(ClientAuthGuard)
  getTickets(@Headers("authorization") authorization?: string) {
    return this.clientService.listSupportTickets(authorization);
  }

  @Get("tickets/:ticketId")
  @UseGuards(ClientAuthGuard)
  getTicket(@Param("ticketId") ticketId: string, @Headers("authorization") authorization?: string) {
    return this.clientService.getSupportTicket(ticketId, authorization);
  }

  @Post("tickets/:ticketId/read")
  @UseGuards(ClientAuthGuard)
  markTicketRead(@Param("ticketId") ticketId: string, @Headers("authorization") authorization?: string) {
    return this.clientService.markSupportTicketRead(ticketId, authorization);
  }

  @Post("tickets")
  @UseGuards(ClientAuthGuard, LegacyClientTicketWriteGuard)
  createTicket(@Body() body: CreateSupportTicketDto, @Headers("authorization") authorization?: string) {
    return this.clientService.createSupportTicket(body, authorization);
  }

  @Post("tickets/:ticketId/replies")
  @UseGuards(ClientAuthGuard, LegacyClientTicketWriteGuard)
  replyTicket(
    @Param("ticketId") ticketId: string,
    @Body() body: ReplySupportTicketDto,
    @Headers("authorization") authorization?: string
  ) {
    return this.clientService.replySupportTicket(
      ticketId,
      {
        body: body.body,
        attachment: body.attachment
          ? {
              uploadToken: body.attachment.uploadToken,
              url: body.attachment.url,
              providerFileId: body.attachment.providerFileId ?? null,
              fileName: body.attachment.fileName,
              mimeType: body.attachment.mimeType,
              fileSizeBytes: body.attachment.fileSizeBytes ?? null
            }
          : null
      },
      authorization
    );
  }

  @Post("tickets/:ticketId/attachments/upload")
  @UseGuards(ClientAuthGuard, LegacyClientTicketWriteGuard)
  @UseInterceptors(
    UploadedTempFileCleanupInterceptor,
    FileInterceptor("file", {
      storage: diskStorage({
        destination: tmpdir(),
        filename: (_req: unknown, file: { originalname: string }, callback: MulterCallback) => {
          callback(null, `chordv-upload-${randomUUID()}${path.extname(file.originalname || "")}`);
        }
      }),
      limits: {
        fileSize: SUPPORT_TICKET_ATTACHMENT_MAX_BYTES
      }
    })
  )
  uploadTicketAttachment(
    @Param("ticketId") ticketId: string,
    @UploadedFile() file: UploadedTicketAttachmentFile | undefined,
    @Headers("authorization") authorization?: string
  ) {
    return this.clientService.uploadSupportTicketAttachment(ticketId, file, authorization);
  }

  @Post("tickets/:ticketId/attachments")
  @UseGuards(ClientAuthGuard, LegacyClientTicketWriteGuard)
  @UseInterceptors(
    UploadedTempFileCleanupInterceptor,
    FileInterceptor("file", {
      storage: diskStorage({
        destination: tmpdir(),
        filename: (_req: unknown, file: { originalname: string }, callback: MulterCallback) => {
          callback(null, `chordv-upload-${randomUUID()}${path.extname(file.originalname || "")}`);
        }
      }),
      limits: {
        fileSize: SUPPORT_TICKET_ATTACHMENT_MAX_BYTES
      }
    })
  )
  replyTicketWithAttachment(
    @Param("ticketId") ticketId: string,
    @Body() body: ReplySupportTicketAttachmentDto,
    @UploadedFile() file: UploadedTicketAttachmentFile | undefined,
    @Headers("authorization") authorization?: string
  ) {
    return this.clientService.replySupportTicketWithAttachment(ticketId, body, file, authorization);
  }

  @Post("session/connect")
  @UseGuards(ClientAuthGuard)
  connect(@Body() body: ConnectDto, @Headers("authorization") authorization?: string) {
    return this.clientService.connect(body.nodeId, body.mode, body.strategyGroupId, authorization);
  }

  @Post("session/heartbeat")
  @UseGuards(ClientAuthGuard)
  heartbeat(@Body() body: SessionLeaseDto, @Headers("authorization") authorization?: string) {
    return this.clientService.heartbeat(body.sessionId, authorization);
  }

  @Post("session/disconnect")
  @UseGuards(ClientAuthGuard)
  disconnect(@Body() body: SessionLeaseDto, @Headers("authorization") authorization?: string) {
    return this.clientService.disconnect(body.sessionId, authorization);
  }

  /**
   * 客户端事件推送流。新版客户端带 `?presence=ping` 声明：保持这条连接期间会约每 60 秒调用一次 /client/ping，
   * 服务端据此在客户端睡眠或断网（TCP 未正常关闭）后约 2～3 分钟内断开这条连接并记为离线；不带声明的旧客户端行为不变。
   */
  @Sse("events/stream")
  @UseGuards(ClientAuthGuard)
  streamEvents(
    @Headers("authorization") authorization?: string,
    @Headers("last-event-id") lastEventId?: string,
    @Query("presence") presence?: string
  ) {
    return this.clientService.streamEvents(authorization, lastEventId, { presencePing: isPresencePingDeclared(presence) });
  }

  @Sse("events")
  @UseGuards(ClientAuthGuard)
  streamEventsAlias(
    @Headers("authorization") authorization?: string,
    @Headers("last-event-id") lastEventId?: string,
    @Query("presence") presence?: string
  ) {
    return this.clientService.streamEvents(authorization, lastEventId, { presencePing: isPresencePingDeclared(presence) });
  }
}
