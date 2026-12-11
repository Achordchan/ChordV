import { Injectable, Logger } from "@nestjs/common";
import type {
  AdminDownloadMirrorConfigDto,
  UpdateAdminDownloadMirrorConfigInputDto
} from "@chordv/shared";
import { PrismaService } from "./prisma.service";
import { throwLocalReadAsServiceUnavailable, throwLocalSaveAsServiceUnavailable } from "./prisma-error.utils";
import { DEFAULT_GITHUB_MIRROR_PREFIXES } from "./github-mirror";

export const DOWNLOAD_MIRROR_SETTING_KEY = "download-mirror";

type StoredDownloadMirrorConfig = {
  defaultMirrorPrefix?: string | null;
  allowClientMirror?: boolean;
  useMirrorForSystemUpdate?: boolean;
};

export type EffectiveDownloadMirrorConfig = {
  defaultMirrorPrefix: string | null;
  allowClientMirror: boolean;
  /**
   * Whether the BACKEND routes its own update downloads through the mirror.
   *
   * One prefix serves two consumers with opposite needs: desktop clients fetching
   * runtime components (Xray, geo data) straight from GitHub, and this server
   * fetching its own release archives. A deployment whose server sits outside the
   * network the mirror exists to work around gains nothing from that hop and pays
   * for it — while its clients still need the mirror. This flag separates them.
   *
   * Defaults to TRUE: existing deployments route self-updates through the mirror
   * today, and silently moving them to a direct fetch could strand a server that
   * genuinely cannot reach the origin.
   */
  useMirrorForSystemUpdate: boolean;
  updatedAt: Date | null;
};

@Injectable()
export class DownloadMirrorService {
  private readonly logger = new Logger(DownloadMirrorService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getAdminConfig(): Promise<AdminDownloadMirrorConfigDto> {
    const config = await this.loadEffectiveConfig();
    return {
      defaultMirrorPrefix: config.defaultMirrorPrefix,
      allowClientMirror: config.allowClientMirror,
      useMirrorForSystemUpdate: config.useMirrorForSystemUpdate,
      updatedAt: config.updatedAt ? config.updatedAt.toISOString() : null
    };
  }

  /**
   * 下载镜像统一用内置的公共 GitHub 加速镜像（DEFAULT_GITHUB_MIRROR_PREFIXES），后台不再提供编辑，
   * 客户端也不再允许自定义镜像。这里只保存“后台自更新是否也走镜像”这一个开关；旧请求带来的
   * defaultMirrorPrefix / allowClientMirror 一律忽略。
   */
  async updateAdminConfig(input: UpdateAdminDownloadMirrorConfigInputDto): Promise<AdminDownloadMirrorConfigDto> {
    const current = await this.loadEffectiveConfig();
    const nextUseForSystemUpdate =
      input.useMirrorForSystemUpdate !== undefined
        ? Boolean(input.useMirrorForSystemUpdate)
        : current.useMirrorForSystemUpdate;

    try {
      const saved = await this.prisma.systemSetting.upsert({
        where: { key: DOWNLOAD_MIRROR_SETTING_KEY },
        create: {
          key: DOWNLOAD_MIRROR_SETTING_KEY,
          value: { useMirrorForSystemUpdate: nextUseForSystemUpdate }
        },
        update: {
          value: { useMirrorForSystemUpdate: nextUseForSystemUpdate }
        }
      });
      return {
        defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
        allowClientMirror: false,
        useMirrorForSystemUpdate: nextUseForSystemUpdate,
        updatedAt: saved.updatedAt.toISOString()
      };
    } catch (error) {
      throwLocalSaveAsServiceUnavailable(error, "保存加速镜像配置失败。");
    }
  }

  async getEffectiveConfig(): Promise<EffectiveDownloadMirrorConfig> {
    return this.loadEffectiveConfig();
  }

  private async loadEffectiveConfig(): Promise<EffectiveDownloadMirrorConfig> {
    try {
      const row = await this.prisma.systemSetting.findUnique({
        where: { key: DOWNLOAD_MIRROR_SETTING_KEY }
      });
      const value = (row?.value ?? {}) as StoredDownloadMirrorConfig;
      return {
        // 以前保存的自定义镜像和“允许客户端自定义镜像”不再生效。
        defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
        allowClientMirror: false,
        // Absent means "written before this flag existed", which must keep the old
        // behaviour rather than silently changing where a server fetches updates.
        useMirrorForSystemUpdate: value.useMirrorForSystemUpdate !== false,
        updatedAt: row?.updatedAt ?? null
      };
    } catch (error) {
      this.logger.warn(`读取加速镜像配置失败，回退默认值：${error instanceof Error ? error.message : String(error)}`);
      try {
        throwLocalReadAsServiceUnavailable(error, "读取加速镜像配置失败。");
      } catch {
        return {
          defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
          allowClientMirror: false,
          useMirrorForSystemUpdate: true,
          updatedAt: null
        };
      }
      return {
        defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
        allowClientMirror: false,
        useMirrorForSystemUpdate: true,
        updatedAt: null
      };
    }
  }
}

export function normalizeMirrorPrefixList(value: string | null | undefined) {
  if (!value) return null;
  const items = value
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) return null;
  return items.join("\n");
}
