import { useState } from "react";
import type { NetworkBucket } from "../dstatus-theme";
import { getSdk, tightLossText } from "../sdk";

/**
 * 官方同源双向网络趋势柱图：
 * - 基线以上：延迟高度（健康态用克制翡翠绿体现线路健康度，告警/严重/无响应分别呈琥珀/玫红，无数据为淡灰）
 * - 统一量程：柱高比例 = sqrt(延迟ms / 600)，封顶 1，最小可见高度 0.14；
 *   所有目标、综合模式与详情共用同一量程，柱高可横向比较
 *   （50ms≈29%、200ms≈58%、290ms≈70%、600ms 满格）
 * - 基线以下：丢包占比 = 丢包% / 10，封顶 1，最小可见高度 0.30
 *   （3%≈30%、5%≈50%、10% 满格，琥珀/红提示）
 * - 固定高度读数行：idle 与 hover 严格同高，零布局跳动
 */
export function IspTrendBars({
  buckets,
  height = 28,
  showTooltip = true,
  hint = ""
}: {
  buckets: NetworkBucket[];
  height?: number;
  showTooltip?: boolean;
  hint?: string;
}) {
  const fm = getSdk().format;
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (!buckets || !buckets.length) return null;

  const halfUp = Math.round(height * 0.64);
  const halfDown = height - halfUp - 1;
  const safeHoverIdx = hoverIdx !== null && hoverIdx < buckets.length ? hoverIdx : null;
  const hovered = safeHoverIdx !== null ? buckets[safeHoverIdx] : null;
  const multiDay =
    buckets.length >= 2 &&
    buckets[buckets.length - 1].endAt - buckets[0].startAt > 36 * 3600;
  const timeStyle = multiDay ? "datetime" : "time";

  const latBarColor = (b: NetworkBucket) => {
    if (b.state === "unresponsive") return "bg-rose-500/85";
    if (b.severity === "critical") return "bg-rose-500";
    if (b.severity === "warn") return "bg-amber-500";
    if (b.state === "no-data" || b.latencyMs === null) return "bg-zinc-200/70 dark:bg-zinc-800/60";
    return "bg-emerald-500/75 dark:bg-emerald-500/70";
  };

  return (
    <div className="relative w-full" onMouseLeave={() => setHoverIdx(null)}>
      <div
        className={`flex w-full items-stretch ${height <= 18 ? "gap-[1px]" : "gap-[2px]"}`}
        style={{ height }}
        aria-label="网络趋势"
      >
        {buckets.map((b, idx) => {
          const upRatio =
            b.state === "measured" && b.latencyMs !== null
              ? Math.max(0.14, Math.min(1, Math.sqrt(b.latencyMs / 600)))
              : b.state === "no-data"
                ? 0.08
                : 0;
          const downRatio =
            b.state === "unresponsive"
              ? 1
              : typeof b.lossPct === "number" && b.lossPct > 0
                ? Math.max(0.3, Math.min(1, b.lossPct / 10))
                : 0;
          const isHover = safeHoverIdx === idx;
          return (
            <div
              key={b.startAt || idx}
              onMouseEnter={() => showTooltip && setHoverIdx(idx)}
              className={`flex flex-1 flex-col justify-end rounded-[1px] transition-opacity ${
                safeHoverIdx !== null && !isHover ? "opacity-50" : "opacity-100"
              }`}
              title={`${fm.dateTime(b.startAt, timeStyle).text} · 延迟 ${fm.latency(b.latencyMs).text} · 丢包 ${tightLossText(fm.loss(b.lossPct).text)}`}
            >
              <div className="flex items-end" style={{ height: halfUp }}>
                <div
                  className={`w-full rounded-t-[1.5px] ${latBarColor(b)}`}
                  style={{ height: `${Math.round(upRatio * 100)}%` }}
                />
              </div>
              <div className="h-[1px] w-full bg-zinc-200/80 dark:bg-zinc-800" />
              <div className="flex items-start" style={{ height: halfDown }}>
                {downRatio > 0 && (
                  <div
                    className={`w-full rounded-b-[1.5px] ${
                      b.state === "unresponsive" || (b.lossPct ?? 0) >= 5
                        ? "bg-rose-500"
                        : "bg-amber-500"
                    }`}
                    style={{ height: `${Math.round(downRatio * 100)}%` }}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {showTooltip && (
        <div className="pointer-events-none mt-1 flex h-4 items-center justify-between gap-2 overflow-hidden whitespace-nowrap text-[11.5px] leading-4">
          {hovered ? (
            <>
              <span className="truncate font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                {fm.dateTime(hovered.startAt, timeStyle).text}
              </span>
              <span
                className={`shrink-0 font-mono tabular-nums ${
                  hovered.state === "unresponsive"
                    ? "text-rose-600 dark:text-rose-400 font-medium"
                    : hovered.state === "no-data"
                      ? "text-zinc-400 dark:text-zinc-500"
                      : "text-zinc-600 dark:text-zinc-300"
                }`}
              >
                {hovered.state === "unresponsive"
                  ? "无响应"
                  : hovered.state === "no-data"
                    ? "无数据"
                    : `${fm.latency(hovered.latencyMs).text} · 丢包 ${tightLossText(fm.loss(hovered.lossPct).text)}`}
              </span>
            </>
          ) : hint ? (
            <span className="truncate text-zinc-400 dark:text-zinc-500">{hint}</span>
          ) : (
            <span className="invisible" aria-hidden="true">
              -
            </span>
          )}
        </div>
      )}
    </div>
  );
}
