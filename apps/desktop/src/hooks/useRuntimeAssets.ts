import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchRuntimeComponentsPlan,
  isUnauthorizedApiError,
  reportRuntimeComponentFailure
} from "../api/client";
import {
  buildGeoPlanRevision,
  clearStoredGeoLastCheckAt,
  clearStoredGeoPlanRevision,
  isGeoPlanCurrent,
  readStoredGeoLastCheckAt,
  readStoredGeoPlanRevision,
  readStoredGeoVersionLabel,
  resolveGeoPlanVersionLabel,
  shouldCheckGeoUpdate,
  writeStoredGeoLastCheckAt,
  writeStoredGeoPlanRevision,
  type RuntimeComponentLocalInfo
} from "../lib/geoUpdate";
import {
  basenamePath,
  buildXrayInstalledIdentityFromPlan,
  clearStoredXrayInstalledIdentity,
  isXrayIdentityCurrent,
  isUnresolvedGithubLatestXrayPlan,
  readStoredXrayInstalledIdentity,
  resolveXrayVersionLabel,
  writeStoredXrayInstalledIdentity
} from "../lib/xrayInstall";
import {
  cancelRuntimeComponentDownload,
  checkRuntimeComponentFile,
  downloadRuntimeComponent,
  ensureBundledRuntimeComponents,
  probeDownloadCandidates,
  getRuntimeComponentLocalInfo,
  loadDesktopRuntimeEnvironment,
  subscribeRuntimeComponentDownloadProgress,
  type RuntimeStatus
} from "../lib/runtime";
import {
  extractRuntimeAssetsErrorCode,
  normalizeRuntimeAssetsProgress,
  resolveRuntimeComponentCandidate,
  resolveRuntimePlanPlatform,
  stripRuntimeAssetsErrorPrefix
} from "../lib/runtimeAssetsState";
import {
  createIdleRuntimeAssetsState,
  type RuntimeAssetsUiState,
  type RuntimeComponentDownloadCandidate,
  type RuntimeComponentDownloadItem,
  type RuntimeDownloadFailureReason
} from "../lib/runtimeComponents";
import { describeRuntimeAssetsFailure } from "../lib/userFacingErrors";
import {
  downloadWithMirrorFallback,
  rankDownloadUrls,
  rememberProbeResults,
  urlsNeedingProbe
} from "../lib/downloadMirrorRanking";
import type { ToastInput } from "../lib/toast";

export type RuntimeAssetsCheckSummary = {
  checked: boolean;
  updated: string[];
  failed: string[];
  current: boolean;
  releaseTag: string | null;
  xray: {
    localVersion: string | null;
    remoteVersion: string | null;
    current: boolean;
    available: boolean;
    message: string;
  };
  geo: {
    localVersion: string | null;
    remoteVersion: string | null;
    current: boolean;
    available: boolean;
    message: string;
  };
};

type EnsureRuntimeAssetsOptions = {
  source: "startup" | "connect" | "retry" | "update_check";
  interactive: boolean;
  blockConnection: boolean;
  forceCheck?: boolean;
  /** 仅检查版本，不下载 */
  inspectOnly?: boolean;
  /** 指定更新目标；默认全部 */
  targets?: Array<"xray" | "geo">;
};

type UseRuntimeAssetsOptions = {
  appVersion: string;
  runtimeMirrorPrefix: string;
  platformTarget: RuntimeStatus["platformTarget"];
  accessToken?: string | null;
  notify?: (notice: ToastInput) => void;
  onUnauthorized?: () => Promise<unknown> | unknown;
  readError?: (message: string) => string;
};

function defaultReadError(message: string) {
  return message;
}


async function refreshLocalRuntimeInfos() {
  const localExists = await Promise.all([
    getRuntimeComponentLocalInfo("xray").catch(() => null),
    getRuntimeComponentLocalInfo("geoip").catch(() => null),
    getRuntimeComponentLocalInfo("geosite").catch(() => null)
  ]);
  return {
    xray: localExists[0],
    geoip: localExists[1],
    geosite: localExists[2]
  };
}

function hasRequiredRuntimeComponents(plan: { components: Array<{ component: string }> }) {
  const kinds = new Set(plan.components.map((component) => component.component));
  return kinds.has("xray") && kinds.has("geoip") && kinds.has("geosite");
}

function emptySummary(): RuntimeAssetsCheckSummary {
  return {
    checked: false,
    updated: [],
    failed: [],
    current: true,
    releaseTag: null,
    xray: {
      localVersion: null,
      remoteVersion: null,
      current: true,
      available: false,
      message: "尚未检查"
    },
    geo: {
      localVersion: null,
      remoteVersion: null,
      current: true,
      available: false,
      message: "尚未检查"
    }
  };
}

function isRuntimeDownloadCancelled(reason: unknown) {
  const message = reason instanceof Error ? reason.message : String(reason ?? "");
  return /download_cancelled|cancelled|canceled|取消/i.test(message);
}

