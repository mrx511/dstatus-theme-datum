import { useMemo, useState } from "react";
import type { NetworkView, NodeView } from "../dstatus-theme";
import { getSdk, NumCell, RegionIcon } from "../sdk";

/**
 * 图纸视图：拓扑总图 / 分区图 / 设备表 / 修订记录 / 标题栏图签。
 * 数据全部来自 DStatus Theme SDK；视觉与 Datum 的 Komari 版保持同一套图纸语言。
 */

interface Zone {
  key: string;
  label: string;
  code: string | null;
  flagUrl: string | null;
  nodes: NodeView[];
  warn: number;
  offline: number;
}

function zoneOf(node: NodeView): { key: string; label: string } {
  const ds = getSdk();
  const label = ds.format.region(node.region, "short").text || node.region.name || "未知地区";
  return { key: node.region.code || label, label };
}

function stateOf(node: NodeView): "ok" | "warn" | "offline" {
  if (!node.online || node.health.level === "offline") return "offline";
  if (node.health.level === "warn" || node.health.level === "critical") return "warn";
  return "ok";
}

function pctClass(v: number | null, warnAt = 70, alertAt = 85): string {
  if (v === null) return "";
  if (v >= alertAt) return "dw-num-alert";
  if (v >= warnAt) return "dw-num-warn";
  return "";
}

