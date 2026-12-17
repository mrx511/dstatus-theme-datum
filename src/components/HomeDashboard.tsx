import React, { useEffect, useRef, useState } from "react";
import type { HomeQueryValue, OverviewValue, SortKey } from "../dstatus-theme";
import { getSdk, NumCell, Sep, useConfig, useResource, useStore, useThemeSettings } from "../sdk";
import { RegionFilterStrip, WorldMapPanel } from "./WorldMapPanel";

interface SpeedSample {
  t: number;
  inBps: number;
  outBps: number;
}

/** 走势保留最近 30 次推送，满了整体左移；横轴无刻度，现有样本铺满格宽，不留半截空线 */
const TREND_SLOTS = 30;
/** 超过这么久没有新数据（切到别的页、断线），回来后重新画，不把前后两段硬连成一条线 */
const TREND_GAP_MS = 20_000;

/** 模块级缓冲：短暂切页返回时保留走势，只记真实推送，不造历史 */
const trend = { samples: [] as SpeedSample[], ceiling: 0 };

function recordSpeed(inBps: number | null, outBps: number | null) {
  if (inBps !== null || outBps !== null) {
    const now = Date.now();
    const next = { t: now, inBps: Math.max(0, inBps ?? 0), outBps: Math.max(0, outBps ?? 0) };
    const last = trend.samples[trend.samples.length - 1];
    if (last && now - last.t > TREND_GAP_MS) trend.samples.length = 0;
    if (last && now - last.t < 900) trend.samples[trend.samples.length - 1] = next;
    else trend.samples.push(next);
    if (trend.samples.length > TREND_SLOTS) trend.samples.shift();

    // 纵轴从 0 起、上下行共用一个量程；只在峰值顶破或回落到四成以下时换档，平稳时线不上下乱跳
    let peak = 0;
    for (const s of trend.samples) peak = Math.max(peak, s.inBps, s.outBps);
    if (peak > trend.ceiling || peak < trend.ceiling * 0.4) trend.ceiling = peak * 1.25;
  }
  return { samples: [...trend.samples], ceiling: trend.ceiling || 1 };
}

/**
 * 估算一行数值在 1em 字号下的宽度（em），喂给 CSS 的 --ds-fit：
 * 格宽 / 这个数就是「刚好放得下」的字号。系统无衬线的等宽数字约
 * 0.58em，标点窄、中文满格；宁可估宽 4%，也不要差一口气被裁掉。
 * parts 里 ratio 是该段相对主数值的字号（小号单位约 0.5）。
 */
function fitEm(parts: { t: string; ratio?: number }[]): number {
  const w = (c: string) =>
    /[0-9]/.test(c) ? 0.59
    : ".,".includes(c) ? 0.31
    : c === " " ? 0.28
    : "/|".includes(c) ? 0.38
    : "¥$€£".includes(c) ? 0.64
    : c === "%" ? 0.95
    : c === "-" || c === "—" ? 0.5
    : /[\u2e80-\u9fff\uff00-\uffef]/.test(c) ? 1
    : "↑↓".includes(c) ? 0.72
    : c === "M" ? 0.88 : c === "W" ? 0.95 : c === "i" || c === "l" ? 0.28
    : 0.64;
  const total = parts.reduce(
    (sum, part) => sum + (part.ratio ?? 1) * [...part.t].reduce((a, c) => a + w(c), 0),
    0
  );
  return Math.max(1, total * 1.04);
}
const fitStyle = (parts: { t: string; ratio?: number }[]) =>
  ({ "--ds-fit": fitEm(parts).toFixed(3) }) as React.CSSProperties;

