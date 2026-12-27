import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type {
  ExpiryFilter,
  NetworkBucket,
  NetworkQualityLine,
  NetworkView,
  NodeView,
  SortKey
} from "../dstatus-theme";
import {
  getSdk,
  MetricBar,
  NumCell,
  OsIcon,
  PurchaseBar,
  RegionIcon,
  ResourceBanner,
  Sep,
  severityTone,
  TagPill,
  tightLossText,
  useConfig,
  useResource,
  useStore,
  useThemeSettings
} from "../sdk";
import { HomeDashboard } from "../components/HomeDashboard";
import { IspTrendBars } from "../components/IspTrendBars";
import { DrawingView } from "../components/DrawingView";
import { CompareView } from "../components/CompareView";
import { isV6Target, sortTargets } from "../targetOrder";

const EXPIRY_OPTIONS: Array<{ id: ExpiryFilter; label: string }> = [
  { id: "all", label: "全部到期" },
  { id: "expired", label: "已过期" },
  { id: "within3d", label: "3 天内" },
  { id: "within7d", label: "7 天内" },
  { id: "within30d", label: "30 天内" }
];

const HEALTH_FILTERS: Array<{ id: NodeView["health"]["level"]; label: string }> = [
  { id: "ok", label: "正常" },
  { id: "warn", label: "警告" },
  { id: "critical", label: "严重" },
  { id: "offline", label: "离线" }
];

/** 窄列短名：去地区前缀、IPv6 缩写为 v6、教育网缩为教育，完整名放 title。 */
function shortTargetName(name: string): string {
  return name.replace(/^山东/, "").replace(/\s*IPv6/i, "v6").replace("教育网", "教育");
}

/**
 * 逐目标 24h 曲线（networkQuality.series）聚合为 24 个柱桶：
 * 每桶延迟取成功样本均值、丢包取样本均值；全失败为无响应、无样本为无数据。
 */
function lineToBuckets(line: NetworkQualityLine, t: number[]): NetworkBucket[] {
  const n = line.latencyMs.length;
  if (!n || !t.length) return [];
  const buckets: NetworkBucket[] = [];
  const per = n / 24;
  for (let i = 0; i < 24; i++) {
    const from = Math.floor(i * per);
    const to = Math.max(from + 1, Math.floor((i + 1) * per));
    let latSum = 0;
    let latCount = 0;
    let lossSum = 0;
    let lossCount = 0;
    for (let j = from; j < Math.min(to, n); j++) {
      const lat = line.latencyMs[j];
      if (typeof lat === "number") {
        latSum += lat;
        latCount++;
      }
      const loss = line.lossPct[j];
      if (typeof loss === "number") {
        lossSum += loss;
        lossCount++;
      }
    }
    const startAt = Math.floor((t[Math.min(from, t.length - 1)] ?? 0) / 1000);
    const endAt = Math.floor((t[Math.min(to - 1, t.length - 1)] ?? 0) / 1000);
    const latencyMs = latCount ? latSum / latCount : null;
    const lossPct = lossCount ? lossSum / lossCount : null;
    buckets.push({
      startAt,
      endAt,
      latencyMs,
      lossPct,
      state:
        latencyMs !== null
          ? "measured"
          : lossPct !== null && lossPct >= 100
            ? "unresponsive"
            : "no-data",
      severity:
        lossPct !== null && lossPct >= 5
          ? "critical"
          : lossPct !== null && lossPct >= 1
            ? "warn"
            : "ok"
    });
  }
  return buckets;
}