export function DrawingView({
  nodes,
  netMap,
  siteName
}: {
  nodes: NodeView[];
  netMap: Record<string, NetworkView>;
  siteName: string;
}) {
  const ds = getSdk();
  const fm = ds.format;
  const [openZones, setOpenZones] = useState<Record<string, boolean>>({});
  const [highlight, setHighlight] = useState<string | null>(null);

  const zones = useMemo<Zone[]>(() => {
    const map = new Map<string, Zone>();
    for (const node of nodes) {
      const { key, label } = zoneOf(node);
      let zone = map.get(key);
      if (!zone) {
        zone = {
          key,
          label,
          code: node.region.code,
          flagUrl: node.region.flagUrl,
          nodes: [],
          warn: 0,
          offline: 0
        };
        map.set(key, zone);
      }
      zone.nodes.push(node);
      const st = stateOf(node);
      if (st === "warn") zone.warn += 1;
      if (st === "offline") zone.offline += 1;
    }
    return [...map.values()].sort((a, b) => b.nodes.length - a.nodes.length);
  }, [nodes]);

  const totalWarn = zones.reduce((n, z) => n + z.warn, 0);
  const totalOffline = zones.reduce((n, z) => n + z.offline, 0);
  const totalOk = nodes.length - totalWarn - totalOffline;
  const today = new Date();
  const dateText = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
    today.getDate()
  ).padStart(2, "0")}`;

  const isZoneOpen = (zone: Zone, idx: number) =>
    openZones[zone.key] ?? (zone.warn + zone.offline > 0 || idx === 0);

  const jumpToRow = (sid: string) => {
    setHighlight(sid);
    document
      .getElementById(`dw-row-${sid}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => setHighlight((cur) => (cur === sid ? null : cur)), 1900);
  };

  const jumpToZone = (zone: Zone) => {
    setOpenZones((cur) => ({ ...cur, [zone.key]: true }));
    document
      .getElementById(`dw-zone-${zone.key}`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const revisions = useMemo(() => {
    const rows: Array<{ rev: string; text: string }> = [];
    let code = 66; // B 起
    for (const node of nodes) {
      const st = stateOf(node);
      if (st === "ok") continue;
      rows.push({
        rev: String.fromCharCode(code++),
        text:
          st === "offline"
            ? `${node.name} 信号中断 · 盖作废章`
            : `${node.name} 负载偏高 · 增补修订云线`
      });
      if (rows.length >= 8) break;
    }
    rows.push({ rev: "A", text: `首次发行 · ${nodes.length} 台 · ${zones.length} 分区` });
    return rows;
  }, [nodes, zones.length]);

  return (
    <div className="dw-root dw-enter" role="region" aria-label="基础设施图纸">
      <span className="dw-frame-mark" style={{ top: -16, left: "25%" }}>B</span>
      <span className="dw-frame-mark" style={{ top: -16, left: "50%" }}>C</span>
      <span className="dw-frame-mark" style={{ top: -16, left: "75%" }}>D</span>
      <span className="dw-frame-mark" style={{ bottom: -16, left: "25%" }}>B</span>
      <span className="dw-frame-mark" style={{ bottom: -16, left: "50%" }}>C</span>
      <span className="dw-frame-mark" style={{ bottom: -16, left: "75%" }}>D</span>
      <span className="dw-frame-mark" style={{ left: -16, top: "25%" }}>2</span>
      <span className="dw-frame-mark" style={{ left: -16, top: "50%" }}>3</span>
      <span className="dw-frame-mark" style={{ left: -16, top: "75%" }}>4</span>
      <span className="dw-frame-mark" style={{ right: -16, top: "25%" }}>2</span>
      <span className="dw-frame-mark" style={{ right: -16, top: "50%" }}>3</span>
      <span className="dw-frame-mark" style={{ right: -16, top: "75%" }}>4</span>

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="m-0 text-[28px] font-semibold leading-tight">
            基础设施图纸
          </h1>
          <p className="m-0 mt-1 text-[12.5px] font-medium tracking-[0.04em] opacity-70">
            {siteName.toUpperCase()} INFRASTRUCTURE · 服务器监控总图
          </p>
        </div>
        <div className="text-left sm:text-right text-[12.5px] leading-relaxed opacity-80">
          <div>
            图号 <strong>DT-26-001</strong> · 版本 <strong>C</strong> · 日期 <strong>{dateText}</strong>
          </div>
          <div>
            比例 <strong>1:1</strong> · 单位 <strong>% / ms</strong>
          </div>
        </div>
      </header>

      {/* DWG-01 拓扑总图 */}
      <div className="dw-sect">
        <span className="dw-no dw-display">DWG-01</span>
        <h2 className="dw-display">拓扑总图 Topology</h2>
        <span className="dw-rule" />
      </div>
      <div className="dw-bus">
        总线 · {siteName} · {zones.length} 分区 · 正常 {totalOk} · 告警 {totalWarn} · 离线{" "}
        {totalOffline}
      </div>
      <div className="relative ml-1.5 border-l-[1.5px] border-current pl-3 pt-4 sm:ml-8 sm:pl-6">
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          {zones.map((zone, i) => (
            <button
              key={zone.key}
              type="button"
              onClick={() => jumpToZone(zone)}
              className={`dw-topo-box ${zone.warn > 0 ? "has-warn" : ""} ${zone.offline > 0 ? "has-offline" : ""}`}
              title={`展开 ${zone.label} 分区图`}
            >
              <span className="flex items-center gap-2">
                <RegionIcon
                  region={{ flagUrl: zone.flagUrl, code: zone.code, kind: "country" }}
                  size="lg"
                  title={zone.label}
                />
                <span className="text-[15px] font-semibold">{zone.label}</span>
                {zone.code && (
                  <span className="text-[11.5px] tracking-[0.14em] opacity-60">{zone.code}</span>
                )}
              </span>
              <span className="mt-1.5 flex items-center gap-2.5 text-[12.5px]">
                <span>{zone.nodes.length} 台</span>
                {zone.warn > 0 && <span className="dw-num-warn">▲ 告警 {zone.warn}</span>}
                {zone.offline > 0 && <span className="dw-num-alert">✕ 离线 {zone.offline}</span>}
                {zone.warn === 0 && zone.offline === 0 && <span className="opacity-60">全部正常</span>}
              </span>
              <span
                aria-hidden="true"
                className="absolute -bottom-2 -right-2 flex h-[18px] w-[18px] items-center justify-center rounded-full border-[1.2px] border-current text-[11px] font-bold"
                style={{ background: "var(--datum-paper)" }}
              >
                {i + 1}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* 分区图 */}
      {zones.length > 1 &&
        zones.map((zone, zi) => {
          const open = isZoneOpen(zone, zi);
          return (
            <section key={zone.key} id={`dw-zone-${zone.key}`} className="dw-zone">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpenZones((cur) => ({ ...cur, [zone.key]: !open }))}
                className="flex w-full cursor-pointer flex-wrap items-center gap-3 px-3.5 py-2.5 text-left"
              >
                <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full border-[1.5px] border-current text-[12.5px] font-bold">
                  {zi + 1}
                </span>
                <RegionIcon
                  region={{ flagUrl: zone.flagUrl, code: zone.code, kind: "country" }}
                  size="md"
                  title={zone.label}
                />
                <span className="text-[17px] font-semibold">
                  {zone.label}
                </span>
                <span className="text-[12.5px] opacity-70 tabular-nums">
                  {zone.nodes.length} 台 · 正常 {zone.nodes.length - zone.warn - zone.offline} ·
                  告警 {zone.warn} · 离线 {zone.offline} · 图 DWG-01-{String(zi + 1).padStart(2, "0")}
                </span>
                {zone.offline > 0 ? (
                  <span className="dw-stamp">部分离线</span>
                ) : zone.warn > 0 ? (
                  <span className="dw-stamp warn">有告警</span>
                ) : (
                  <span className="dw-stamp ok">正常</span>
                )}
                <span
                  aria-hidden="true"
                  className="ml-auto text-base leading-none transition-transform duration-200"
                  style={{ transform: open ? "rotate(45deg)" : undefined }}
                >
                  +
                </span>
              </button>
              {open && (
                <div className="border-t border-dashed px-3.5 py-3" style={{ borderColor: "var(--datum-ghost)" }}>
                  <div className="grid grid-cols-1 gap-2.5 min-[560px]:grid-cols-2 xl:grid-cols-3">
                    {zone.nodes.map((node) => {
                      const st = stateOf(node);
                      return (
                        <button
                          key={node.sid}
                          type="button"
                          onClick={() => jumpToRow(node.sid)}
                          className={`dw-device ${st === "offline" ? "offline" : st === "warn" ? "warn" : ""}`}
                          title="定位到设备表"
                        >
                          <span aria-hidden="true" className="shrink-0 text-[12.5px]">
                            {st === "offline" ? (
                              <span className="dw-num-alert">✕</span>
                            ) : st === "warn" ? (
                              <span className="dw-num-warn">▲</span>
                            ) : (
                              <span className="inline-block h-[7px] w-[7px] rounded-full border-[1.4px] border-current align-middle" />
                            )}
                          </span>
                          <span className="ds-node-name min-w-0 flex-1 sm:truncate" title={node.name}>{node.name}</span>
                          <span className="shrink-0 text-[11.5px] font-normal opacity-65">
                            CPU {fm.percent(node.cpu.usage).text}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          );
        })}

      {/* DWG-02 设备表 */}
      <div className="dw-sect">
        <span className="dw-no dw-display">DWG-02</span>
        <h2 className="dw-display">设备表 Schedule</h2>
        <span className="dw-rule" />
      </div>
      <div className="overflow-x-auto">
        <table className="dw-table ds-mtable">
          <thead>
            <tr>
              <th>位号 / 节点</th>
              <th>区域</th>
              <th>系统</th>
              <th>CPU%</th>
              <th>内存%</th>
              <th>硬盘%</th>
              <th>网络 ↓/↑</th>
              <th>延迟</th>
              <th>到期</th>
              <th>状态</th>
            </tr>
          </thead>
          {zones.map((zone) => (
            <tbody key={zone.key}>
              {zones.length > 1 && (
                <tr>
                  <td colSpan={10} className="ds-mt-group !py-1.5 text-[12.5px] font-semibold opacity-75">
                    ▉ {zone.label} · {zone.nodes.length} 台 · 正常{" "}
                    {zone.nodes.length - zone.warn - zone.offline} / 告警 {zone.warn} / 离线{" "}
                    {zone.offline}
                  </td>
                </tr>
              )}
              {zone.nodes.map((node) => {
                const st = stateOf(node);
                const net = netMap[node.sid];
                const diskPct = node.fullestDisk?.percent ?? node.disk?.usage ?? null;
                const canDetail = node.detailAvailability === "ok";
                return (
                  <tr
                    key={node.sid}
                    id={`dw-row-${node.sid}`}
                    className={`${st === "offline" ? "dw-offline" : ""} ${highlight === node.sid ? "dw-highlight" : ""}`}
                  >
                    <td className="font-semibold">
                      {canDetail ? (
                        <a href={ds.router.href("node", { sid: node.sid })} className="hover:underline">
                          {node.name}
                        </a>
                      ) : (
                        node.name
                      )}
                    </td>
                    <td data-l="区域">
                      <span className="inline-flex items-center gap-1.5">
                        <RegionIcon region={node.region} size="sm" title={zone.label} />
                        {zone.label}
                      </span>
                    </td>
                    <td data-l="系统" className="ds-mt-wide sm:max-w-[10rem] sm:truncate">{fm.os(node.os).text || "—"}</td>
                    <td data-l="CPU" className={`font-mono ${pctClass(node.cpu.usage)}`}>
                      {st === "offline" ? "—" : <NumCell value={fm.percent(node.cpu.usage)} align="left" />}
                    </td>
                    <td data-l="内存" className={`font-mono ${pctClass(node.memory?.usage ?? null)}`}>
                      {st === "offline" ? "—" : <NumCell value={fm.percent(node.memory?.usage)} align="left" />}
                    </td>
                    <td data-l="硬盘" className={`font-mono ${pctClass(diskPct)}`}>
                      {st === "offline" ? (
                        "—"
                      ) : (
                        <>
                          <NumCell value={fm.percent(diskPct)} align="left" />
                          {node.disk && (
                            <span className="ml-1.5 text-[11px] opacity-60">
                              {fm.bytes(node.disk.used).text}/{fm.bytes(node.disk.total).text}
                            </span>
                          )}
                        </>
                      )}
                    </td>
                    <td data-l="网络" className="ds-mt-wide font-mono">
                      {st === "offline" ? (
                        "—"
                      ) : (
                        <>
                          ↓<NumCell value={fm.speed(node.net.inSpeed)} align="left" /> ↑{" "}
                          <NumCell value={fm.speed(node.net.outSpeed)} align="left" />
                        </>
                      )}
                    </td>
                    <td data-l="延迟" className={`font-mono font-semibold ${net && (net.latencyMs ?? 0) >= 150 ? "dw-num-warn" : ""}`}>
                      {net?.unresponsive ? (
                        <span className="dw-num-alert">无响应</span>
                      ) : net ? (
                        fm.latency(net.latencyMs).text
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-l="到期">{node.expiry.state === "unset" ? "长期" : fm.expiry(node.expiry, "remaining").text}</td>
                    <td data-l="状态">
                      {st === "offline" ? (
                        <span className="dw-stamp">已离线</span>
                      ) : st === "warn" ? (
                        <span className="dw-stamp">负载偏高</span>
                      ) : (
                        <span className="dw-stamp ok">正常</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>

      {/* 页脚：修订记录 + 标题栏 */}
      <footer className="mt-8 grid grid-cols-1 gap-5 lg:grid-cols-2">
        <table className="dw-rev">
          <caption className="dw-display">修订记录 Revision</caption>
          <thead>
            <tr>
              <th>版次</th>
              <th>修订内容</th>
              <th>日期</th>
            </tr>
          </thead>
          <tbody>
            {revisions.map((r) => (
              <tr key={r.rev}>
                <td className="font-bold">{r.rev}</td>
                <td>{r.text}</td>
                <td>{dateText}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="dw-tblock">
          <tbody>
            <tr>
              <td className="k dw-display">图名 Title</td>
              <td className="v" colSpan={3}>
                {siteName} 基础设施监控
              </td>
            </tr>
            <tr>
              <td className="k dw-display">图号 Dwg No.</td>
              <td className="v">DT-26-001</td>
              <td className="k dw-display">版本 Rev.</td>
              <td className="v">C</td>
            </tr>
            <tr>
              <td className="k dw-display">日期 Date</td>
              <td className="v">{dateText}</td>
              <td className="k dw-display">比例 Scale</td>
              <td className="v">1:1</td>
            </tr>
            <tr>
              <td className="k dw-display">绘制 Drawn</td>
              <td className="v">DSTATUS 自动绘制</td>
              <td className="k dw-display">张次 Sheet</td>
              <td className="v">第 1 张 / 共 {2 + zones.length} 张</td>
            </tr>
            <tr>
              <td className="k dw-display">审核 Checked</td>
              <td className="v" colSpan={3}>
                {totalWarn + totalOffline > 0 ? (
                  <span className="dw-stamp">有告警 · 待复测</span>
                ) : (
                  <span className="dw-stamp ok">审核通过</span>
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </footer>
      <div className="mt-4 flex flex-wrap justify-between gap-2 text-[11.5px] opacity-60">
        <span>—— 本图纸由 DStatus 自动绘制</span>
        <span>线断，即机失联</span>
      </div>
    </div>
  );
}