async function orderCandidateUrls(urls: string[]) {
  if (urls.length < 2) {
    return urls;
  }
  const unmeasured = urlsNeedingProbe(urls);
  if (unmeasured.length > 0) {
    try {
      rememberProbeResults(await probeDownloadCandidates(unmeasured));
    } catch {
      // Older shells without the probe command keep the server's order.
    }
  }
  return rankDownloadUrls(urls);
}

async function downloadComponentWithFallback(
  component: RuntimeComponentDownloadItem,
  preferred: { url: string; source: RuntimeComponentDownloadCandidate["source"] } | null,
  shouldCancel?: () => boolean,
  onAttempt?: (url: string) => void
) {
  const unique = (urls: string[]) => urls.filter((value, index, list) => Boolean(value) && list.indexOf(value) === index);
  // 官方服务器副本（origin）只做最后兜底：不参与测速排序，镜像和 GitHub 全部失败后才用它。
  const serverUrls = unique(component.candidates.filter((candidate) => candidate.source === "origin").map((candidate) => candidate.url));
  const mirrorUrls = unique(component.candidates.filter((candidate) => candidate.source !== "origin").map((candidate) => candidate.url))
    .filter((url) => !serverUrls.includes(url));
  // A mirror the user typed in is an explicit choice: try it first, measure the rest.
  const userMirror = preferred?.source === "client_override" ? preferred.url : null;
  const ranked = await orderCandidateUrls(mirrorUrls.filter((url) => url !== userMirror));
  const urls = unique([...(userMirror ? [userMirror] : []), ...ranked, ...serverUrls]);

  if (urls.length === 0) {
    throw new Error(`${component.displayName} 没有可用下载地址`);
  }
  return downloadWithMirrorFallback(
    urls,
    async (url, minBytesPerSecond) => {
      if (shouldCancel?.()) {
        throw new Error("runtime_component_error:download_cancelled:下载已取消");
      }
      onAttempt?.(url);
      await downloadRuntimeComponent({ component, url, minBytesPerSecond });
    },
    (reason) => Boolean(shouldCancel?.()) || isRuntimeDownloadCancelled(reason)
  );
}

