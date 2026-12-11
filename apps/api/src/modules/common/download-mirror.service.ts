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
  /**
   * 后台自更新用的镜像：沿用以前保存的自定义镜像（有的部署只能经它取到发布包），没有则用内置镜像。
   * 客户端下载不再读它，只用 defaultMirrorPrefix（固定为内置镜像）。
   */
  systemUpdateMirrorPrefix: string | null;
  /**
   * 以前在后台保存的自定义镜像（没有则 null）。只给非 GitHub 来源的旧式远程下载用：
   * 内置镜像只代理 GitHub，套在别的地址上会失效，这类部署仍需要它们原来配置的代理。
   */
  legacyMirrorPrefix: string | null;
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
   * 客户端也不再允许自定义镜像。这里只改“后台自更新是否也走镜像”这一个开关；旧请求带来的
   * defaultMirrorPrefix / allowClientMirror 一律忽略，已保存的值原样保留（后台自更新仍用保存的镜像）。
   */
  async updateAdminConfig(input: UpdateAdminDownloadMirrorConfigInputDto): Promise<AdminDownloadMirrorConfigDto> {
    const current = await this.loadEffectiveConfig();
    const stored = await this.readStoredConfig();
    const nextUseForSystemUpdate =
      input.useMirrorForSystemUpdate !== undefined
        ? Boolean(input.useMirrorForSystemUpdate)
        : current.useMirrorForSystemUpdate;
    const nextValue = { ...stored, useMirrorForSystemUpdate: nextUseForSystemUpdate };

    try {
      const saved = await this.prisma.systemSetting.upsert({
        where: { key: DOWNLOAD_MIRROR_SETTING_KEY },
        create: {
          key: DOWNLOAD_MIRROR_SETTING_KEY,
          value: nextValue
        },
        update: {
          value: nextValue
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

  private async readStoredConfig(): Promise<StoredDownloadMirrorConfig> {
    try {
      const row = await this.prisma.systemSetting.findUnique({ where: { key: DOWNLOAD_MIRROR_SETTING_KEY } });
      const value = row?.value;
      return value && typeof value === "object" && !Array.isArray(value) ? (value as StoredDownloadMirrorConfig) : {};
    } catch (error) {
      throwLocalReadAsServiceUnavailable(error, "读取加速镜像配置失败。");
    }
  }

  private async loadEffectiveConfig(): Promise<EffectiveDownloadMirrorConfig> {
    try {
      const row = await this.prisma.systemSetting.findUnique({
        where: { key: DOWNLOAD_MIRROR_SETTING_KEY }
      });
      const value = (row?.value ?? {}) as StoredDownloadMirrorConfig;
      return {
        defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
        // 后台已没有这个开关；以前保存的值只作用于旧式下载（非 GitHub 远程组件、旧版安装包解析），
        // 与本 PR 之前的默认值一致（没存过视为允许），以免只能经客户端代理下载的用户被断掉。
        allowClientMirror: value.allowClientMirror !== false,
        // Absent means "written before this flag existed", which must keep the old
        // behaviour rather than silently changing where a server fetches updates.
        useMirrorForSystemUpdate: value.useMirrorForSystemUpdate !== false,
        systemUpdateMirrorPrefix: normalizeMirrorPrefixList(value.defaultMirrorPrefix) ?? DEFAULT_GITHUB_MIRROR_PREFIXES,
        legacyMirrorPrefix: normalizeMirrorPrefixList(value.defaultMirrorPrefix),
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
          systemUpdateMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
          legacyMirrorPrefix: null,
          updatedAt: null
        };
      }
      return {
        defaultMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
        allowClientMirror: false,
        useMirrorForSystemUpdate: true,
        systemUpdateMirrorPrefix: DEFAULT_GITHUB_MIRROR_PREFIXES,
          legacyMirrorPrefix: null,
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
