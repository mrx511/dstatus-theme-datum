import { useEffect, useMemo, useState } from "react";
import type { NetworkView, NodeView } from "../dstatus-theme";
import { getSdk, MetricBar, NumCell, RegionIcon, tightLossText } from "../sdk";

/** 节点对比工具：最多 4 台横向对比（首页工具「对比」）。 */
export function CompareView({
  nodes,
  netMap
}: {
  nodes: NodeView[];
  netMap: Record<string, NetworkView>;
}) {
  const ds = getSdk();
  const fm = ds.format;
  const [picked, setPicked] = useState<string[]>(() => {
    const clean = (v: unknown) =>
      Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(0, 4) : [];
    const saved = ds.storage.get<string[] | null>("compare", null);
    if (saved !== null) return clean(saved);
    // 旧存储键迁移：读到旧键的值就写进新键并清空旧键，之后只认新键
    // （新键用 null 区分「没存过」和「访客主动清空」，清空后不会把旧选择复活）
    const migrated = clean(ds.storage.get<string[]>("bp-compare", []));
    if (migrated.length > 0) {
      ds.storage.set("compare", migrated);
      ds.storage.set("bp-compare", []);
    }
    return migrated;
  });

  useEffect(() => {
    ds.storage.set("compare", picked);
  }, [ds, picked]);

  const selected = useMemo(
    () =>
      picked
        .map((sid) => nodes.find((n) => n.sid === sid))
        .filter((n): n is NodeView => Boolean(n)),
    [picked, nodes]
  );

  const toggle = (sid: string) =>
    setPicked((cur) =>
      cur.includes(sid) ? cur.filter((s) => s !== sid) : cur.length >= 4 ? cur : [...cur, sid]
    );

  const rows: Array<{
    label: string;
    render: (n: NodeView) => React.ReactNode;
  }> = [
    {
      label: "状态",
      render: (n) =>
        n.online ? (
          <span className="dw-stamp ok">在线</span>
        ) : (
          <span className="dw-stamp">离线</span>
        )
    },
    {
      label: "CPU",
      render: (n) => (
        <span className="block">
          <NumCell value={fm.percent(n.cpu.usage)} align="left" />
          <span className="mt-1 block">
            <MetricBar percent={n.cpu.usage} severity={n.cpu.severity} heightClass="h-1" tone="monochrome" />
          </span>
          <span className="text-[11.5px] opacity-60">{n.cpu.cores ? `${n.cpu.cores} 核` : ""}</span>
        </span>
      )
    },
    {
      label: "内存",
      render: (n) => (
        <span className="block">
          <NumCell value={fm.percent(n.memory?.usage)} align="left" />
          <span className="mt-1 block">
            <MetricBar percent={n.memory?.usage ?? null} severity={n.memory?.severity ?? "unknown"} heightClass="h-1" tone="monochrome" />
          </span>
          <span className="text-[11.5px] opacity-60">
            {n.memory ? `${fm.bytes(n.memory.used).text}/${fm.bytes(n.memory.total).text}` : ""}
          </span>
        </span>
      )
    },
    {
      label: "硬盘",
      render: (n) => {
        const pct = n.fullestDisk?.percent ?? n.disk?.usage ?? null;
        return (
          <span className="block">
            <NumCell value={fm.percent(pct)} align="left" />
            <span className="mt-1 block">
              <MetricBar percent={pct} severity={pct !== null && pct >= 90 ? "critical" : pct !== null && pct >= 80 ? "warn" : "ok"} heightClass="h-1" tone="monochrome" />
            </span>
            <span className="text-[11.5px] opacity-60">
              {n.disk ? `${fm.bytes(n.disk.used).text}/${fm.bytes(n.disk.total).text}` : ""}
            </span>
          </span>
        );
      }
    },
    {
      label: "实时速率",
      render: (n) => (
        <span>
          ↓ <NumCell value={fm.speed(n.net.inSpeed)} align="left" />
          <br />↑ <NumCell value={fm.speed(n.net.outSpeed)} align="left" />
        </span>
      )
    },
    {
      label: "周期流量",
      render: (n) =>
        n.traffic.readState === "ok" ? (
          <span>
            {fm.bytes(n.traffic.used, n.traffic.unitBase).text}
            {n.traffic.unlimited || n.traffic.limit === null
              ? " · 不限"
              : ` / ${fm.bytes(n.traffic.limit, n.traffic.unitBase).text}`}
          </span>
        ) : (
          "—"
        )
    },
    {
      label: "延迟 / 丢包",
      render: (n) => {
        const net = netMap[n.sid];
        if (!net) return "—";
        if (net.unresponsive) return <span className="dw-num-alert">无响应</span>;
        return (
          <span className="font-semibold">
            {fm.latency(net.latencyMs).text} · {tightLossText(fm.loss(net.lossPct).text)}
          </span>
        );
      }
    },
    {
      label: "在线时长",
      render: (n) => (n.uptime !== null ? fm.uptime(n.uptime, { style: "detail" }).text : "—")
    },
    {
      label: "到期",
      render: (n) =>
        n.expiry.state === "unset"
          ? "长期"
          : `${fm.expiry(n.expiry, "date").text}（${fm.expiry(n.expiry, "remaining").text}）`
    },
    { label: "系统", render: (n) => fm.os(n.os).text || "—" }
  ];

  return (
    <section aria-label="节点对比" className="dw-enter space-y-3">
      <div className="ds-surface rounded-xl border p-3.5">
        <div className="mb-2 flex flex-wrap items-baseline gap-2">
          <h3 className="m-0 text-[15px] font-semibold">
            对比 Compare
          </h3>
          <span className="text-[12.5px] text-zinc-500 dark:text-zinc-400">
            选择最多 4 台节点横向对比（已选 {selected.length}/4）
          </span>
          {picked.length > 0 && (
            <button
              type="button"
              onClick={() => setPicked([])}
              className="ml-auto cursor-pointer text-[12.5px] text-zinc-500 hover:text-zinc-950 dark:hover:text-zinc-100"
            >
              清空
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {nodes.map((node) => {
            const active = picked.includes(node.sid);
            return (
              <button
                key={node.sid}
                type="button"
                aria-pressed={active}
                onClick={() => toggle(node.sid)}
                className="dw-tab inline-flex items-center gap-1.5 !py-1"
              >
                <RegionIcon region={node.region} size="sm" />
                {node.name}
              </button>
            );
          })}
        </div>
      </div>

      {selected.length === 0 ? (
        <div className="ds-surface rounded-xl border p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
          点选上方节点开始对比，图纸参数表将按列排布。
        </div>
      ) : (
        <div className="ds-surface overflow-x-auto rounded-xl border">
          <table className="ds-compare-table w-full min-w-[560px] text-left text-xs tabular-nums">
            <thead>
              <tr className="border-b border-zinc-200 dark:border-zinc-800">
                <th className="px-3.5 py-2.5 text-[12.5px] font-semibold text-zinc-500 dark:text-zinc-400">
                  参数 Item
                </th>
                {selected.map((n) => (
                  <th key={n.sid} className="px-3.5 py-2.5">
                    <span className="inline-flex items-center gap-1.5 text-sm font-bold text-zinc-950 dark:text-zinc-50">
                      <RegionIcon region={n.region} size="md" />
                      {n.detailAvailability === "ok" ? (
                        <a href={ds.router.href("node", { sid: n.sid })} className="hover:underline">
                          {n.name}
                        </a>
                      ) : (
                        n.name
                      )}
                    </span>
                    <span className="block text-[11.5px] font-normal text-zinc-500 dark:text-zinc-400">
                      {fm.region(n.region, "short").text}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
              {rows.map((row) => (
                <tr key={row.label}>
                  <th className="whitespace-nowrap px-3.5 py-2.5 text-left font-medium text-zinc-500 dark:text-zinc-400">
                    {row.label}
                  </th>
                  {selected.map((n) => (
                    <td key={n.sid} className="px-3.5 py-2.5 text-zinc-900 dark:text-zinc-100">
                      {row.render(n)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