export function useRuntimeAssets(options: UseRuntimeAssetsOptions) {
  const [runtimeAssets, setRuntimeAssets] = useState<RuntimeAssetsUiState>(createIdleRuntimeAssetsState);
  const runtimeAssetsTaskRef = useRef<Promise<boolean> | null>(null);
  const cancelRequestedRef = useRef(false);
  const lastSummaryRef = useRef<RuntimeAssetsCheckSummary>(emptySummary());
  // 每次换镜像/兜底重试都记下实际地址，下载进度上显示当前线路。
  const rememberDownloadRoute = useCallback((url: string) => {
    setRuntimeAssets((current) => ({ ...current, sourceUrl: url }));
  }, []);

  useEffect(() => {
    if (options.platformTarget === "android" || options.platformTarget === "web") {
      return;
    }

    let disposed = false;
    let unlisten: (() => void) | null = null;

    void subscribeRuntimeComponentDownloadProgress((progress) => {
      if (disposed) {
        return;
      }
      if (cancelRequestedRef.current) {
        return;
      }
      // Native events travel separately from the command result, so a "completed"
      // event can land after the task has already settled on ready/failed. Only the
      // running task may feed progress; otherwise the banner is stuck on completed.
      if (!runtimeAssetsTaskRef.current) {
        return;
      }
      setRuntimeAssets((current) => normalizeRuntimeAssetsProgress(current, progress));
    }).then((cleanup) => {
      if (disposed) {
        cleanup();
        return;
      }
      unlisten = cleanup;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [options.platformTarget]);

  const runtimeAssetsReady = useMemo(() => {
    if (options.platformTarget === "android" || options.platformTarget === "web") {
      return true;
    }
    // idle 也允许点连接：真正缺组件时由连接流程 ensure；failed/checking/downloading 才灰掉。
    return (
      runtimeAssets.phase === "ready" ||
      runtimeAssets.phase === "idle" ||
      runtimeAssets.phase === "completed"
    );
  }, [options.platformTarget, runtimeAssets.phase]);

  const runtimeAssetsBusy = runtimeAssets.phase === "checking" || runtimeAssets.phase === "downloading";

  const failRuntimeAssets = useCallback(
    async (
      failure: {
        code: RuntimeDownloadFailureReason;
        message: string;
        component: "xray" | "geoip" | "geosite";
        effectiveUrl: string | null;
        platform: "macos" | "windows";
        architecture: "x64" | "arm64";
      },
      ensureOptions: EnsureRuntimeAssetsOptions,
      componentId?: string | null
    ) => {
      setRuntimeAssets({
        phase: "failed",
        currentComponent: failure.component,
        fileName: null,
        downloadedBytes: 0,
        totalBytes: null,
        message: null,
        errorCode: failure.code,
        // 界面只展示错误码对应的客户说明；原始文本随失败报告上报，供客服排查。
        errorMessage: describeRuntimeAssetsFailure(failure.code, failure.message).message,
        blocking: ensureOptions.blockConnection
      });

      void reportRuntimeComponentFailure({
        accessToken: options.accessToken ?? null,
        componentId,
        component: failure.component,
        platform: failure.platform,
        architecture: failure.architecture,
        failureReason: failure.code,
        message: failure.message,
        effectiveUrl: failure.effectiveUrl,
        appVersion: options.appVersion
      }).catch(() => null);

      return false;
    },
    [options]
  );


  const markReady = useCallback((message: string) => {
    setRuntimeAssets({
      phase: "ready",
      currentComponent: null,
      fileName: null,
      downloadedBytes: 0,
      totalBytes: null,
      message,
      errorCode: null,
      errorMessage: null,
      blocking: false
    });
  }, []);

  const markPendingInstall = useCallback(() => {
    setRuntimeAssets({
      phase: "idle",
      currentComponent: null,
      fileName: null,
      downloadedBytes: 0,
      totalBytes: null,
      message: "首次连接前需要下载必要核心组件。",
      errorCode: null,
      errorMessage: null,
      blocking: false
    });
  }, []);

  const ensureRuntimeAssetsReady = useCallback(
    async (ensureOptions: EnsureRuntimeAssetsOptions) => {
      if (options.platformTarget === "android" || options.platformTarget === "web") {
        lastSummaryRef.current = emptySummary();
        lastSummaryRef.current.checked = true;
        return true;
      }
      if (
        !ensureOptions.forceCheck &&
        runtimeAssets.phase === "ready" &&
        ensureOptions.source === "connect" &&
        !shouldCheckGeoUpdate(readStoredGeoLastCheckAt())
      ) {
        return true;
      }
      if (runtimeAssetsTaskRef.current) {
        const existingTask = runtimeAssetsTaskRef.current;
        if (ensureOptions.interactive || ensureOptions.blockConnection) {
          setRuntimeAssets((current) => ({
            ...current,
            blocking: current.blocking || ensureOptions.blockConnection
          }));
        }
        if (ensureOptions.source === "update_check" && ensureOptions.forceCheck && !ensureOptions.inspectOnly) {
          // An activation can arrive during an older plan check. Wait, then
          // read the desired state again instead of treating that old task as
          // acknowledgement of the newly activated version.
          let waiting: Promise<boolean> | null = existingTask;
          while (waiting) {
            await waiting;
            if (runtimeAssetsTaskRef.current === waiting) runtimeAssetsTaskRef.current = null;
            waiting = runtimeAssetsTaskRef.current;
          }
        } else {
          return existingTask;
        }
      }

      // 本地已就绪时，版本巡检默认静默；只有缺件/下载/连接阻塞才展示横幅
      const preferSilentUi =
        (ensureOptions.source === "startup" || ensureOptions.source === "update_check") &&
        !ensureOptions.blockConnection;

      const task = (async () => {
        cancelRequestedRef.current = false;
        const summary: RuntimeAssetsCheckSummary = {
          checked: true,
          updated: [],
          failed: [],
          current: true,
          releaseTag: null,
          xray: {
            localVersion: null,
            remoteVersion: null,
            current: true,
            available: false,
            message: "本地已就绪"
          },
          geo: {
            localVersion: readStoredGeoVersionLabel(),
            remoteVersion: null,
            current: true,
            available: false,
            message: "本地已就绪"
          }
        };
        const targetSet = new Set(ensureOptions.targets?.length ? ensureOptions.targets : ["xray", "geo"]);
        const inspectOnly = Boolean(ensureOptions.inspectOnly);
        let silentBackground = preferSilentUi && !ensureOptions.interactive;

        const showCheckingBanner = (message: string) => {
          if (silentBackground) {
            return;
          }
          setRuntimeAssets((current) => ({
            ...current,
            phase: "checking",
            message,
            blocking: ensureOptions.blockConnection,
            errorCode: null,
            errorMessage: null
          }));
        };

        try {
          const environment = await loadDesktopRuntimeEnvironment().catch(() => null);
          const platform = environment?.platform ?? resolveRuntimePlanPlatform(options.platformTarget);
          const architecture = environment?.architecture ?? "arm64";

          // 先快速确认本地文件是否存在，避免一上来就做大文件 sha256
                    // 启动/静默巡检：只查本地存在性，不触发 bundle 复制（大文件 sha256 会卡 UI）。
          // 连接/重试/强制检查时才 ensure 内置组件。
          const needsBundleEnsure =
            !inspectOnly ||
            ensureOptions.blockConnection ||
            ensureOptions.interactive ||
            ensureOptions.forceCheck ||
            ensureOptions.source === "connect" ||
            ensureOptions.source === "retry";
          let localExists = await Promise.all([
            getRuntimeComponentLocalInfo("xray").catch(() => null),
            getRuntimeComponentLocalInfo("geoip").catch(() => null),
            getRuntimeComponentLocalInfo("geosite").catch(() => null)
          ]);
          let bundled: Awaited<ReturnType<typeof ensureBundledRuntimeComponents>> = null;
          if (needsBundleEnsure) {
            bundled = await ensureBundledRuntimeComponents().catch(() => null);
            // 内置包是打包时的旧 GEO；一旦从 bundle 回填，必须清掉“远端已最新”标记。
            const copied = bundled?.copiedComponents ?? [];
            if (copied.some((name) => name === "geoip" || name === "geosite")) {
              clearStoredGeoPlanRevision();
              clearStoredGeoLastCheckAt();
            }
            if (copied.some((name) => name === "xray")) {
              clearStoredXrayInstalledIdentity();
            }
            // 回填后重新读取本地大小，避免沿用删除前的空状态或旧缓存。
            localExists = await Promise.all([
              getRuntimeComponentLocalInfo("xray").catch(() => null),
              getRuntimeComponentLocalInfo("geoip").catch(() => null),
              getRuntimeComponentLocalInfo("geosite").catch(() => null)
            ]);
          }

          let localInfos = {
            xray: localExists[0],
            geoip: localExists[1],
            geosite: localExists[2]
          };
          const localFilesReady = Boolean(
            localInfos.xray?.exists &&
              (localInfos.xray.sizeBytes ?? 0) > 0 &&
              localInfos.geoip?.exists &&
              (localInfos.geoip.sizeBytes ?? 0) > 0 &&
              localInfos.geosite?.exists &&
              (localInfos.geosite.sizeBytes ?? 0) > 0
          );
          const localReady = Boolean(bundled?.ready || localFilesReady);
          const finishCancelledRuntimeUpdate = async (component: "xray" | "geoip" | "geosite") => {
            localInfos = await refreshLocalRuntimeInfos();
            const existingComponentsReady = Boolean(
              localInfos.xray?.exists
              && (localInfos.xray.sizeBytes ?? 0) > 0
              && localInfos.geoip?.exists
              && (localInfos.geoip.sizeBytes ?? 0) > 0
              && localInfos.geosite?.exists
              && (localInfos.geosite.sizeBytes ?? 0) > 0
            );
            if (existingComponentsReady) {
              lastSummaryRef.current = summary;
              markReady("已取消组件更新，继续使用本地版本。");
              return true;
            }
            return failRuntimeAssets(
              {
                code: "download_cancelled",
                message: "下载已取消，本地必要组件尚未完整安装。",
                component,
                effectiveUrl: null,
                platform,
                architecture
              },
              ensureOptions
            );
          };

          // 启动空闲巡检：本地已齐且未到 GEO 远端检查周期时直接返回，不打远程、不复制 bundle。
          if (
            inspectOnly &&
            preferSilentUi &&
            !ensureOptions.forceCheck &&
            localReady &&
            !shouldCheckGeoUpdate(readStoredGeoLastCheckAt())
          ) {
            summary.xray.localVersion = localInfos.xray?.exists
              ? (localInfos.xray?.versionLabel ?? readStoredXrayInstalledIdentity()?.versionLabel
                ?? resolveXrayVersionLabel({
                  fileName: basenamePath(localInfos.xray.path, "xray"),
                  checksumSha256: localInfos.xray.checksumSha256
                }))
              : null;
            summary.geo.localVersion = readStoredGeoVersionLabel()
              ?? (localInfos.geoip?.exists ? "已安装" : null);
            summary.xray.current = Boolean(localInfos.xray?.exists);
            summary.geo.current = Boolean(localInfos.geoip?.exists && localInfos.geosite?.exists);
            summary.current = summary.xray.current && summary.geo.current;
            summary.xray.message = summary.xray.current ? "本地已就绪" : "本地缺少 Xray";
            summary.geo.message = summary.geo.current ? "本地已就绪" : "本地缺少 GEO 数据";
            lastSummaryRef.current = summary;
            // 本地已齐必须立刻置 ready，否则连接按钮会一直灰。
            markReady(summary.current ? "核心组件已就绪。" : "核心组件待补齐。");
            return true;
          }


          // 本地已齐：手动检测更新也先静默比对版本，只有需要下载时再显示横幅
          if (preferSilentUi && localReady) {
            silentBackground = true;
          } else if (!silentBackground) {
            showCheckingBanner("正在检查必要核心组件，请稍候。");
          }

          summary.xray.localVersion = localInfos.xray?.exists
              ? (localInfos.xray?.versionLabel ?? readStoredXrayInstalledIdentity()?.versionLabel
                ?? resolveXrayVersionLabel({
                  fileName: basenamePath(localInfos.xray.path, "xray"),
                  checksumSha256: localInfos.xray.checksumSha256
                }))
              : null;
          summary.geo.localVersion = readStoredGeoVersionLabel()
            ?? (localInfos.geoip?.exists ? "已安装" : null);
          if (!localInfos.xray?.exists) {
            summary.xray.current = false;
            summary.xray.message = "本地缺少 Xray";
          }
          if (!localInfos.geoip?.exists || !localInfos.geosite?.exists) {
            summary.geo.current = false;
            summary.geo.message = "本地缺少 GEO 数据";
          }

          // 启动只确认本地就位；组件事件、重连和手动操作强制读取当前分发版本。
          const shouldRefreshRemote =
            ensureOptions.forceCheck ||
            ensureOptions.source === "retry" ||
            (ensureOptions.source !== "startup" && shouldCheckGeoUpdate(readStoredGeoLastCheckAt()));

          // Missing local files: fall back to server plan for first install.
          // 仅检查模式不在这里直接下载，先进入版本检查结果。
          if (!localReady && !inspectOnly) {
            const plan = await fetchRuntimeComponentsPlan({
              accessToken: options.accessToken ?? null,
              clientMirrorPrefix: options.runtimeMirrorPrefix
            });

            if (!plan || !hasRequiredRuntimeComponents(plan)) {
              return failRuntimeAssets(
                {
                  code: "plan_missing",
                  message: "暂时无法获取连接所需组件，当前暂时不能连接。",
                  component: "xray",
                  effectiveUrl: null,
                  platform,
                  architecture
                },
                ensureOptions
              );
            }

            const pendingComponents: RuntimeComponentDownloadItem[] = [];
            for (const component of plan.components) {
              const status = await checkRuntimeComponentFile(component).catch(() => null);
              if (!status?.ready) {
                pendingComponents.push(component);
                continue;
              }
              // Xray readiness alone is not version identity; refresh when installed plan identity is missing/mismatched.
              if (component.component === "xray") {
                const identityCurrent = isXrayIdentityCurrent(
                  readStoredXrayInstalledIdentity(),
                  component,
                  localInfos.xray?.sizeBytes ?? null
                );
                if (!identityCurrent) {
                  pendingComponents.push(component);
                }
              }
            }

            const geoPlanItems = plan.components.filter(
              (item) => item.component === "geoip" || item.component === "geosite"
            );
            if (!isGeoPlanCurrent(
              { geoip: localInfos.geoip, geosite: localInfos.geosite },
              geoPlanItems,
              readStoredGeoPlanRevision()
            )) {
              for (const geoItem of geoPlanItems) {
                if (!pendingComponents.some((item) => item.id === geoItem.id)) {
                  pendingComponents.push(geoItem);
                }
              }
            }

            for (const component of pendingComponents) {
              const candidate = resolveRuntimeComponentCandidate(component, options.runtimeMirrorPrefix);
              setRuntimeAssets({
                phase: "downloading",
                currentComponent: component.component,
                fileName: component.fileName,
                downloadedBytes: 0,
                totalBytes: component.fileSizeBytes,
                message: `正在准备 ${component.displayName}，完成后即可继续连接。`,
                errorCode: null,
                errorMessage: null,
                blocking: ensureOptions.blockConnection
              });
              try {
                await downloadComponentWithFallback(component, candidate, () => cancelRequestedRef.current, rememberDownloadRoute);
                if (component.component === "xray") {
                  localInfos = await refreshLocalRuntimeInfos();
                  writeStoredXrayInstalledIdentity(
                    buildXrayInstalledIdentityFromPlan(component, localInfos.xray?.sizeBytes ?? null)
                  );
                }
                summary.updated.push(component.displayName);
              } catch (reason) {
                if (cancelRequestedRef.current || isRuntimeDownloadCancelled(reason)) {
                  return finishCancelledRuntimeUpdate(component.component);
                }
                const rawMessage = reason instanceof Error ? reason.message : String(reason);
                return failRuntimeAssets(
                  {
                    code: extractRuntimeAssetsErrorCode(rawMessage),
                    message: stripRuntimeAssetsErrorPrefix(rawMessage),
                    component: component.component,
                    effectiveUrl: candidate?.url ?? null,
                    platform: plan.platform,
                    architecture: plan.architecture
                  },
                  ensureOptions,
                  component.id
                );
              }
            }
            if (geoPlanItems.length === 2 && pendingComponents.some(
              (item) => item.component === "geoip" || item.component === "geosite"
            )) {
              localInfos = await refreshLocalRuntimeInfos();
              const revision = buildGeoPlanRevision(geoPlanItems);
              if (
                revision
                && localInfos.geoip?.exists
                && (localInfos.geoip.sizeBytes ?? 0) > 0
                && localInfos.geosite?.exists
                && (localInfos.geosite.sizeBytes ?? 0) > 0
              ) {
                writeStoredGeoPlanRevision(revision, resolveGeoPlanVersionLabel(geoPlanItems));
              }
            }
          }

          // GEO 与 Xray 均只使用服务端客户端组件计划，客户端不再直连第三方更新源。
          if (shouldRefreshRemote) {
            writeStoredGeoLastCheckAt(Date.now());

            let sharedPlan: Awaited<ReturnType<typeof fetchRuntimeComponentsPlan>> = null;
            let sharedPlanFailed = false;
            try {
              sharedPlan = await fetchRuntimeComponentsPlan({
                accessToken: options.accessToken ?? null,
                clientMirrorPrefix: options.runtimeMirrorPrefix
              });
            } catch (reason) {
              if (isUnauthorizedApiError(reason)) {
                await options.onUnauthorized?.();
                return false;
              }
              sharedPlanFailed = true;
            }

            if (targetSet.has("geo")) {
              const geoItems = sharedPlan?.components.filter(
                (item) => item.component === "geoip" || item.component === "geosite"
              ) ?? [];
              const remoteRevision = buildGeoPlanRevision(geoItems);
              const remoteVersionLabel = resolveGeoPlanVersionLabel(geoItems);
              const storedGeoVersionLabel = readStoredGeoVersionLabel();
              const localGeoReady = Boolean(
                localInfos.geoip?.exists
                && (localInfos.geoip.sizeBytes ?? 0) > 0
                && localInfos.geosite?.exists
                && (localInfos.geosite.sizeBytes ?? 0) > 0
              );

              if (sharedPlanFailed) {
                summary.geo.current = localGeoReady;
                summary.geo.available = false;
                summary.geo.message = "GEO 规则检查失败，请稍后重试";
              } else if (!remoteRevision) {
                summary.geo.current = localGeoReady;
                summary.geo.available = false;
                summary.geo.message = localGeoReady ? "暂未提供 GEO 规则更新" : "暂未提供 GEO 规则，本地也缺少 GEO 数据";
              } else {
                summary.geo.remoteVersion = remoteVersionLabel ?? "最新版本";
                let geoCurrent = isGeoPlanCurrent(
                  { geoip: localInfos.geoip, geosite: localInfos.geosite },
                  geoItems,
                  readStoredGeoPlanRevision()
                );
                if (
                  !geoCurrent
                  && localGeoReady
                  && geoItems.every((item) => Boolean(item.checksumSha256))
                ) {
                  const localStatuses = await Promise.all(
                    geoItems.map((item) => checkRuntimeComponentFile(item).catch(() => null))
                  );
                  if (localStatuses.every((status) => status?.ready)) {
                    writeStoredGeoPlanRevision(remoteRevision, remoteVersionLabel);
                    geoCurrent = true;
                  }
                }

                if (geoCurrent) {
                  // Backfill the installed label for installs recorded before labels were stored.
                  if (remoteVersionLabel && storedGeoVersionLabel !== remoteVersionLabel) {
                    writeStoredGeoPlanRevision(remoteRevision, remoteVersionLabel);
                  }
                  summary.geo.localVersion = remoteVersionLabel ?? storedGeoVersionLabel ?? "最新版本";
                  summary.geo.current = true;
                  summary.geo.available = false;
                  summary.geo.message = "GEO 规则已是最新版本。";
                } else if (inspectOnly) {
                  summary.geo.localVersion = localGeoReady ? (storedGeoVersionLabel ?? "已安装") : "未安装";
                  summary.geo.current = false;
                  summary.geo.available = true;
                  summary.geo.message = localGeoReady ? "GEO 规则有新版本" : "GEO 规则可立即安装";
                  summary.current = false;
                } else {
                  for (const component of geoItems) {
                    silentBackground = false;
                    const candidate = resolveRuntimeComponentCandidate(component, options.runtimeMirrorPrefix);
                    setRuntimeAssets({
                      phase: "downloading",
                      currentComponent: component.component,
                      fileName: component.fileName,
                      downloadedBytes: 0,
                      totalBytes: component.fileSizeBytes,
                      message: `正在更新 ${component.displayName}…`,
                      errorCode: null,
                      errorMessage: null,
                      blocking: ensureOptions.blockConnection
                    });
                    try {
                      await downloadComponentWithFallback(component, candidate, () => cancelRequestedRef.current, rememberDownloadRoute);
                      summary.updated.push(component.displayName);
                    } catch (reason) {
                      if (cancelRequestedRef.current || isRuntimeDownloadCancelled(reason)) {
                        return finishCancelledRuntimeUpdate(component.component);
                      }
                      const message = reason instanceof Error ? reason.message : String(reason);
                      summary.failed.push(component.displayName);
                      if (ensureOptions.interactive || ensureOptions.blockConnection) {
                        return failRuntimeAssets(
                          {
                            code: extractRuntimeAssetsErrorCode(message),
                            message: stripRuntimeAssetsErrorPrefix(message),
                            component: component.component,
                            effectiveUrl: candidate?.url ?? null,
                            platform,
                            architecture
                          },
                          ensureOptions,
                          component.id
                        );
                      }
                    }
                  }

                  localInfos = await refreshLocalRuntimeInfos();
                  const bothReady = Boolean(
                    localInfos.geoip?.exists
                    && (localInfos.geoip.sizeBytes ?? 0) > 0
                    && localInfos.geosite?.exists
                    && (localInfos.geosite.sizeBytes ?? 0) > 0
                  );
                  if (bothReady && summary.failed.length === 0) {
                    writeStoredGeoPlanRevision(remoteRevision, remoteVersionLabel);
                    summary.geo.localVersion = remoteVersionLabel ?? "最新版本";
                    summary.geo.current = true;
                    summary.geo.available = false;
                    summary.geo.message = "GEO 规则已更新到最新版本。";
                  } else {
                    summary.geo.localVersion = bothReady ? (storedGeoVersionLabel ?? "已安装") : "未完整安装";
                    summary.geo.current = false;
                    summary.geo.available = true;
                    summary.geo.message = "GEO 部分更新失败";
                  }
                }
              }
            }

            // Xray 同样由服务端客户端组件计划管理。
            if (targetSet.has("xray")) {
              try {
                const plan =
                  sharedPlan ??
                  (await fetchRuntimeComponentsPlan({
                    accessToken: options.accessToken ?? null,
                    clientMirrorPrefix: options.runtimeMirrorPrefix
                  }));
                const xrayItem = plan?.components.find((item) => item.component === "xray") ?? null;
                if (xrayItem) {
                  const remoteLabel = resolveXrayVersionLabel(xrayItem);
                  const unresolvedLatestPlan = isUnresolvedGithubLatestXrayPlan(xrayItem);
                  summary.xray.remoteVersion = remoteLabel;
                  const installedIdentity = readStoredXrayInstalledIdentity();
                  if (!summary.xray.localVersion) {
                    summary.xray.localVersion =
                      localInfos.xray?.versionLabel
                      ?? installedIdentity?.versionLabel
                      ?? (localInfos.xray?.exists
                        ? resolveXrayVersionLabel({
                            fileName: basenamePath(localInfos.xray.path, "xray"),
                            checksumSha256: localInfos.xray.checksumSha256
                          })
                        : null);
                  }
                  const status = await checkRuntimeComponentFile(xrayItem).catch(() => null);
                  let identityCurrent = isXrayIdentityCurrent(
                    installedIdentity,
                    xrayItem,
                    localInfos.xray?.sizeBytes ?? null
                  );
                  if (unresolvedLatestPlan && localInfos.xray?.exists && status?.ready) {
                    identityCurrent = true;
                  }
                  if (
                    !identityCurrent
                    && !installedIdentity
                    && status?.ready
                    && localInfos.xray?.versionLabel
                    && remoteLabel
                    && localInfos.xray.versionLabel === remoteLabel
                  ) {
                    writeStoredXrayInstalledIdentity(
                      buildXrayInstalledIdentityFromPlan(xrayItem, localInfos.xray.sizeBytes)
                    );
                    identityCurrent = true;
                  }
                  if (status?.ready && identityCurrent) {
                    summary.xray.current = true;
                    summary.xray.available = false;
                    summary.xray.message = unresolvedLatestPlan
                      ? `Xray 远端版本暂不可确认，继续使用本地 ${summary.xray.localVersion ?? "版本"}。`
                      : remoteLabel
                        ? `Xray ${remoteLabel} 已是最新版本。`
                        : "Xray 已是最新版本。";
                  } else if (inspectOnly) {
                    summary.xray.current = false;
                    summary.xray.available = true;
                    summary.xray.message = remoteLabel
                      ? `有新版本可用：${remoteLabel}`
                      : "检测到 Xray 可更新";
                    summary.current = false;
                  } else {
                    const candidate = resolveRuntimeComponentCandidate(xrayItem, options.runtimeMirrorPrefix);
                    silentBackground = false;
                    setRuntimeAssets({
                      phase: "downloading",
                      currentComponent: "xray",
                      fileName: xrayItem.fileName,
                      downloadedBytes: 0,
                      totalBytes: xrayItem.fileSizeBytes,
                      message: `正在更新 ${xrayItem.displayName}…`,
                      errorCode: null,
                      errorMessage: null,
                      blocking: ensureOptions.blockConnection
                    });
                    try {
                      await downloadComponentWithFallback(xrayItem, candidate, () => cancelRequestedRef.current, rememberDownloadRoute);
                      localInfos = await refreshLocalRuntimeInfos();
                      summary.updated.push(xrayItem.displayName);
                      summary.current = false;
                      summary.xray.current = true;
                      summary.xray.available = false;
                      summary.xray.localVersion = remoteLabel;
                      writeStoredXrayInstalledIdentity(
                        buildXrayInstalledIdentityFromPlan(xrayItem, localInfos.xray?.sizeBytes ?? null)
                      );
                      summary.xray.remoteVersion = remoteLabel;
                      summary.xray.message = remoteLabel
                        ? `Xray 已更新到 ${remoteLabel}`
                        : "Xray 已更新";
                    } catch (reason) {
                      if (cancelRequestedRef.current || isRuntimeDownloadCancelled(reason)) {
                        return finishCancelledRuntimeUpdate("xray");
                      }
                      const message = reason instanceof Error ? reason.message : String(reason);
                      summary.failed.push(xrayItem.displayName);
                      summary.current = false;
                      summary.xray.current = Boolean(localInfos.xray?.exists);
                      summary.xray.available = true;
                      summary.xray.message = "Xray 更新失败";
                      if (!localInfos.xray?.exists && ensureOptions.blockConnection) {
                        return failRuntimeAssets(
                          {
                            code: extractRuntimeAssetsErrorCode(message),
                            message: stripRuntimeAssetsErrorPrefix(message),
                            component: "xray",
                            effectiveUrl: candidate?.url ?? null,
                            platform: plan?.platform ?? platform,
                            architecture: plan?.architecture ?? architecture
                          },
                          ensureOptions,
                          xrayItem.id
                        );
                      }
                    }
                  }
                } else {
                  summary.xray.message = localInfos.xray?.exists ? "暂未提供 Xray 内核更新" : "本地缺少 Xray";
                  summary.xray.current = Boolean(localInfos.xray?.exists);
                  summary.xray.available = false;
                }
              } catch (reason) {
                if (isUnauthorizedApiError(reason)) {
                  await options.onUnauthorized?.();
                  return false;
                }
                // non-blocking when local xray already exists
                if (!localInfos.xray?.exists && ensureOptions.blockConnection) {
                  throw reason;
                }
                summary.xray.current = Boolean(localInfos.xray?.exists);
                summary.xray.available = false;
                summary.xray.message = localInfos.xray?.exists ? "Xray 检查失败，继续使用本地文件" : "Xray 检查失败";
              }
            }
          }

          if (inspectOnly) {
            summary.current = !summary.xray.available && !summary.geo.available;
            lastSummaryRef.current = summary;
            // 安装包不再内置组件：本地缺件时保持 idle，连接流程会先阻塞下载；标 ready 会让连接跳过下载。
            if (!localReady) {
              markPendingInstall();
              return true;
            }
            // 静默巡检也要置 ready，避免启动后连接按钮长期灰色。
            markReady(summary.current ? "核心组件已就绪。" : "组件版本检查完成。");
            return true;
          }

          // Downloads may have completed after the pre-download snapshot; re-read disk before final readiness.
          if (summary.updated.length > 0) {
            localInfos = await refreshLocalRuntimeInfos();
          }
          const finalLocalReady = Boolean(
            localInfos.xray?.exists &&
              (localInfos.xray.sizeBytes ?? 0) > 0 &&
              localInfos.geoip?.exists &&
              (localInfos.geoip.sizeBytes ?? 0) > 0 &&
              localInfos.geosite?.exists &&
              (localInfos.geosite.sizeBytes ?? 0) > 0
          );
          if (!finalLocalReady) {
            return failRuntimeAssets(
              {
                code: "component_missing",
                message: "连接所需核心组件尚未准备完成。",
                component: "xray",
                effectiveUrl: null,
                platform,
                architecture
              },
              ensureOptions
            );
          }

          summary.current = summary.updated.length === 0 && summary.failed.length === 0;
          lastSummaryRef.current = summary;

          if (summary.updated.length > 0 && !silentBackground) {
            setRuntimeAssets({
              phase: "completed",
              currentComponent: null,
              fileName: null,
              downloadedBytes: 0,
              totalBytes: null,
              message: `已更新：${summary.updated.join("、")}`,
              errorCode: null,
              errorMessage: null,
              blocking: false
            });
            await new Promise((resolve) => window.setTimeout(resolve, 600));
          }

          markReady(
            summary.updated.length > 0
              ? `核心组件已更新：${summary.updated.join("、")}`
              : "连接所需组件已准备完成。"
          );

          if (
            summary.updated.length > 0 &&
            ensureOptions.interactive
          ) {
            options.notify?.({
              tone: "success",
              title: "核心组件已更新",
              message: `${summary.updated.join("、")} 已更新到可用版本。`
            });
          } else if (
            summary.failed.length > 0 &&
            ensureOptions.interactive &&
            ensureOptions.source === "update_check"
          ) {
            options.notify?.({
              tone: "warning",
              title: "组件更新未完成",
              message: `${summary.failed.join("、")} 更新失败，将继续使用本地已有文件。`
            });
          }

          return true;
        } catch (reason) {

          if (isUnauthorizedApiError(reason)) {
            await options.onUnauthorized?.();
            return false;
          }
          const rawMessage = reason instanceof Error ? reason.message : "必要核心组件下载失败";
          const message = stripRuntimeAssetsErrorPrefix((options.readError ?? defaultReadError)(rawMessage));
          return failRuntimeAssets(
            {
              code: extractRuntimeAssetsErrorCode(rawMessage),
              message,
              component: runtimeAssets.currentComponent ?? "xray",
              effectiveUrl: null,
              platform: resolveRuntimePlanPlatform(options.platformTarget),
              architecture: "arm64"
            },
            ensureOptions
          );
        }
      })();

      runtimeAssetsTaskRef.current = task;
      try {
        return await task;
      } finally {
        if (runtimeAssetsTaskRef.current === task) runtimeAssetsTaskRef.current = null;
      }
    },
    [
      failRuntimeAssets,
      markPendingInstall,
      markReady,
      options,
      runtimeAssets.currentComponent,
      runtimeAssets.phase
    ]
  );

  const getLastRuntimeAssetsCheckSummary = useCallback(() => lastSummaryRef.current, []);


  const handleCancelRuntimeAssets = useCallback(() => {
    cancelRequestedRef.current = true;
    void cancelRuntimeComponentDownload().catch(() => null);
    setRuntimeAssets((current) => ({
      ...current,
      phase: current.phase === "downloading" ? "checking" : current.phase,
      errorCode: null,
      errorMessage: null,
      message: "正在取消下载…"
    }));
  }, []);

  const handleRetryRuntimeAssets = useCallback(() => {
    void ensureRuntimeAssetsReady({
      source: "retry",
      interactive: true,
      blockConnection: true,
      forceCheck: true
    });
  }, [ensureRuntimeAssetsReady]);

  return {
    runtimeAssets,
    setRuntimeAssets,
    runtimeAssetsReady,
    runtimeAssetsBusy,
    ensureRuntimeAssetsReady,
    getLastRuntimeAssetsCheckSummary,
    failRuntimeAssets,
    handleCancelRuntimeAssets,
    handleRetryRuntimeAssets
  };
}