const NodeCard = memo(function NodeCard({
  node,
  net,
  pinned,
  compact,
  index = 0,
  onTogglePin,
  onFilterTag
}: {
  node: NodeView;
  net: NetworkView | undefined;
  pinned: boolean;
  compact: boolean;
  index?: number;
  onTogglePin: (sid: string) => void;
  onFilterTag: (name: string) => void;
}) {
  const ds = getSdk();
  const fm = ds.format;
  const cfg = useConfig();
  const settings = useThemeSettings();
  const homeNetwork = useStore(ds.preferences.homeNetwork);
  const homeMemory = useStore(ds.preferences.homeMemory);
  const [tagsExpanded, setTagsExpanded] = useState(false);
  // 逐线路柱图数据：逐目标 24h 曲线（SDK 批量去重，只订阅已展示卡片）
  const seriesStore = useMemo(
    () => ds.networkQuality.series(node.sid, "24h"),
    [ds, node.sid]
  );
  const seriesRes = useResource(seriesStore);
  // SDK 快照可能原地更新（引用不变），手动订阅强制重渲染柱图
  const [seriesTick, setSeriesTick] = useState(0);
  useEffect(
    () => seriesStore.subscribe(() => setSeriesTick((v) => v + 1)),
    [seriesStore]
  );
  // net.targets 的 ID 与 series 的 targetId 不同命名空间，按名称经 board 目录映射
  const boardStore = useMemo(() => ds.networkQuality.board("24h"), [ds]);
  const boardRes = useResource(boardStore);
  const [boardTick, setBoardTick] = useState(0);
  useEffect(
    () => boardStore.subscribe(() => setBoardTick((v) => v + 1)),
    [boardStore]
  );
  const bucketsByTarget = useMemo(() => {
    const map = new Map<string, NetworkBucket[]>();
    const data = seriesStore.get().data ?? seriesRes.data;
    const catalog = boardStore.get().data?.targets ?? boardRes.data?.targets ?? [];
    const idByName = new Map(catalog.map((c) => [c.name, c.id]));
    if (data && net) {
      const byId = new Map(data.lines.map((l) => [l.targetId, l]));
      for (const t of net.targets) {
        const line = byId.get(idByName.get(t.name) ?? "");
        if (line) map.set(t.targetId, lineToBuckets(line, data.t));
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesRes.data, seriesTick, boardRes.data, boardTick, net]);

  const tone = severityTone(node.health.level);
  const canDetail = node.detailAvailability === "ok" && cfg.pages.includes("node");
  const href = canDetail ? ds.router.href("node", { sid: node.sid }) : undefined;
  const showFields = cfg.home.fields;

  const fullestPct = node.fullestDisk?.percent ?? node.disk?.usage ?? null;
  const hasDistinctFullestDisk = Boolean(
    node.fullestDisk &&
      node.fullestDisk.total != null &&
      node.disk &&
      node.fullestDisk.total !== node.disk.total
  );
  const fullestSeverity =
    fullestPct === null
      ? "unknown"
      : fullestPct >= 90
        ? "critical"
        : fullestPct >= 80
          ? "warn"
          : "ok";

  const cycleMemoryPref = () => {
    if (homeMemory.detail === "memory" && homeMemory.value === "percent") {
      ds.preferences.homeMemory.set({ value: "used", detail: "memory" });
    } else if (homeMemory.detail === "memory" && homeMemory.value === "used") {
      ds.preferences.homeMemory.set({ value: "percent", detail: "swap" });
    } else {
      ds.preferences.homeMemory.set({ value: "percent", detail: "memory" });
    }
  };

  const memReading =
    homeMemory.detail === "swap" && node.swap ? node.swap : node.memory;
  const memLabel = homeMemory.detail === "swap" && node.swap ? "SWAP" : "内存";

  const visibleTags = tagsExpanded ? node.tags : node.tags.slice(0, 3);
  // 首页只显示 v4 三列（Home / 电信 / 教育网）：v6 目标从首页移除，
  // 只在节点详情抽屉与网络质量页显示，监测目标与详情数据不删。
  const visibleTargets = sortTargets(net?.targets ?? []).filter(
    (t) => !isV6Target(t.name)
  );
  const hasTags = cfg.home.tagsVisible && node.tags.length > 0;
  const hiddenTagCount = Math.max(0, node.tags.length - visibleTags.length);

  return (
    <article
      style={{ ["--datum-i" as string]: Math.min(index, 12) }}
      className={`ds-surface dw-enter group relative flex flex-col rounded-xl border transition-colors ${
        compact ? "p-3.5 gap-2.5" : "p-4 gap-3"
      }`}
    >
      {/* 顶部身份行 */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-1.5 sm:items-center">
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full sm:mt-0 ${tone.dot}`} />
            <RegionIcon region={node.region} size="md" title={fm.region(node.region, "short").text} />
            {href ? (
              <a
                href={href}
                className="ds-node-name sm:truncate text-sm font-semibold text-zinc-950 dark:text-zinc-50 hover:underline underline-offset-4" title={node.name}
              >
                {node.name}
              </a>
            ) : (
              <span className="ds-node-name sm:truncate text-sm font-semibold text-zinc-950 dark:text-zinc-50" title={node.name}>
                {node.name}
              </span>
            )}
            {node.protocol && (
              <span className="hidden shrink-0 text-[11.5px] font-mono text-zinc-400 dark:text-zinc-500 sm:inline">
                {fm.protocol(node.protocol).text}
              </span>
            )}
          </div>

          <div
            className="mt-1 flex items-center overflow-hidden whitespace-nowrap text-[12.5px] text-zinc-500 dark:text-zinc-400"
            title={[
              fm.region(node.region, "short").text,
              node.groups.map((g) => g.name).join(" / "),
              fm.os(node.os).text,
              !node.online
                ? fm.offline(node.lastOnlineAt).text
                : node.uptime !== null
                  ? `在线 ${fm.uptime(node.uptime, { style: "home" }).text}`
                  : ""
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <span className="shrink-0">{fm.region(node.region, "short").text}</span>
            {node.groups.length > 0 && (
              <span className="truncate"><Sep />{node.groups.map((g) => g.name).join(" / ")}</span>
            )}
            {(node.os.iconUrl || node.os.platform) && (
              <span className="inline-flex shrink-0 items-center">
                <Sep />
                <OsIcon os={node.os} size="sm" />
                <span className="ml-1 max-w-[6.5rem] sm:max-w-[10rem] truncate">{fm.os(node.os).text}</span>
              </span>
            )}
            {!node.online && (
              <span className="shrink-0 text-rose-600 dark:text-rose-400">
                <Sep />
                {fm.offline(node.lastOnlineAt).text}
              </span>
            )}
            {node.online && showFields.uptime && node.uptime !== null && (
              <span className="shrink-0"><Sep />{fm.uptime(node.uptime, { style: "home" }).text}</span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {showFields.expireTime && node.expiry.state !== "unset" && (
            <span
              className={`rounded-md border px-1.5 py-0.5 text-[11.5px] font-medium tabular-nums ${
                node.expiry.severity === "critical" || node.expiry.severity === "warn"
                  ? severityTone(node.expiry.severity).badge
                  : "border-transparent text-zinc-500 dark:text-zinc-400 bg-zinc-100/80 dark:bg-zinc-800/80"
              }`}
              title={fm.expiry(node.expiry, "date").fullText}
            >
              {fm.expiry(node.expiry, "remaining").text}
            </span>
          )}
          <button
            type="button"
            onClick={() => onTogglePin(node.sid)}
            title={pinned ? "取消本机置顶" : "本机置顶此节点"}
            aria-label={pinned ? "取消置顶" : "置顶"}
            aria-pressed={pinned}
            className={`h-5.5 w-5.5 rounded-md text-[12.5px] transition-[color,background-color,border-color,opacity] cursor-pointer ${
              pinned
                ? "ds-selected opacity-100"
                : "text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-800 dark:hover:text-zinc-200 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
            }`}
          >
            ★
          </button>
        </div>
      </div>

      {/* 资源指标三列：健康态克制中性色，仅告警/严重态亮语义色 */}
      <div className="grid grid-cols-3 gap-3">
        <div>
          <div className="flex items-baseline justify-between gap-1 text-[12.5px]">
            <span className="text-zinc-500 dark:text-zinc-400">CPU</span>
            <NumCell
              value={fm.percent(node.cpu.usage)}
              className={`font-medium ${
                node.online && (node.cpu.severity === "critical" || node.cpu.severity === "warn")
                  ? severityTone(node.cpu.severity).text
                  : "text-zinc-900 dark:text-zinc-100"
              }`}
            />
          </div>
          <div className="mt-1">
            <MetricBar
              percent={node.cpu.usage}
              severity={node.online ? node.cpu.severity : "offline"}
              heightClass="h-1"
              tone="monochrome"
            />
          </div>
          {showFields.resourceValues && (
            <div className="mt-1 flex items-center justify-between gap-1 text-[11.5px] text-zinc-400 dark:text-zinc-500">
              <span className="shrink-0">{node.cpu.cores ? `${node.cpu.cores}C` : "--"}</span>
              {node.diagnostics.temperature && (
                <span className="shrink-0 tabular-nums whitespace-nowrap">
                  {fm.temperature(node.diagnostics.temperature.valueC).text}
                </span>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={cycleMemoryPref}
          title="点击切换 内存% / 内存用量 / SWAP"
          className="text-left cursor-pointer group/mem"
        >
          <div className="flex items-baseline justify-between gap-1 text-[12.5px]">
            <span className="text-zinc-500 dark:text-zinc-400 group-hover/mem:text-zinc-900 dark:group-hover/mem:text-zinc-200">
              {memLabel}
            </span>
            <NumCell
              value={
                homeMemory.value === "used" && memReading
                  ? fm.bytes(memReading.used)
                  : fm.percent(memReading?.usage)
              }
              className={`font-medium ${
                node.online &&
                memReading &&
                (memReading.severity === "critical" || memReading.severity === "warn")
                  ? severityTone(memReading.severity).text
                  : "text-zinc-900 dark:text-zinc-100"
              }`}
            />
          </div>
          <div className="mt-1">
            <MetricBar
              percent={memReading?.usage ?? null}
              severity={node.online ? (memReading?.severity ?? "unknown") : "offline"}
              heightClass="h-1"
              tone="monochrome"
            />
          </div>
          {showFields.resourceValues && (
            <div className="mt-1 text-[11.5px] text-zinc-400 dark:text-zinc-500 truncate tabular-nums">
              {memReading
                ? `${fm.bytes(memReading.used).text}/${fm.bytes(memReading.total).text}`
                : fm.state("swap", node.swapState).text}
            </div>
          )}
        </button>

        <div>
          <div className="flex items-baseline justify-between gap-1 text-[12.5px]">
            <span className="text-zinc-500 dark:text-zinc-400">硬盘</span>
            <NumCell
              value={fm.percent(fullestPct)}
              className={`font-medium ${
                node.online && (fullestSeverity === "critical" || fullestSeverity === "warn")
                  ? severityTone(fullestSeverity).text
                  : "text-zinc-900 dark:text-zinc-100"
              }`}
            />
          </div>
          <div className="mt-1">
            <MetricBar
              percent={fullestPct}
              severity={node.online ? fullestSeverity : "offline"}
              heightClass="h-1"
              tone="monochrome"
            />
          </div>
          {showFields.resourceValues && (
            <div
              className="mt-1 text-[11.5px] text-zinc-400 dark:text-zinc-500 truncate tabular-nums"
              title={
                hasDistinctFullestDisk && node.fullestDisk && node.disk
                  ? `最满盘 ${node.fullestDisk.mount || "未命名"}：${fm.bytes(node.fullestDisk.used).text}/${fm.bytes(node.fullestDisk.total).text}；整机：${fm.bytes(node.disk.used).text}/${fm.bytes(node.disk.total).text}`
                  : undefined
              }
            >
              {hasDistinctFullestDisk && node.fullestDisk
                ? `${node.fullestDisk.mount ? `${node.fullestDisk.mount} ` : ""}${fm.bytes(node.fullestDisk.used).text}/${fm.bytes(node.fullestDisk.total).text}`
                : node.disk
                  ? `${fm.bytes(node.disk.used).text}/${fm.bytes(node.disk.total).text}`
                  : "--"}
            </div>
          )}
        </div>
      </div>

      {/* 带宽与周期流量：去除内嵌方框，用 1px 细分割线与留白保持呼吸感 */}
      <div className="border-t border-zinc-100 dark:border-zinc-800/75 pt-2.5 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]">
          <div className="flex items-center gap-3 whitespace-nowrap text-zinc-500 dark:text-zinc-400">
            <span>
              ↓{" "}
              <NumCell
                value={fm.speed(node.net.inSpeed)}
                className="font-medium text-zinc-900 dark:text-zinc-100"
              />
            </span>
            <span>
              ↑{" "}
              <NumCell
                value={fm.speed(node.net.outSpeed)}
                className="font-medium text-zinc-900 dark:text-zinc-100"
              />
            </span>
          </div>
          {node.traffic.readState === "ok" && (
            <span className="ml-auto whitespace-nowrap tabular-nums text-[12.5px] text-zinc-600 dark:text-zinc-300">
              {fm.bytes(node.traffic.used, node.traffic.unitBase).text}
              {!node.traffic.unlimited && node.traffic.limit !== null ? (
                <span className="text-zinc-400 dark:text-zinc-500">
                  /{fm.bytes(node.traffic.limit, node.traffic.unitBase).text}
                </span>
              ) : (
                <span className="text-zinc-400 dark:text-zinc-500"> · 不限</span>
              )}
              {node.traffic.overLimit && node.traffic.usedToLimitRatio !== null && (
                <span className="ml-1 font-semibold text-rose-600 dark:text-rose-400">
                  ({fm.ratio(node.traffic.usedToLimitRatio).text})
                </span>
              )}
            </span>
          )}
        </div>

        {node.traffic.readState === "ok" && !node.traffic.unlimited && node.traffic.usage !== null && (
          <MetricBar
            percent={node.traffic.usage}
            severity={node.traffic.overLimit ? "critical" : node.traffic.severity}
            heightClass="h-[3px]"
            tone="monochrome"
          />
        )}

        <div className="flex items-center justify-between gap-2 text-[11.5px] text-zinc-400 dark:text-zinc-500 tabular-nums">
          <span>
            {node.traffic.readState === "ok"
              ? `${
                  node.traffic.unlimited
                    ? "不限量"
                    : fm.trafficPeriod(node.traffic.period, "short").text || "流量"
                }${
                  node.traffic.todayUsed !== null
                    ? ` · 今日 ${fm.bytes(node.traffic.todayUsed, node.traffic.unitBase).text}`
                    : ""
                }`
              : ""}
          </span>
          {node.diagnostics.fan && (
            <span className="font-mono">{fm.rpm(node.diagnostics.fan.rpm).text}</span>
          )}
        </div>
      </div>

      {/* 首页网络情况区：逐线路只 v4 三列（Home / 电信 / 教育网），v6 只在详情/网络质量显示；健康值中性、劣化或丢包才亮色 */}
      {cfg.home.networkHasTargets && net && (showFields.latency || showFields.packetLoss) && (
        <div className={`border-t border-zinc-100 dark:border-zinc-800/75 pt-2.5 ${!node.purchase && !hasTags ? "mt-auto" : ""}`}>
          {homeNetwork === "isp" && visibleTargets.length > 0 ? (
            <div className="grid grid-cols-3 gap-x-2 gap-y-2.5">
              {visibleTargets.map((t) => {
                const isUnresp = t.latencyMs === null && (t.lossPct ?? 0) >= 100;
                const noData = !isUnresp && t.latencyMs === null;
                const latWarn = t.severity === "warn" || t.severity === "critical";
                return (
                  <div key={t.targetId} className="min-w-0 px-0.5" title={t.name}>
                    <div className="truncate text-[12.5px] font-medium text-zinc-600 dark:text-zinc-300">
                      {shortTargetName(t.name)}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-[13.5px] tabular-nums">
                      {showFields.latency && (
                        <span
                          className={
                            isUnresp
                              ? "text-rose-600 dark:text-rose-400 font-semibold"
                              : latWarn && !noData
                                ? `${severityTone(t.severity).text} font-semibold`
                                : noData
                                  ? "text-zinc-400 dark:text-zinc-500 font-semibold"
                                  : "font-semibold text-zinc-900 dark:text-zinc-100"
                          }
                        >
                          {isUnresp ? "无响应" : noData ? "--" : fm.latency(t.latencyMs).text}
                        </span>
                      )}
                      {showFields.packetLoss && t.lossPct !== null && (
                        <span
                          className={`text-[12px] font-mono font-semibold ${
                            t.lossPct >= 3
                              ? "text-rose-600 dark:text-rose-400"
                              : t.lossPct > 0
                                ? "text-amber-600 dark:text-amber-400"
                                : "text-zinc-400 dark:text-zinc-500"
                          }`}
                        >
                          {tightLossText(fm.loss(t.lossPct).text)}
                        </span>
                      )}
                    </div>
                    {settings.showSparklines && (
                      <div
                        className="mt-1"
                        style={{ height: 22 }}
                      >
                        {bucketsByTarget.has(t.targetId) ? (
                          <IspTrendBars
                            buckets={bucketsByTarget.get(t.targetId) ?? []}
                            height={22}
                            showTooltip={false}
                          />
                        ) : (
                          <div
                            className="h-full w-full rounded-[2px] bg-zinc-100/70 dark:bg-zinc-800/50"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[12.5px]">
                <span className="text-zinc-500 dark:text-zinc-400">
                  综合网络
                  {net.scope.targetName && net.scope.mode === "target"
                    ? ` · ${net.scope.targetName}`
                    : ""}
                </span>
                <div className="flex items-center gap-2 font-mono">
                  {showFields.latency && (
                    <span
                      className={
                        net.unresponsive
                          ? "text-rose-600 dark:text-rose-400 font-semibold"
                          : net.latencySeverity === "warn" || net.latencySeverity === "critical"
                            ? `${severityTone(net.latencySeverity).text} font-semibold`
                            : "font-semibold text-zinc-900 dark:text-zinc-100"
                      }
                    >
                      {net.unresponsive ? "无响应" : fm.latency(net.latencyMs).text}
                    </span>
                  )}
                  {showFields.packetLoss && !net.unresponsive && (
                    <span
                      className={`font-semibold ${
                        (net.lossPct ?? 0) >= 3
                          ? "text-rose-600 dark:text-rose-400"
                          : (net.lossPct ?? 0) >= 1
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-zinc-400 dark:text-zinc-500"
                      }`}
                    >
                      丢包 {tightLossText(fm.loss(net.lossPct).text)}
                    </span>
                  )}
                </div>
              </div>
              {settings.showSparklines && net.trend24h.length > 0 && (
                <IspTrendBars buckets={net.trend24h} height={22} />
              )}
            </div>
          )}
        </div>
      )}

      {/* 标签区（支持真实配色与 +N 展开） */}
      {hasTags && (
        <div className={`flex flex-wrap items-center gap-1 pt-0.5 ${node.purchase ? "" : "mt-auto"}`}>
          {visibleTags.map((tag) => (
            <TagPill key={`${tag.name}-${tag.href || ""}`} tag={tag} compact onClick={onFilterTag} />
          ))}
          {hiddenTagCount > 0 && (
            <button
              type="button"
              onClick={() => setTagsExpanded(true)}
              className="rounded-md border border-zinc-200 dark:border-zinc-700 px-1.5 py-0.5 text-[11.5px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 cursor-pointer"
            >
              +{hiddenTagCount}
            </button>
          )}
          {tagsExpanded && node.tags.length > 3 && (
            <button
              type="button"
              onClick={() => setTagsExpanded(false)}
              className="rounded-md px-1 py-0.5 text-[11.5px] text-zinc-400 hover:text-zinc-700 cursor-pointer"
            >
              收起
            </button>
          )}
        </div>
      )}

      {/* 公开购买报价条（细分割线贴底，无第 6 层嵌套方框） */}
      {node.purchase && <PurchaseBar offer={node.purchase} compact />}
    </article>
  );
});

export function HomePage() {
  const ds = getSdk();
  const fm = ds.format;
  const cfg = useConfig();
  const settings = useThemeSettings();
  const overviewRes = useResource(ds.overview);
  const netRes = useResource(ds.network);
  const query = useStore(ds.homeQuery);
  const resultsRes = useResource(ds.homeQuery.results);
  const homeView = useStore(ds.preferences.homeView);
  const homeNetwork = useStore(ds.preferences.homeNetwork);
  const homeSort = useStore(ds.preferences.homeSort);
  const realtimeSort = useStore(ds.preferences.homeRealtimeSort);
  const groupSelMode = useStore(ds.preferences.homeGroupSelection);
  const pinnedList = useStore(ds.preferences.pinned);

  // 实时采样可让出主线程，筛选、顺序、权限和首屏变化必须立即显示。
  const sample = useMemo(
    () => ({ list: resultsRes.data?.list, network: netRes.data, query, homeNetwork, cfg }),
    [resultsRes.data?.list, netRes.data, query, homeNetwork, cfg]
  );
  const deferred = useDeferredValue(homeView === "list" ? null : sample) ?? sample;
  const previous = deferred.list;
  const previousCards = deferred !== sample && deferred.query === query &&
    deferred.homeNetwork === homeNetwork && deferred.cfg === cfg ? previous : null;

  const [hoveredRegion, setHoveredRegion] = useState<string | null>(null);
  const allNodesRes = useResource(ds.nodes);
  const [tool, setToolState] = useState<"nodes" | "drawing" | "compare">(() => {
    const normalize = (v: string | null) =>
      v === "blueprint"
        ? "drawing" // 旧保存值兼容：图纸视图以前存的是 "blueprint"
        : v === "drawing" || v === "compare" || v === "nodes"
          ? v
          : null;
    const saved = normalize(ds.storage.get<string | null>("tool", null));
    if (saved) return saved;
    // 旧存储键迁移：读到旧键的值就写进新键并清空旧键，之后只认新键
    const migrated = normalize(ds.storage.get<string>("bp-tool", ""));
    if (migrated) {
      ds.storage.set<string>("tool", migrated);
      ds.storage.set<string>("bp-tool", "");
      return migrated;
    }
    return settings.defaultView;
  });
  const setTool = (next: "nodes" | "drawing" | "compare") => {
    setToolState(next);
    ds.storage.set<string>("tool", next);
  };
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const pinnedSet = useMemo(() => new Set(pinnedList), [pinnedList]);

  const handleTogglePin = useCallback(
    (sid: string) => {
      ds.preferences.pinned.toggle(sid);
    },
    [ds]
  );

  const toggleTag = useCallback(
    (name: string) => {
      const cur = ds.homeQuery.get().tags ?? [];
      const next = cur.includes(name) ? cur.filter((t) => t !== name) : [...cur, name];
      ds.homeQuery.set({ tags: next });
    },
    [ds]
  );

  // 键盘 `/` 快捷键直达搜索框（不劫持输入框内输入）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  if (resultsRes.availability !== "ok") {
    return (
      <ResourceBanner
        title={fm.availability(resultsRes.availability, resultsRes.error?.code).text}
        detail="当前站点配置暂未开放此节点列表。"
      />
    );
  }
  if (resultsRes.error && !resultsRes.data) {
    return (
      <ResourceBanner
        title="节点数据加载失败"
        detail={fm.error(resultsRes.error).text}
        onRetry={() => resultsRes.refresh()}
      />
    );
  }

  const ov = overviewRes.data;
  const qData = resultsRes.data;
  const isInitialLoading = resultsRes.phase === "loading" && !qData;
  const nodes = qData?.list ?? [];
  const netMap = netRes.data ?? {};
  const selectedGroups = query.groups ?? [];
  const selectedRegions = query.regions ?? [];
  const selectedTags = query.tags ?? [];
  const selectedHealth = query.health ?? [];

  const hasActiveFilters = Boolean(
    query.search ||
      selectedGroups.length ||
      selectedRegions.length ||
      selectedTags.length ||
      selectedHealth.length ||
      (query.status && query.status !== "all") ||
      (query.expiry && query.expiry !== "all")
  );

  const toggleGroup = (id: string) => {
    if (groupSelMode === "single") {
      ds.homeQuery.set({ groups: selectedGroups.includes(id) ? [] : [id] });
    } else {
      const next = selectedGroups.includes(id)
        ? selectedGroups.filter((g) => g !== id)
        : [...selectedGroups, id];
      ds.homeQuery.set({ groups: next });
    }
  };

  const toggleRegion = (code: string) => {
    const next = selectedRegions.includes(code)
      ? selectedRegions.filter((r) => r !== code)
      : [...selectedRegions, code];
    ds.homeQuery.set({ regions: next });
  };

  const toggleHealth = (lvl: NodeView["health"]["level"]) => {
    const next = selectedHealth.includes(lvl)
      ? selectedHealth.filter((h) => h !== lvl)
      : [...selectedHealth, lvl];
    ds.homeQuery.set({ health: next });
  };

  const applySort = (by: SortKey, explicitDir?: "asc" | "desc") => {
    const opt = ds.nodes.sortOptions.find((o) => o.key === by);
    const dir =
      explicitDir ??
      (homeSort.by === by
        ? homeSort.dir === "asc"
          ? "desc"
          : "asc"
        : (opt?.defaultDirection ?? "desc"));
    ds.preferences.homeSort.set({ by, dir });
    ds.homeQuery.set({ sort: { by, dir } });
  };

  const compact = settings.density === "compact" || settings.density === "mini";
  // 仅统计可被「清空全部 / homeQuery.reset()」清除的真实筛选条件，避免排序偏好导致「筛选 N」与「清空全部」口径打架
  const advancedFilterCount =
    selectedHealth.length +
    selectedTags.length +
    (query.expiry && query.expiry !== "all" ? 1 : 0);

  const rowPy = compact ? "py-1.5" : "py-2.5";
  const headPy = compact ? "py-2" : "py-2.5";
  const showListNetwork =
    cfg.home.networkHasTargets && (cfg.home.fields.latency || cfg.home.fields.packetLoss);
  const netSortKey: SortKey = cfg.home.fields.latency ? "latency" : "loss";
  const sortArrow = (key: SortKey) => (
    <span className="inline-block w-2.5 text-center" aria-hidden="true">
      {homeSort.by === key ? (homeSort.dir === "asc" ? "↑" : "↓") : ""}
    </span>
  );
  const ariaSortFor = (key: SortKey): "ascending" | "descending" | "none" =>
    homeSort.by === key ? (homeSort.dir === "asc" ? "ascending" : "descending") : "none";

  return (
    <div className="space-y-3">
      {/* 首页概况：左数右图 + 全宽地区快筛 */}
      {ov && (
        <HomeDashboard
          ov={ov}
          query={query}
          hasActiveFilters={hasActiveFilters}
          hoveredRegion={hoveredRegion}
          onHoverRegion={setHoveredRegion}
          onToggleRegion={toggleRegion}
          onApplySort={applySort}
        />
      )}

      {/* 编号眉题标题栏：图号 —— 站名，细线连接，右侧在线数描边胶囊 */}
      <div className="flex items-center gap-3 pt-1 text-[11.5px] text-zinc-500 dark:text-zinc-400">
        <span className="dw-display shrink-0 whitespace-nowrap font-semibold tracking-[0.14em]" style={{ color: "var(--obs-gold)" }}>00 · DT-26-001</span>
        <span aria-hidden="true" className="h-px flex-1 bg-zinc-300/70 dark:bg-zinc-700/70" />
        <span className="hidden truncate text-[12.5px] font-medium sm:block">{cfg.site.name || "DStatus"} · 运维图纸</span>
        {ov && (
          <span className="shrink-0 rounded-full border border-zinc-300/80 dark:border-zinc-600/80 px-2.5 py-0.5 tabular-nums text-[12.5px]">
            在线 {ov.online}/{ov.total}
          </span>
        )}
      </div>

      {/* 首页工具：节点 / 图纸 / 对比 + 快捷控制 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex gap-1" role="group" aria-label="首页工具">
          {(
            [
              ["nodes", "节点"],
              ["drawing", "图纸"],
              ["compare", "对比"]
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tool === id}
              onClick={() => setTool(id)}
              className="dw-tab"
            >
              {label}
            </button>
          ))}
        </div>
        <span aria-hidden="true" className="hidden h-4 w-px bg-zinc-300/70 dark:bg-zinc-700/70 sm:block" />
        <div className="ds-quick-row inline-flex gap-1 sm:flex-wrap" role="group" aria-label="快捷控制">
          <button
            type="button"
            className="dw-tab !px-2 sm:!px-2.5 !py-1 text-[12.5px]"
            aria-pressed={!hasActiveFilters}
            onClick={() => { ds.homeQuery.reset(); setTool("nodes"); }}
          >
            全部
          </button>
          <button
            type="button"
            className="dw-tab !px-2 sm:!px-2.5 !py-1 text-[12.5px]"
            aria-pressed={query.status === "offline"}
            onClick={() => { ds.homeQuery.set({ status: query.status === "offline" ? "all" : "offline" }); setTool("nodes"); }}
          >
            离线 {qData?.counts.status.offline ?? 0}
          </button>
          <button
            type="button"
            className="dw-tab !px-2 sm:!px-2.5 !py-1 text-[12.5px]"
            aria-pressed={selectedHealth.includes("warn") && selectedHealth.includes("critical")}
            onClick={() => {
              const on = selectedHealth.includes("warn") && selectedHealth.includes("critical");
              ds.homeQuery.set({ health: on ? [] : ["warn", "critical"] });
              setTool("nodes");
            }}
          >
            高负载 {(qData?.counts.health.warn ?? 0) + (qData?.counts.health.critical ?? 0)}
          </button>
          <button
            type="button"
            className="dw-tab !px-2 sm:!px-2.5 !py-1 text-[12.5px]"
            aria-pressed={query.expiry === "within30d"}
            onClick={() => { ds.homeQuery.set({ expiry: query.expiry === "within30d" ? "all" : "within30d" }); setTool("nodes"); }}
          >
            即将到期 {qData?.counts.expiry.within30d ?? 0}
          </button>
          <button
            type="button"
            className="dw-tab !px-2 sm:!px-2.5 !py-1 text-[12.5px]"
            aria-pressed={Boolean(query.pinnedFirst)}
            onClick={() => { ds.homeQuery.set({ pinnedFirst: !query.pinnedFirst }); setTool("nodes"); }}
          >
            ★ 收藏 {qData?.counts.pinned ?? 0}
          </button>
        </div>
      </div>

      {tool === "drawing" ? (
        <DrawingView
          nodes={allNodesRes.data?.list ?? nodes}
          netMap={netMap}
          siteName={cfg.site.name || "DStatus"}
        />
      ) : tool === "compare" ? (
        <CompareView nodes={allNodesRes.data?.list ?? nodes} netMap={netMap} />
      ) : (
        <>
      {/* 极简无框单行目录控制栏（高级筛选按需展开，默认零噪声直出节点） */}
      <section aria-label="节点筛选与排序" className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* 左：节点标题 + 清爽分组切换 */}
          <div className="ds-no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible">
            <h2 className="mr-2 inline-flex shrink-0 items-baseline gap-1.5 text-sm font-semibold text-zinc-950 dark:text-zinc-50">
              <span>节点</span>
              <span className="text-xs font-semibold tabular-nums text-zinc-500 dark:text-zinc-400">
                {isInitialLoading ? "—" : nodes.length}
              </span>
            </h2>
            <button
              type="button"
              onClick={() => ds.homeQuery.set({ groups: [] })}
              className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                selectedGroups.length === 0
                  ? "ds-selected"
                  : "text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-900"
              }`}
            >
              全部
            </button>
            {(qData?.groups ?? [])
              .filter((g) => g.catalogCount > 0)
              .map((g) => {
                const active = selectedGroups.includes(g.id);
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => toggleGroup(g.id)}
                    className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? "ds-selected"
                        : "text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-900"
                    }`}
                  >
                    <span className="inline-block max-w-[10.5rem] truncate align-bottom sm:max-w-none" title={g.name}>{g.name}</span>{" "}
                    <span className="opacity-75 tabular-nums">{g.matchedCount}</span>
                  </button>
                );
              })}
          </div>

          {/* 右：搜索（/快捷键）+ 排序 + 按需筛选 + 三网/视图切换 */}
          <div className="flex w-full sm:w-auto flex-wrap items-center gap-1.5">
            <div className="relative min-w-[7rem] flex-1 sm:flex-initial">
              <input
                ref={searchRef}
                type="search"
                value={query.search ?? ""}
                onChange={(e) => ds.homeQuery.set({ search: e.target.value })}
                placeholder="搜索节点…"
                className="h-8 w-full sm:w-44 lg:w-56 @[1500px]/main:w-64 rounded-lg border border-zinc-200/90 dark:border-zinc-800 bg-transparent px-2.5 sm:pr-7 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 outline-none focus:border-zinc-400 dark:focus:border-zinc-600"
              />
              {!query.search && (
                <kbd className="pointer-events-none hidden sm:inline-flex absolute right-2 top-1/2 -translate-y-1/2 h-4 min-w-4 items-center justify-center rounded border border-zinc-200 dark:border-zinc-800 px-1 font-mono text-[11.5px] text-zinc-400">
                  /
                </kbd>
              )}
            </div>

            <div className="inline-flex h-8 items-center rounded-lg border border-zinc-200/90 dark:border-zinc-800 bg-transparent text-xs">
              <select
                aria-label="排序方式"
                value={homeSort.by}
                onChange={(e) => applySort(e.target.value as SortKey)}
                className="h-full bg-transparent pl-2 pr-1 text-xs text-zinc-700 dark:text-zinc-300 outline-none cursor-pointer"
              >
                {ds.nodes.sortOptions.map((opt) => (
                  <option key={opt.key} value={opt.key} className="bg-white dark:bg-zinc-900">
                    {fm.sort(opt.key).text}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => applySort(homeSort.by, homeSort.dir === "asc" ? "desc" : "asc")}
                className="h-full border-l border-zinc-200/80 dark:border-zinc-800 px-2 text-[12.5px] text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-100 cursor-pointer"
                title={homeSort.dir === "asc" ? "当前升序，点击切降序" : "当前降序，点击切升序"}
                aria-label="切换升序/降序"
              >
                {homeSort.dir === "asc" ? "↑" : "↓"}
              </button>
            </div>

            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                filtersOpen || advancedFilterCount > 0
                  ? "ds-selected"
                  : "border-zinc-200/90 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700"
              }`}
            >
              <svg
                viewBox="0 0 16 16"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
              </svg>
              <span>筛选</span>
              {advancedFilterCount > 0 && (
                <span className="tabular-nums opacity-85">{advancedFilterCount}</span>
              )}
            </button>

            {cfg.home.networkHasTargets && (
              <div className="inline-flex h-8 items-center rounded-lg border border-zinc-200/90 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60 p-0.5 text-[12.5px]">
                <button
                  type="button"
                  onClick={() => ds.preferences.homeNetwork.set("isp")}
                  className={`h-full rounded-md px-2 font-medium cursor-pointer transition-colors ${
                    homeNetwork === "isp"
                      ? "bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-xs"
                      : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                  }`}
                >
                  逐线路
                </button>
                <button
                  type="button"
                  onClick={() => ds.preferences.homeNetwork.set("aggregate")}
                  className={`h-full rounded-md px-2 font-medium cursor-pointer transition-colors ${
                    homeNetwork === "aggregate"
                      ? "bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-xs"
                      : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                  }`}
                >
                  综合
                </button>
              </div>
            )}

            <div className="inline-flex h-8 items-center rounded-lg border border-zinc-200/90 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60 p-0.5">
              <button
                type="button"
                onClick={() => ds.preferences.homeView.set("card")}
                title="卡片视图"
                aria-label="卡片视图"
                className={`inline-flex h-full w-7 items-center justify-center rounded-md cursor-pointer transition-colors ${
                  homeView === "card"
                    ? "bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                }`}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <rect x="2" y="2" width="5" height="5" rx="1" />
                  <rect x="9" y="2" width="5" height="5" rx="1" />
                  <rect x="2" y="9" width="5" height="5" rx="1" />
                  <rect x="9" y="9" width="5" height="5" rx="1" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => ds.preferences.homeView.set("list")}
                title="列表视图"
                aria-label="列表视图"
                className={`inline-flex h-full w-7 items-center justify-center rounded-md cursor-pointer transition-colors ${
                  homeView === "list"
                    ? "bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                }`}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                  <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* 按需展开的高级筛选面板（保留全部专业筛选能力：健康四态 / 到期 / 置顶 / 实时排序 / 多选分组 / 标签目录） */}
        {filtersOpen && (
          <div className="ds-surface rounded-xl border p-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {HEALTH_FILTERS.map((hf) => {
                  const cnt = qData?.counts.health[hf.id] ?? 0;
                  const active = selectedHealth.includes(hf.id);
                  return (
                    <button
                      key={hf.id}
                      type="button"
                      onClick={() => toggleHealth(hf.id)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[12.5px] font-medium transition-colors cursor-pointer ${
                        active
                          ? hf.id === "ok"
                            ? "ds-selected"
                            : severityTone(hf.id).badge
                          : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${severityTone(hf.id).dot}`} />
                      <span>{hf.label}</span>
                      <span className="tabular-nums opacity-70">{cnt}</span>
                    </button>
                  );
                })}
              </div>

              <select
                aria-label="按到期筛选"
                value={query.expiry ?? "all"}
                onChange={(e) => ds.homeQuery.set({ expiry: e.target.value as ExpiryFilter })}
                className="h-7 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-2 text-xs text-zinc-700 dark:text-zinc-300"
              >
                {EXPIRY_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label} ({qData?.counts.expiry[opt.id] ?? 0})
                  </option>
                ))}
              </select>

              <button
                type="button"
                aria-pressed={Boolean(query.pinnedFirst)}
                onClick={() => ds.homeQuery.set({ pinnedFirst: !query.pinnedFirst })}
                className={`h-7 rounded-md border px-2 text-xs font-medium transition-colors cursor-pointer ${
                  query.pinnedFirst
                    ? "ds-selected"
                    : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400"
                }`}
              >
                ★ 置顶优先 ({qData?.counts.pinned ?? 0})
              </button>

              <button
                type="button"
                aria-pressed={realtimeSort}
                onClick={() => {
                  const next = !realtimeSort;
                  ds.preferences.homeRealtimeSort.set(next);
                  ds.homeQuery.set({ realtimeSort: next });
                }}
                className={`h-7 rounded-md border px-2 text-xs font-medium transition-colors cursor-pointer ${
                  realtimeSort
                    ? "ds-selected"
                    : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400"
                }`}
                title="开启后按实时指标每 10 秒自动重排"
              >
                实时排序
              </button>

              {(qData?.groups.filter((g) => g.catalogCount > 0).length ?? 0) > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    ds.preferences.homeGroupSelection.set(
                      groupSelMode === "single" ? "multiple" : "single"
                    )
                  }
                  className="h-7 rounded-md border border-zinc-200 dark:border-zinc-800 px-2 text-[12.5px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 cursor-pointer"
                >
                  {groupSelMode === "multiple" ? "多选分组" : "单选分组"}
                </button>
              )}

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => ds.homeQuery.reset()}
                  className="ml-auto h-7 rounded-md px-2 text-xs text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-100 cursor-pointer"
                >
                  清空全部
                </button>
              )}
            </div>

            {cfg.home.tagsVisible && (qData?.tags.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-zinc-100 dark:border-zinc-800/80 pt-2">
                <span className="shrink-0 text-[12.5px] text-zinc-400">标签</span>
                {qData!.tags.map((t) => {
                  const active = selectedTags.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => toggleTag(t.id)}
                      className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                        active
                          ? "ds-selected"
                          : "border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:border-zinc-400"
                      }`}
                    >
                      {t.name} <span className="opacity-65 tabular-nums">{t.matchedCount}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 节点主体区：首次加载 / 空态 / 卡片网格 / 可排序列表 */}
      {isInitialLoading ? (
        <div
          role="status"
          aria-live="polite"
          className="min-h-[420px] flex items-center justify-center text-xs text-zinc-500 dark:text-zinc-400 ds-delayed-loading"
        >
          正在加载节点数据…
        </div>
      ) : nodes.length === 0 ? (
        <ResourceBanner
          title={hasActiveFilters ? "没有符合当前筛选条件的节点" : "暂无可展示的节点"}
          detail={hasActiveFilters ? "可清除部分筛选条件后重试。" : "请稍候或联系站点管理员。"}
          actionLabel={hasActiveFilters ? "清空筛选" : "刷新数据"}
          onRetry={() => (hasActiveFilters ? ds.homeQuery.reset() : resultsRes.refresh())}
        />
      ) : homeView === "list" ? (
        <div
          className={`ds-surface overflow-x-auto max-sm:overflow-x-visible rounded-xl ${
            cfg.home.listStyle === "split" ? "border-0 bg-transparent!" : "border"
          }`}
        >
          <table className="ds-mtable w-full min-w-[760px] text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-200/80 dark:border-zinc-800 text-[12.5px] text-zinc-500 dark:text-zinc-400">
                <th className={`${headPy} pl-4 pr-2 font-medium`} aria-sort={ariaSortFor("name")}>
                  <button type="button" onClick={() => applySort("name")} className="inline-flex items-center gap-0.5 whitespace-nowrap cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">
                    <span>节点</span>
                    {sortArrow("name")}
                  </button>
                </th>
                <th className={`px-2 ${headPy} font-medium`} aria-sort={ariaSortFor("cpu")}>
                  <button type="button" onClick={() => applySort("cpu")} className="inline-flex items-center gap-0.5 whitespace-nowrap cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">
                    <span>CPU</span>
                    {sortArrow("cpu")}
                  </button>
                </th>
                <th className={`px-2 ${headPy} font-medium`} aria-sort={ariaSortFor("memory")}>
                  <button type="button" onClick={() => applySort("memory")} className="inline-flex items-center gap-0.5 whitespace-nowrap cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">
                    <span>内存</span>
                    {sortArrow("memory")}
                  </button>
                </th>
                <th className={`px-2 ${headPy} font-medium`} aria-sort={ariaSortFor("disk")}>
                  <button type="button" onClick={() => applySort("disk")} className="inline-flex items-center gap-0.5 whitespace-nowrap cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">
                    <span>硬盘</span>
                    {sortArrow("disk")}
                  </button>
                </th>
                <th className={`px-2 ${headPy} font-medium`} aria-sort={ariaSortFor("inSpeed")}>
                  <button type="button" onClick={() => applySort("inSpeed")} className="inline-flex items-center gap-0.5 whitespace-nowrap cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">
                    <span>实时速率</span>
                    {sortArrow("inSpeed")}
                  </button>
                </th>
                <th className={`px-2 ${headPy} font-medium`} aria-sort={ariaSortFor("remainingTraffic")}>
                  <button type="button" onClick={() => applySort("remainingTraffic")} className="inline-flex items-center gap-0.5 whitespace-nowrap cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">
                    <span>流量</span>
                    {sortArrow("remainingTraffic")}
                  </button>
                </th>
                {showListNetwork && (
                  <th className={`px-2 ${headPy} font-medium`} aria-sort={ariaSortFor(netSortKey)}>
                    <button type="button" onClick={() => applySort(netSortKey)} className="inline-flex items-center gap-0.5 whitespace-nowrap cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">
                      <span>网络</span>
                      {sortArrow(netSortKey)}
                    </button>
                  </th>
                )}
                <th
                  className={`${headPy} pl-2 pr-4 text-right font-medium`}
                  aria-sort={cfg.home.fields.expireTime ? ariaSortFor("expiry") : undefined}
                >
                  {cfg.home.fields.expireTime ? (
                    <button type="button" onClick={() => applySort("expiry")} className="inline-flex items-center justify-end gap-0.5 whitespace-nowrap cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">
                      <span>到期 / 置顶</span>
                      {sortArrow("expiry")}
                    </button>
                  ) : (
                    <span>置顶</span>
                  )}
                </th>
              </tr>
            </thead>
            <tbody
              className={
                cfg.home.listStyle === "split"
                  ? "divide-y divide-transparent"
                  : "divide-y divide-zinc-100 dark:divide-zinc-800/80"
              }
            >
              {nodes.map((node) => {
                const net = netMap[node.sid];
                const tone = severityTone(node.health.level);
                const canDetail = node.detailAvailability === "ok" && cfg.pages.includes("node");
                const fullest = node.fullestDisk?.percent ?? node.disk?.usage ?? null;
                const fullestSeverity =
                  fullest === null
                    ? "unknown"
                    : fullest >= 90
                      ? "critical"
                      : fullest >= 80
                        ? "warn"
                        : "ok";
                const isPinned = pinnedSet.has(node.sid);
                return (
                  <tr
                    key={node.sid}
                    className="hover:bg-zinc-50/80 dark:hover:bg-zinc-900/60 transition-colors"
                  >
                    <td className={`${rowPy} pl-4 pr-2`}>
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${tone.dot}`} />
                        <RegionIcon region={node.region} size="sm" title={fm.region(node.region, "short").text} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {canDetail ? (
                              <a
                                href={ds.router.href("node", { sid: node.sid })}
                                className="ds-node-name font-medium text-zinc-950 dark:text-zinc-50 hover:underline sm:truncate sm:max-w-[12rem] lg:max-w-[18rem] @[1400px]/main:max-w-[26rem]" title={node.name}
                              >
                                {node.name}
                              </a>
                            ) : (
                              <span className="ds-node-name font-medium text-zinc-950 dark:text-zinc-50 sm:truncate sm:max-w-[12rem] lg:max-w-[18rem] @[1400px]/main:max-w-[26rem]" title={node.name}>
                                {node.name}
                              </span>
                            )}
                            {node.protocol && (
                              <span className="rounded border border-zinc-200 dark:border-zinc-700 px-1 text-[11px] font-mono text-zinc-500">
                                {fm.protocol(node.protocol).text}
                              </span>
                            )}
                          </div>
                          <div className="text-[11.5px] text-zinc-400 max-sm:line-clamp-1 sm:truncate sm:max-w-[14rem] lg:max-w-[20rem] @[1400px]/main:max-w-[28rem]">
                            {fm.region(node.region, "short").text}
                            {node.groups.length > 0 ? ` · ${node.groups.map((g) => g.name).join("/")}` : ""}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td data-l="CPU" className={`px-2 ${rowPy}`}>
                      <div className="inline-flex items-center gap-2">
                        <NumCell
                          value={fm.percent(node.cpu.usage)}
                          className={
                            node.online && (node.cpu.severity === "critical" || node.cpu.severity === "warn")
                              ? severityTone(node.cpu.severity).text
                              : "text-zinc-900 dark:text-zinc-100"
                          }
                        />
                        <div className="hidden @[1280px]/main:block w-11">
                          <MetricBar
                            percent={node.cpu.usage}
                            severity={node.online ? node.cpu.severity : "offline"}
                            heightClass="h-1"
                            tone="monochrome"
                          />
                        </div>
                      </div>
                    </td>
                    <td data-l="内存" className={`px-2 ${rowPy}`}>
                      <div className="inline-flex items-center gap-2">
                        <NumCell
                          value={fm.percent(node.memory?.usage)}
                          className={
                            node.online &&
                            node.memory &&
                            (node.memory.severity === "critical" || node.memory.severity === "warn")
                              ? severityTone(node.memory.severity).text
                              : "text-zinc-900 dark:text-zinc-100"
                          }
                        />
                        <div className="hidden @[1280px]/main:block w-11">
                          <MetricBar
                            percent={node.memory?.usage ?? null}
                            severity={node.online ? (node.memory?.severity ?? "unknown") : "offline"}
                            heightClass="h-1"
                            tone="monochrome"
                          />
                        </div>
                      </div>
                    </td>
                    <td data-l="硬盘" className={`px-2 ${rowPy}`}>
                      <div className="inline-flex items-center gap-2">
                        <NumCell
                          value={fm.percent(fullest)}
                          className={
                            node.online && (fullestSeverity === "critical" || fullestSeverity === "warn")
                              ? severityTone(fullestSeverity).text
                              : "text-zinc-900 dark:text-zinc-100"
                          }
                        />
                        <div className="hidden @[1280px]/main:block w-11">
                          <MetricBar
                            percent={fullest}
                            severity={node.online ? fullestSeverity : "offline"}
                            heightClass="h-1"
                            tone="monochrome"
                          />
                        </div>
                      </div>
                    </td>
                    <td data-l="实时速率" className={`px-2 ${rowPy} font-mono text-[12.5px]`}>
                      <div>↓ <NumCell value={fm.speed(node.net.inSpeed)} /></div>
                      <div className="text-zinc-400">↑ <NumCell value={fm.speed(node.net.outSpeed)} /></div>
                    </td>
                    <td data-l="流量" className={`ds-mt-wide px-2 ${rowPy} font-mono text-[12.5px] whitespace-nowrap`}>
                      {node.traffic.readState === "ok" ? (
                        <>
                          <span>{fm.bytes(node.traffic.used, node.traffic.unitBase).text}</span>
                          {!node.traffic.unlimited && node.traffic.limit !== null ? (
                            <span className="text-zinc-400 dark:text-zinc-500">
                              {" / "}
                              {fm.bytes(node.traffic.limit, node.traffic.unitBase).text}
                            </span>
                          ) : (
                            <span className="text-zinc-400 dark:text-zinc-500"> · 不限</span>
                          )}
                          {node.traffic.overLimit && node.traffic.usedToLimitRatio !== null && (
                            <span className="ml-1 font-semibold text-rose-600 dark:text-rose-400">
                              ({fm.ratio(node.traffic.usedToLimitRatio).text})
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-zinc-400 dark:text-zinc-500">
                          {node.traffic.readState === "loading" || node.traffic.readState === "pending"
                            ? fm.trafficState(node.traffic).text
                            : "--"}
                        </span>
                      )}
                    </td>
                    {showListNetwork && (
                      <td data-l="网络" className={` px-2 ${rowPy} font-mono text-[12.5px] whitespace-nowrap`}>
                        {net ? (
                          net.unresponsive ? (
                            <span className="text-rose-600 dark:text-rose-400 font-semibold">无响应</span>
                          ) : homeNetwork === "isp" && net.targets.some((t) => !isV6Target(t.name)) ? (
                            <>
                              <span className="hidden @[1280px]/main:inline-flex items-baseline gap-2.5">
                                {sortTargets(net.targets).filter((t) => !isV6Target(t.name)).map((t) => {
                                  const notConfigured = false;
                                  const isUnresp = t.latencyMs === null && (t.lossPct ?? 0) >= 100;
                                  const latWarn = t.severity === "warn" || t.severity === "critical";
                                  return (
                                    <span key={t.targetId} title={t.name} className="inline-flex items-baseline gap-2">
                                      <span className="font-sans text-[11.5px] text-zinc-400 dark:text-zinc-500">
                                        {shortTargetName(t.name)}
                                      </span>
                                      <span
                                        className={
                                          isUnresp
                                            ? "text-rose-600 dark:text-rose-400 font-semibold"
                                            : latWarn
                                              ? `${severityTone(t.severity).text} font-semibold`
                                              : notConfigured
                                                ? "text-zinc-400 dark:text-zinc-500 font-semibold"
                                                : "font-semibold text-zinc-900 dark:text-zinc-100"
                                        }
                                      >
                                        {notConfigured ? (
                                          "未配置"
                                        ) : isUnresp ? (
                                          "无响应"
                                        ) : cfg.home.fields.latency ? (
                                          t.latencyMs === null ? "--" : fm.latency(t.latencyMs).text
                                        ) : (
                                          tightLossText(fm.loss(t.lossPct).text)
                                        )}
                                      </span>
                                      {cfg.home.fields.latency &&
                                        cfg.home.fields.packetLoss &&
                                        !notConfigured &&
                                        t.lossPct !== null && (
                                          <span
                                            className={`text-[11.5px] font-semibold ${
                                              (t.lossPct ?? 0) >= 3
                                                ? "text-rose-600 dark:text-rose-400"
                                                : (t.lossPct ?? 0) > 0
                                                  ? "text-amber-600 dark:text-amber-400"
                                                  : "text-zinc-400 dark:text-zinc-500"
                                            }`}
                                          >
                                            {tightLossText(fm.loss(t.lossPct).text)}
                                          </span>
                                        )}
                                    </span>
                                  );
                                })}
                              </span>
                              <span className="inline-flex @[1280px]/main:hidden items-baseline gap-1.5">
                                {cfg.home.fields.latency && (
                                  <span
                                    className={`font-semibold ${
                                      net.latencySeverity === "warn" || net.latencySeverity === "critical"
                                        ? severityTone(net.latencySeverity).text
                                        : "text-zinc-900 dark:text-zinc-100"
                                    }`}
                                  >
                                    <NumCell value={fm.latency(net.latencyMs)} unitClassName="font-semibold text-zinc-500 dark:text-zinc-400 text-[0.85em]" />
                                  </span>
                                )}
                                {cfg.home.fields.packetLoss && (
                                  <span
                                    className={`font-semibold ${
                                      (net.lossPct ?? 0) >= 3 || net.lossSeverity === "critical"
                                        ? "text-rose-600 dark:text-rose-400"
                                        : (net.lossPct ?? 0) >= 1 || net.lossSeverity === "warn"
                                          ? "text-amber-600 dark:text-amber-400"
                                          : "text-zinc-400 dark:text-zinc-500"
                                    }`}
                                  >
                                    {tightLossText(fm.loss(net.lossPct).text)}
                                  </span>
                                )}
                              </span>
                            </>
                          ) : (
                            <span className="inline-flex items-baseline gap-1.5">
                              {cfg.home.fields.latency && (
                                <span
                                  className={`font-semibold ${
                                    net.latencySeverity === "warn" || net.latencySeverity === "critical"
                                      ? severityTone(net.latencySeverity).text
                                      : "text-zinc-900 dark:text-zinc-100"
                                  }`}
                                >
                                  <NumCell value={fm.latency(net.latencyMs)} unitClassName="font-semibold text-zinc-500 dark:text-zinc-400 text-[0.85em]" />
                                </span>
                              )}
                              {cfg.home.fields.packetLoss && (
                                <span
                                  className={`font-semibold ${
                                    (net.lossPct ?? 0) >= 3 || net.lossSeverity === "critical"
                                      ? "text-rose-600 dark:text-rose-400"
                                      : (net.lossPct ?? 0) >= 1 || net.lossSeverity === "warn"
                                        ? "text-amber-600 dark:text-amber-400"
                                        : "text-zinc-400 dark:text-zinc-500"
                                  }`}
                                >
                                  {tightLossText(fm.loss(net.lossPct).text)}
                                </span>
                              )}
                            </span>
                          )
                        ) : (
                          <span className="text-zinc-400 dark:text-zinc-500">--</span>
                        )}
                      </td>
                    )}
                    <td data-l="到期" className={`max-sm:text-left ${rowPy} pl-2 pr-4 text-right`}>
                      <div className="inline-flex items-center gap-1.5">
                        {cfg.home.fields.expireTime && node.expiry.state !== "unset" && (
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[11.5px] font-medium tabular-nums ${
                              node.expiry.severity === "critical" || node.expiry.severity === "warn"
                                ? severityTone(node.expiry.severity).badge
                                : "border-transparent text-zinc-500 dark:text-zinc-400 bg-zinc-100/80 dark:bg-zinc-800/80"
                            }`}
                            title={fm.expiry(node.expiry, "date").fullText}
                          >
                            {fm.expiry(node.expiry, "remaining").text}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => ds.preferences.pinned.toggle(node.sid)}
                          title={isPinned ? "取消本机置顶" : "本机置顶此节点"}
                          aria-label={isPinned ? "取消置顶" : "置顶"}
                          aria-pressed={isPinned}
                          className={`cursor-pointer text-xs transition-colors ${
                            isPinned
                              ? "text-zinc-900 dark:text-zinc-100"
                              : "text-zinc-300 dark:text-zinc-600 hover:text-zinc-600 dark:hover:text-zinc-400"
                          }`}
                        >
                          ★
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className={`grid ${
            settings.density === "mini"
              ? "grid-cols-[repeat(auto-fill,minmax(min(100%,270px),1fr))] gap-3"
              : settings.density === "comfortable"
                ? "grid-cols-[repeat(auto-fill,minmax(min(100%,360px),1fr))] gap-4"
                : settings.density === "large"
                  ? "grid-cols-[repeat(auto-fill,minmax(min(100%,420px),1fr))] gap-5"
                  : "grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3"
          }`}
        >
          {nodes.map((node, i) => {
            const old = previousCards?.[i];
            const net = netMap[node.sid];
            const oldNet = deferred.network?.[node.sid];
            const defer = old && node.sid === old.sid && node.detailAvailability === old.detailAvailability &&
              node.online === old.online && node.health.level === old.health.level &&
              net?.availability === oldNet?.availability;
            return (
              <NodeCard
                key={node.sid}
                node={defer ? old : node}
                net={defer ? oldNet : net}
                pinned={pinnedSet.has(node.sid)}
                compact={compact}
                index={i}
                onTogglePin={handleTogglePin}
                onFilterTag={toggleTag}
              />
            );
          })}
        </div>
      )}
        </>
      )}
    </div>
  );
}