/** 同步读取并监听媒体查询（只用来判断「移动端隐藏地图」是否生效，版式本身全走 CSS 断点） */
function useMediaMatch(query: string, fallback = false): boolean {
  const [matched, setMatched] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : fallback
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    setMatched(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setMatched(e.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matched;
}

/** 指标横带里的实时吞吐：下行金线带淡填充、上行灰线，只记真实推送，不足两个点时不画线 */
function ObservatorySpeed({ speed }: { speed: OverviewValue["speed"] }) {
  const ds = getSdk();
  const fm = ds.format;
  const [{ samples, ceiling }, setTrend] = useState(() => recordSpeed(speed.in, speed.out));
  useEffect(() => {
    setTrend(recordSpeed(speed.in, speed.out));
  }, [speed.in, speed.out]);

  const live = speed.in !== null || speed.out !== null;
  const points = live ? samples : [];
  const W = 320;
  const H = 42;
  const line = (pick: (s: SpeedSample) => number) =>
    points.length >= 2
      ? ds.sparkline(points.map(pick), { width: W, height: H, min: 0, max: ceiling })
      : "";
  const inLine = line((s) => s.inBps);
  const outLine = line((s) => s.outBps);

  return (
    <div>
      <div
        className="ds-obs-speed flex flex-wrap items-baseline gap-x-5 gap-y-0.5 tabular-nums"
        style={{ color: "var(--obs-ink)" }}
      >
        {(
          [
            { arrow: "↓", lab: "下行", v: fm.speed(speed.in), main: true },
            { arrow: "↑", lab: "上行", v: fm.speed(speed.out), main: false }
          ] as const
        ).map((side) => (
          <span
            key={side.lab}
            className="ds-speed-side"
            style={fitStyle([
              { t: `${side.arrow} ${side.v.num}` },
              { t: ` ${side.v.unit ?? ""} `, ratio: 0.54 },
              { t: side.lab, ratio: 0.5 }
            ])}
          >
            <span style={side.main ? { color: "var(--obs-gold)" } : undefined} className={side.main ? "" : "opacity-75"}>
              {side.arrow}
            </span>{" "}
            {side.main ? (
              <strong className="font-semibold">{side.v.num}</strong>
            ) : (
              <span className="opacity-85">{side.v.num}</span>
            )}
            {side.v.unit && <span className="ds-speed-unit"> {side.v.unit}</span>}
            <span className="ds-speed-lab ml-1.5 text-[11.5px] opacity-60">{side.lab}</span>
          </span>
        ))}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="mt-1.5 block h-[42px] w-full overflow-visible"
        role="img"
        aria-label="实时上下行变化趋势"
      >
        <defs>
          <linearGradient id="ds-obs-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--obs-gold)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--obs-gold)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {inLine && <path d={`${inLine} L${W} ${H} L0 ${H} Z`} fill="url(#ds-obs-fill)" stroke="none" />}
        {outLine && (
          <path
            d={outLine}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.35"
            strokeWidth={1.2}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {inLine && (
          <path
            d={inLine}
            fill="none"
            stroke="var(--obs-gold)"
            strokeWidth={1.8}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
    </div>
  );
}

/**
 * 首页概况（正式默认）：
 * - 不对称构图：左侧巨型在线数 + 状态行 + 地区芯片，右侧深墨点阵地球，
 *   地球背后留一圈测绘圆环当图纸痕迹；下方一条发丝线分格的指标横带。
 * - 横带四格全是站长自己的经营指标：配额流量（进度线 + 今日）、
 *   剩余价值（可切换口径 + 月均）、实时上下行（小折线）、到期提醒（最近节点 + 天数）。
 * - 断点全走 CSS（见 style.css 的 .ds-obs-*）：桌面左右分置，平板收窄地球，
 *   窄屏大数字在上、地球居中在下，横带两列再到单列，无横向溢出。
 * - 关闭地图或移动端隐藏地图时只去掉地球列，大数字与横带原样保留。
 */
export function HomeDashboard({
  ov,
  query,
  hasActiveFilters,
  hoveredRegion,
  onHoverRegion,
  onToggleRegion,
  onApplySort
}: {
  ov: OverviewValue;
  query: HomeQueryValue;
  hasActiveFilters: boolean;
  hoveredRegion: string | null;
  onHoverRegion: (code: string | null) => void;
  onToggleRegion: (code: string) => void;
  onApplySort: (by: SortKey, explicitDir?: "asc" | "desc") => void;
}) {
  const ds = getSdk();
  const fm = ds.format;
  const cfg = useConfig();
  const conn = useStore(ds.connection);
  const features = useStore(ds.features);
  const assetRes = useResource(ds.assetPreview);
  const allNodesRes = useResource(ds.nodes);
  const assetDisplay = useStore(ds.preferences.assetDisplay);
  const themeSettings = useThemeSettings();

  const isTabletUp = useMediaMatch("(min-width: 640px)", true);

  const [mapView, setMapView] = useState<"2d" | "3d">(cfg.home.regionMap.view);
  useEffect(() => {
    setMapView(cfg.home.regionMap.view);
  }, [cfg.home.regionMap.view]);

  const [expiryOpen, setExpiryOpen] = useState(false);
  const [nowSec, setNowSec] = useState(() => Date.now() / 1000);
  const expiryBoxRef = useRef<HTMLDivElement>(null);

  const assetAnimated = Boolean(cfg.home.assetPreview.animation && assetRes.data?.ratePerSecond);
  useEffect(() => {
    if (!assetAnimated) return;
    const id = window.setInterval(() => setNowSec(Date.now() / 1000), 1000);
    return () => window.clearInterval(id);
  }, [assetAnimated]);

  useEffect(() => {
    if (!expiryOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (expiryBoxRef.current && !expiryBoxRef.current.contains(e.target as Node)) {
        setExpiryOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpiryOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [expiryOpen]);

  const showNodes = cfg.home.nodesEnabled;
  const assetAllowed = Boolean(
    cfg.home.assetPreview.visible &&
      features["asset-preview"]?.availability === "ok" &&
      assetRes.availability === "ok"
  );
  const showAssetSlot = Boolean(
    assetAllowed &&
      (assetRes.data
        ? assetRes.data.coverage !== "empty"
        : assetRes.phase === "loading" && ov.total > 0)
  );
  const mapVisible = Boolean(
    themeSettings.showGlobe &&
      ov.regions.length > 0 &&
      cfg.home.regionMap.enabled &&
      features["region-map"]?.availability === "ok"
  );
  const showMapStage = mapVisible && (isTabletUp || !cfg.home.regionMap.hideMobile);
  const regionsVisible = Boolean(cfg.home.region.enabled && ov.regions.length > 0);

  if (!showNodes && !showAssetSlot && !mapVisible && !regionsVisible) return null;

  const assetData =
    showAssetSlot && assetRes.data && assetRes.data.coverage !== "empty" ? assetRes.data : null;
  const assetDigits = cfg.home.assetPreview.digits ?? 2;
  const assetElapsed =
    assetData && assetAnimated && assetData.calculatedAt !== null
      ? Math.max(0, Math.min(3600, nowSec - assetData.calculatedAt))
      : 0;
  const assetDelta =
    assetData && assetElapsed > 0 && assetData.ratePerSecond
      ? assetElapsed * assetData.ratePerSecond
      : 0;
  const isRemaining = assetDisplay === "remaining";
  const assetAmount = assetData
    ? isRemaining
      ? assetData.remaining !== null
        ? Math.max(0, assetData.remaining - assetDelta)
        : null
      : assetData.created !== null
        ? assetData.created + assetDelta
        : null
    : null;

  const periodRatio =
    ov.periodTraffic.used !== null &&
    ov.periodTraffic.limit !== null &&
    ov.periodTraffic.limit > 0
      ? Math.min(100, (ov.periodTraffic.used / ov.periodTraffic.limit) * 100)
      : null;

  const expiredCount = ov.expiryCounts.expired;
  const within7dCount = ov.expiryCounts.within7d;
  const within30dCount = ov.expiryCounts.within30d;
  const hasExpiryAlert = expiredCount > 0 || within30dCount > 0;

  // ov.expiringSoon 只含 7 天内；横带要列「30 天内最近的节点」，所以从完整节点集
  // 按 SDK 给的 daysLeft 排（天数口径仍是主控的，主题不自己算日期）。
  // 节点集读不到时回退到 expiringSoon，不编造。
  const upcoming = (() => {
    const list = allNodesRes.data?.list;
    if (!list) return ov.expiringSoon;
    return list
      .flatMap((n) =>
        n.expiry.daysLeft !== null && n.expiry.daysLeft >= 0 && n.expiry.daysLeft <= 30
          ? [{ sid: n.sid, name: n.name, daysLeft: n.expiry.daysLeft }]
          : []
      )
      .sort((a, b) => a.daysLeft - b.daysLeft);
  })();

  const selectedRegions = query.regions ?? [];
  const isLive =
    ov.online > 0 && conn.state !== "offline" && conn.state !== "reconnecting" && !conn.paused;
  const onlinePct = ov.total > 0 ? Math.round((ov.online / ov.total) * 100) : 0;

  const trafficCell = showNodes ? (
    <div key="traffic" className="ds-obs-cell ds-obs-cell-traffic" data-no="A-1">
      <div className="ds-obs-k">
        {ov.periodTraffic.nodeCount > 0
          ? `配额流量 · ${ov.periodTraffic.nodeCount} 台`
          : "全站累计流量"}
      </div>
      {ov.periodTraffic.nodeCount > 0 ? (
        <>
          <div
            className="ds-obs-v"
            style={fitStyle([
              { t: fm.bytes(ov.periodTraffic.used).num },
              { t: ` ${fm.bytes(ov.periodTraffic.used).unit ?? ""}`, ratio: 0.5 },
              ...(ov.periodTraffic.limit !== null
                ? [{ t: ` / ${fm.bytes(ov.periodTraffic.limit).text}`, ratio: 0.5 }]
                : [])
            ])}
          >
            <NumCell value={fm.bytes(ov.periodTraffic.used)} align="left" unitClassName="ds-obs-unit" />
            {ov.periodTraffic.limit !== null && (
              <small>/ {fm.bytes(ov.periodTraffic.limit).text}</small>
            )}
          </div>
          {periodRatio !== null && (
            <div
              className="ds-obs-progress"
              role="img"
              aria-label={`配额已用 ${periodRatio.toFixed(1)}%`}
            >
              <i
                data-tone={periodRatio >= 90 ? "critical" : periodRatio >= 80 ? "warn" : "ok"}
                style={{ transform: `scaleX(${periodRatio / 100})` }}
              />
            </div>
          )}
          <div className="ds-obs-s">
            <span className="ds-seg">今日 {fm.bytes(ov.todayTraffic.used).text}</span>
            {periodRatio !== null && (
              <span className="ds-seg"><Sep />已用 {periodRatio.toFixed(1)}%</span>
            )}
            {ov.periodTraffic.highUsageCount > 0 && (
              <button
                type="button"
                onClick={() => onApplySort(ov.periodTraffic.suggestedSort, "asc")}
                className="ds-seg font-medium text-amber-600 hover:underline dark:text-amber-400 cursor-pointer sm:ml-2"
              >
                {ov.periodTraffic.highUsageCount} 台超 80%
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div
            className="ds-obs-v ds-obs-v-compact"
            style={fitStyle([
              { t: `↓ ${fm.bytes(ov.traffic.in).text}` },
              { t: ` ↑ ${fm.bytes(ov.traffic.out).text}`, ratio: 0.59 }
            ])}
          >
            ↓ {fm.bytes(ov.traffic.in).text}
            <small>↑ {fm.bytes(ov.traffic.out).text}</small>
          </div>
          <div className="ds-obs-s">
            <span className="ds-seg">今日全站 {fm.bytes(ov.todayTraffic.used).text}</span>
          </div>
        </>
      )}
    </div>
  ) : null;

  const assetCell = showAssetSlot ? (
    <div key="asset" className="ds-obs-cell ds-obs-cell-asset" data-no="A-2">
      <button
        type="button"
        disabled={!assetData}
        onClick={() =>
          assetData && ds.preferences.assetDisplay.set(isRemaining ? "created" : "remaining")
        }
        title="点击切换「剩余价值 / 已创造价值」"
        className="ds-obs-k group inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-default"
      >
        <span>{isRemaining ? "当前剩余价值" : "累计已创造价值"}</span>
        <span className="ds-obs-switch">切换</span>
      </button>
      <div
        className="ds-obs-v"
        style={
          assetData
            ? fitStyle([
                { t: fm.money(assetAmount, assetData.currency, assetDigits).num },
                { t: ` ${fm.money(assetAmount, assetData.currency, assetDigits).unit ?? ""}`, ratio: 0.5 }
              ])
            : undefined
        }
      >
        {assetData ? (
          <NumCell value={fm.money(assetAmount, assetData.currency, assetDigits)} align="left" unitClassName="ds-obs-unit" />
        ) : (
          "—"
        )}
      </div>
      <div className="ds-obs-s">
        <span className="ds-seg">
          {assetData && assetData.monthlyCost30d !== null
            ? `月均 ${fm.money(assetData.monthlyCost30d, assetData.currency, assetDigits).text}`
            : "月均 —"}
        </span>
        {assetData && assetData.coverage !== "complete" && (
          <span className="ds-seg text-amber-600 dark:text-amber-400">
            <Sep />
            {fm.state("assetCoverage", assetData.coverage).text}
          </span>
        )}
      </div>
    </div>
  ) : null;

  const speedCell = showNodes ? (
    <div key="speed" className="ds-obs-cell ds-obs-cell-speed" data-no="A-3">
      <div className="ds-obs-k flex items-center gap-2">
        <span>实时吞吐</span>
        {isLive && (
          <span aria-hidden="true" className="relative inline-flex h-1.5 w-1.5">
            <span className="ds-live-breathe absolute inset-0 rounded-full bg-emerald-500" />
            <span className="relative h-1.5 w-1.5 rounded-full bg-emerald-500" />
          </span>
        )}
      </div>
      <div className="mt-1.5">
        <ObservatorySpeed speed={ov.speed} />
      </div>
    </div>
  ) : null;

  const expiryCell = showNodes ? (
    <div key="expiry" ref={expiryBoxRef} className="ds-obs-cell ds-obs-cell-expiry relative z-40" data-no="A-4">
      <button
        type="button"
        aria-expanded={expiryOpen}
        onClick={() => hasExpiryAlert && setExpiryOpen((v) => !v)}
        className={`group block w-full text-left ${hasExpiryAlert ? "cursor-pointer" : "cursor-default"}`}
      >
        <span className="ds-obs-k flex items-center gap-1">
          <span>到期提醒</span>
          {hasExpiryAlert && (
            <svg
              viewBox="0 0 12 12"
              width="11"
              height="11"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={`opacity-65 transition-transform group-hover:opacity-100 ${expiryOpen ? "rotate-180" : ""}`}
            >
              <path d="M3 4.5 6 7.5 9 4.5" />
            </svg>
          )}
        </span>
        <span className="ds-obs-v block">
          {expiredCount > 0 ? (
            <span className="text-rose-600 dark:text-rose-400">
              {expiredCount}
              <small style={{ color: "inherit", opacity: 0.78 }}>台已过期</small>
            </span>
          ) : within30dCount > 0 ? (
            <>
              {within30dCount}
              <small>台 30 天内到期</small>
            </>
          ) : (
            <span className="opacity-55">暂无临期</span>
          )}
        </span>
      </button>
      {(expiredCount > 0 && within30dCount > 0) || (within7dCount > 0 && within30dCount > within7dCount) ? (
        <div className="ds-obs-s">
          {expiredCount > 0 && within30dCount > 0 && (
            <span className="ds-seg">另有 {within30dCount} 台 30 天内到期</span>
          )}
          {expiredCount === 0 && within7dCount > 0 && within30dCount > within7dCount && (
            <span className="ds-seg">其中 {within7dCount} 台在 7 天内</span>
          )}
        </div>
      ) : null}
      {upcoming.length > 0 ? (
        <ul className="mt-2 space-y-1.5">
          {upcoming.slice(0, 2).map((item) => (
            <li key={item.sid}>
              <a
                href={ds.router.href("node", { sid: item.sid })}
                className="flex items-baseline gap-2 text-[12.5px] tabular-nums text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                <span className="ds-node-name min-w-0 sm:truncate" title={item.name}>{item.name}</span>
                <span
                  aria-hidden="true"
                  className="ds-obs-dots min-w-3 flex-1 -translate-y-0.5"
                />
                <span
                  className={`shrink-0 font-medium ${item.daysLeft <= 7 ? "text-amber-600 dark:text-amber-400" : ""}`}
                >
                  {item.daysLeft === 0 ? "今日到期" : `${item.daysLeft} 天`}
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <div className="ds-obs-s">
          <span>{expiredCount > 0 ? "点击上方筛选已过期节点" : "未来 30 天无到期节点"}</span>
        </div>
      )}

      {expiryOpen && hasExpiryAlert && (
        <div className="ds-popover absolute right-0 top-full z-50 mt-2 w-[min(18rem,calc(100vw-2rem))] rounded-xl border p-3 text-left shadow-2xl shadow-black/15 dark:shadow-black/60">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-800 dark:text-zinc-200">
            <span>近期到期节点</span>
            {within30dCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setExpiryOpen(false);
                  ds.homeQuery.set({ expiry: within7dCount > 0 ? "within7d" : "within30d" });
                  onApplySort("expiry", "asc");
                }}
                className="text-[12.5px] text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-100 cursor-pointer"
              >
                筛选{within7dCount > 0 ? " 7 天内" : " 30 天内"} →
              </button>
            )}
          </div>
          <div className="mt-2 space-y-1 text-xs">
            {upcoming.slice(0, 6).map((item) => (
              <a
                key={item.sid}
                href={ds.router.href("node", { sid: item.sid })}
                onClick={() => setExpiryOpen(false)}
                className="flex items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <span className="truncate text-zinc-700 dark:text-zinc-300">{item.name}</span>
                <span className="shrink-0 text-[12.5px] font-medium tabular-nums text-amber-600 dark:text-amber-400">
                  {item.daysLeft === 0 ? "今日到期" : `${item.daysLeft} 天`}
                </span>
              </a>
            ))}
            {expiredCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setExpiryOpen(false);
                  ds.homeQuery.set({ expiry: "expired" });
                  onApplySort("expiry", "asc");
                }}
                className="mt-1 w-full rounded-md bg-rose-500/10 px-2 py-1 text-left text-[12.5px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-500/15 cursor-pointer"
              >
                另有 {expiredCount} 台已过期，点击查看
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  ) : null;

  const bandCells = [trafficCell, assetCell, speedCell, expiryCell].filter(Boolean);

  return (
    <section aria-label="集群实时概况" className="ds-hero-canvas ds-obs relative z-10 overflow-x-clip pb-5">
      <div className={`ds-obs-main relative z-10 ${showMapStage ? "" : "ds-obs-main-nomap"}`}>
        <div className="ds-obs-left min-w-0">
          <div className="ds-obs-eyebrow">
            <span>00 · Observatory</span>
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${ov.offline > 0 ? "bg-rose-500" : "bg-emerald-500"}`}
            />
            <span style={{ letterSpacing: "0.04em" }}>
              {!showNodes ? "全球节点分布" : ov.offline > 0 ? `${ov.offline} 台离线` : "全网正常"}
            </span>
            <span className="ds-obs-rule" />
            <span className="ds-obs-eyebrow-brand opacity-70">Datum</span>
          </div>

          {showNodes && (
            <>
              <button
                type="button"
                aria-pressed={query.status === "online"}
                onClick={() =>
                  ds.homeQuery.set({ status: query.status === "online" ? "all" : "online" })
                }
                title="点击切换仅看在线节点"
                className="ds-obs-bigrow cursor-pointer text-left"
              >
                <span className={`ds-obs-big ${ov.online >= 100 ? "ds-obs-big-dense" : ""}`}>
                  {ov.online}
                </span>
                <span className="ds-obs-big-total">/ {ov.total}</span>
                <span className="ds-obs-k ds-obs-big-label">
                  Nodes
                  <br />
                  Online
                </span>
              </button>
              <p className="ds-obs-status">
                {ov.total === 0 ? (
                  <span>暂无节点</span>
                ) : ov.offline > 0 ? (
                  <>
                    <button
                      type="button"
                      aria-pressed={query.status === "offline"}
                      onClick={() =>
                        ds.homeQuery.set({
                          status: query.status === "offline" ? "all" : "offline"
                        })
                      }
                      className={`-mx-1 rounded px-1 font-bold text-rose-600 dark:text-rose-400 cursor-pointer ${
                        query.status === "offline" ? "bg-rose-500/15" : "hover:bg-rose-500/10"
                      }`}
                    >
                      {ov.offline} 台离线
                    </button>
                    <span><Sep />{onlinePct}% 在线率</span>
                  </>
                ) : (
                  <span>
                    <strong className="font-bold" style={{ color: "var(--obs-ink)" }}>
                      全部在线
                    </strong>
                    <Sep />
                    {onlinePct}% 在线率
                  </span>
                )}
                {ov.regions.length > 0 && <span><Sep />{ov.regions.length} 个地区互联</span>}
                {query.status === "online" && <span><Sep />仅看在线</span>}
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => ds.homeQuery.reset()}
                    className="ml-3 whitespace-nowrap underline-offset-4 hover:underline cursor-pointer"
                    style={{ color: "var(--obs-gold)" }}
                  >
                    清除筛选
                  </button>
                )}
              </p>
            </>
          )}

          {regionsVisible && (
            <div className="ds-obs-regions relative z-20">
              <span className="ds-obs-k shrink-0">Regions</span>
              <RegionFilterStrip
                regions={ov.regions}
                selectedRegions={selectedRegions}
                hoveredRegion={hoveredRegion}
                onHoverRegion={onHoverRegion}
                onToggleRegion={onToggleRegion}
              />
            </div>
          )}
        </div>

        {showMapStage && (
          <div className={`ds-obs-globe relative z-5 min-w-0 ${mapView === "2d" ? "ds-obs-globe-2d" : ""}`}>
            {mapView === "3d" && (
              <div className="ds-obs-orbits" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </div>
            )}
            <WorldMapPanel
              viewMode={mapView}
              onViewModeChange={setMapView}
              regions={ov.regions}
              selectedRegions={selectedRegions}
              hoveredRegion={hoveredRegion}
              onHoverRegion={onHoverRegion}
              onToggleRegion={onToggleRegion}
              showRegionPills={false}
              suppressIdleLabels={false}
            />
          </div>
        )}
      </div>

      {bandCells.length > 0 && <div className="ds-obs-band relative z-10">{bandCells}</div>}
    </section>
  );
}
