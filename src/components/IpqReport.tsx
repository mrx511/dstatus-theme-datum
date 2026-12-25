import { useEffect, useMemo, useState, type ReactNode } from "react";

/**
 * 完整 IP 质量报告（同源 /ipq/nodes.json，数据侧并行产出）。
 *
 * 契约：{ generatedAt, nodes: { <节点名>: { checkedAt, ipv4: 报告|null, ipv6: 报告|null } } }
 * 报告结构见 IpqReportData。真实 IP 不在数据里，本组件也不展示任何 IP。
 * 门禁关闭（enabled=false）时不发起 fetch、不展示新内容，直接回退既有展示；
 * fetch 失败 / 404 / 结构不符同样静默回退，不报错。
 */

type Scalar = string | number | boolean | null | undefined;

interface IpqUnlockItem {
  status?: Scalar;
  region?: Scalar;
  method?: Scalar;
  detail?: Scalar;
}

interface IpqReportData {
  head?: { version?: Scalar; time?: Scalar; stack?: Scalar };
  basic?: {
    asn?: Scalar;
    organization?: Scalar;
    prefixAssignment?: Scalar;
    leasePlatform?: Scalar;
    prefixHistory?: Scalar;
    city?: Scalar;
    countryCode?: Scalar;
    registeredCountryCode?: Scalar;
    timezone?: Scalar;
    googleGeo?: { location?: Scalar; countryCode?: Scalar } | null;
    metaGeo?: { countryCode?: Scalar; country?: Scalar } | null;
    isNative?: Scalar;
    ownership?: Scalar;
  };
  types?: Record<string, { usage?: Scalar; company?: Scalar } | null>;
  scores?: {
    ippureFraudScore?: Scalar;
    scamalyticsScore?: Scalar;
    ipforaiRiskScore?: Scalar;
    ipqueryRiskScore?: Scalar;
  };
  factors?: Record<
    string,
    {
      region?: Scalar;
      proxy?: Scalar;
      tor?: Scalar;
      vpn?: Scalar;
      server?: Scalar;
      abuse?: Scalar;
      bot?: Scalar;
    } | null
  >;
  unlock?: {
    global?: Record<string, IpqUnlockItem | null>;
    ai?: Record<string, IpqUnlockItem | null>;
    regionalSuite?: Scalar;
    regional?: Record<string, IpqUnlockItem | null>;
  };
  mail?: {
    port25Outbound?: Scalar;
    fcrdns?: Scalar;
    dnsbl?: {
      checked?: Scalar;
      clean?: Scalar;
      marked?: Scalar;
      listed?: Scalar | Scalar[];
    } | null;
  };
}

interface IpqNodeEntry {
  checkedAt?: number;
  ipv4?: IpqReportData | null;
  ipv6?: IpqReportData | null;
}

interface IpqFile {
  generatedAt?: number;
  nodes?: Record<string, IpqNodeEntry | null>;
}

const STALE_SECONDS = 48 * 3600;

/* ---------- 数据读取：成功结果进程内缓存；失败 5 分钟内不重复请求 ---------- */

let cache: { at: number; data: IpqFile | null } | null = null;
let inflight: Promise<IpqFile | null> | null = null;

function loadIpq(): Promise<IpqFile | null> {
  const now = Date.now();
  if (cache && (cache.data !== null || now - cache.at < 5 * 60 * 1000)) {
    return Promise.resolve(cache.data);
  }
  if (inflight) return inflight;
  inflight = fetch("/ipq/nodes.json", { headers: { accept: "application/json" } })
    .then(async (res) => {
      if (!res.ok) return null;
      const json: unknown = await res.json().catch(() => null);
      if (!json || typeof json !== "object") return null;
      const file = json as IpqFile;
      if (!file.nodes || typeof file.nodes !== "object") return null;
      return file;
    })
    .catch(() => null)
    .then((data) => {
      cache = { at: Date.now(), data };
      inflight = null;
      return data;
    });
  return inflight;
}

/* ---------- 值格式化（防御式：契约外类型一律降级为「—」） ---------- */

function text(v: Scalar): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v ? "是" : "否";
  const s = String(v).trim();
  return s === "" || s.toLowerCase() === "null" || s.toLowerCase() === "undefined"
    ? null
    : s;
}

function boolish(v: Scalar): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (["true", "yes", "y", "1", "是", "有"].includes(s)) return true;
    if (["false", "no", "n", "0", "否", "无"].includes(s)) return false;
  }
  return null;
}

function scoreNum(v: Scalar): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
}

function fmtTime(epochSec: number | null | undefined): string | null {
  if (!epochSec || !Number.isFinite(epochSec)) return null;
  const d = new Date(epochSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function ageText(epochSec: number | null | undefined): string | null {
  if (!epochSec || !Number.isFinite(epochSec)) return null;
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - epochSec);
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

/** 按偏好顺序排库/平台名（大小写不敏感匹配），契约外条目随后按原序保留 */
function orderedEntries<T>(
  record: Record<string, T> | undefined,
  preferred: string[]
): Array<[string, T]> {
  if (!record) return [];
  const entries = Object.entries(record);
  const rank = (name: string) => {
    const i = preferred.findIndex((p) => p.toLowerCase() === name.toLowerCase());
    return i === -1 ? preferred.length : i;
  };
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => rank(a.e[0]) - rank(b.e[0]) || a.i - b.i)
    .map(({ e }) => e);
}

const TYPE_LIBS = ["IPPure", "IPForAI", "ipregistry", "IP2Proxy", "IPinfo", "ip-api"];
const FACTOR_LIBS = [
  "IPPure",
  "IPForAI",
  "ipregistry",
  "IP2Proxy",
  "IPinfo",
  "ip-api",
  "IPQuery",
  "Scamalytics"
];
const GLOBAL_PLATFORMS = [
  "TikTok",
  "Disney+",
  "Netflix",
  "YouTube",
  "AmazonPV",
  "Amazon Prime Video",
  "Spotify",
  "Reddit"
];
const AI_PLATFORMS = ["ChatGPT", "Claude", "Gemini", "Grok", "MetaAI", "Meta AI"];

/* ---------- 小部件 ---------- */

function Section({
  title,
  aside,
  children
}: {
  title: string;
  aside?: string | null;
  children: ReactNode;
}) {
  return (
    <section className="ds-surface min-w-0 rounded-xl border p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="ds-sect">{title}</h3>
        {aside ? (
          <span className="text-[12.5px] text-zinc-500 dark:text-zinc-400">{aside}</span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0 rounded-lg border border-zinc-200/80 dark:border-zinc-800 px-3 py-2">
      <div className="text-[12.5px] font-medium text-zinc-500 dark:text-zinc-400">{label}</div>
      <div
        className={`mt-0.5 break-words text-[13.5px] leading-snug ${
          value
            ? "font-medium text-zinc-900 dark:text-zinc-100"
            : "text-zinc-400 dark:text-zinc-500"
        }`}
      >
        {value ?? "—"}
      </div>
    </div>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="py-1 text-[13px] text-zinc-500 dark:text-zinc-400">{children}</p>;
}

/* ---------- 各区块 ---------- */

function BasicSection({ report }: { report: IpqReportData }) {
  const b = report.basic ?? {};
  const google = [text(b.googleGeo?.location), text(b.googleGeo?.countryCode)]
    .filter(Boolean)
    .join(" · ");
  const meta = [text(b.metaGeo?.country), text(b.metaGeo?.countryCode)]
    .filter(Boolean)
    .join(" · ");
  const native = boolish(b.isNative);
  const fields: Array<[string, string | null]> = [
    ["ASN", text(b.asn)],
    ["组织", text(b.organization)],
    ["网段归属", text(b.prefixAssignment)],
    ["租赁平台", text(b.leasePlatform)],
    ["网段历史", text(b.prefixHistory)],
    ["注册地", text(b.registeredCountryCode)],
    ["使用地", text(b.countryCode)],
    ["Google 定位", google || null],
    ["Meta 定位", meta || null],
    ["城市", text(b.city)],
    ["时区", text(b.timezone)],
    ["原生 IP", native === null ? text(b.isNative) : native ? "是" : "否"],
    ["所有权", text(b.ownership)]
  ];
  return (
    <Section title="基础信息">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-4">
        {fields.map(([label, value]) => (
          <Field key={label} label={label} value={value} />
        ))}
      </div>
    </Section>
  );
}

function TypesSection({ report }: { report: IpqReportData }) {
  const rows = orderedEntries(report.types, TYPE_LIBS);
  return (
    <Section title="IP 类型（多数据库）" aside="使用类型 / 公司类型">
      {rows.length === 0 ? (
        <EmptyLine>暂无多数据库类型数据。</EmptyLine>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map(([lib, v]) => (
            <div
              key={lib}
              className="min-w-0 rounded-lg border border-zinc-200/80 dark:border-zinc-800 px-3 py-2"
            >
              <div className="text-[12.5px] font-semibold tracking-wide text-zinc-500 dark:text-zinc-400">
                {lib}
              </div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13.5px]">
                <span className="font-medium text-zinc-900 dark:text-zinc-100">
                  {text(v?.usage) ?? "—"}
                </span>
                <span className="text-zinc-400 dark:text-zinc-500">/</span>
                <span className="text-zinc-700 dark:text-zinc-300">
                  {text(v?.company) ?? "—"}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function scoreGrade(score: number): { label: string; bar: string; badge: string } {
  if (score < 25)
    return {
      label: "低风险",
      bar: "bg-emerald-500",
      badge:
        "border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
    };
  if (score < 50)
    return {
      label: "中低风险",
      bar: "bg-lime-500",
      badge: "border-lime-600/30 bg-lime-500/10 text-lime-700 dark:text-lime-300"
    };
  if (score < 75)
    return {
      label: "中高风险",
      bar: "bg-amber-500",
      badge: "border-amber-600/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
    };
  return {
    label: "高风险",
    bar: "bg-rose-500",
    badge: "border-rose-600/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
  };
}

function ScoresSection({ report }: { report: IpqReportData }) {
  const s = report.scores ?? {};
  const rows: Array<[string, Scalar]> = [
    ["IPPure", s.ippureFraudScore],
    ["Scamalytics", s.scamalyticsScore],
    ["IPForAI", s.ipforaiRiskScore],
    ["IPQuery", s.ipqueryRiskScore]
  ];
  return (
    <Section title="风险评分" aside="0 低 · 100 高">
      <div className="space-y-2.5">
        {rows.map(([lib, raw]) => {
          const score = scoreNum(raw);
          const grade = score === null ? null : scoreGrade(score);
          return (
            <div
              key={lib}
              className="grid grid-cols-[92px_minmax(0,1fr)_auto] items-center gap-2.5 sm:grid-cols-[120px_minmax(0,1fr)_auto]"
            >
              <span className="truncate text-[13px] font-medium text-zinc-700 dark:text-zinc-300">
                {lib}
              </span>
              <div
                className="relative h-2.5 overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800"
                role="img"
                aria-label={
                  score === null ? `${lib} 无评分` : `${lib} 风险分 ${Math.round(score)}`
                }
              >
                {score !== null && grade && (
                  <div
                    className={`absolute inset-y-0 left-0 rounded-full ${grade.bar}`}
                    style={{ width: `${Math.max(2, score)}%` }}
                  />
                )}
                {/* 25 / 50 / 75 等级刻度 */}
                {[25, 50, 75].map((tick) => (
                  <span
                    key={tick}
                    className="absolute inset-y-0 w-px bg-white/70 dark:bg-black/50"
                    style={{ left: `${tick}%` }}
                  />
                ))}
              </div>
              <span className="flex items-center gap-1.5">
                <span className="min-w-[2ch] text-right text-[14px] font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                  {score === null ? "—" : Math.round(score)}
                </span>
                {grade ? (
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[12px] font-medium ${grade.badge}`}
                  >
                    {grade.label}
                  </span>
                ) : (
                  <span className="rounded border border-zinc-200 px-1.5 py-0.5 text-[12px] text-zinc-400 dark:border-zinc-700 dark:text-zinc-500">
                    无数据
                  </span>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

const FACTOR_FIELDS: Array<[string, string]> = [
  ["proxy", "代理"],
  ["tor", "Tor"],
  ["vpn", "VPN"],
  ["server", "服务器"],
  ["abuse", "滥用"],
  ["bot", "机器人"]
];

function FactorsSection({ report }: { report: IpqReportData }) {
  const rows = orderedEntries(report.factors, FACTOR_LIBS);
  return (
    <Section title="风险因子" aside="各库判定 · 是 = 检出">
      {rows.length === 0 ? (
        <EmptyLine>暂无风险因子数据。</EmptyLine>
      ) : (
        <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
          {rows.map(([lib, v]) => (
            <div
              key={lib}
              className="min-w-0 rounded-lg border border-zinc-200/80 dark:border-zinc-800 px-3 py-2"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <span className="text-[13px] font-semibold text-zinc-800 dark:text-zinc-200">
                  {lib}
                </span>
                <span className="text-[12.5px] text-zinc-500 dark:text-zinc-400">
                  地区 {text(v?.region) ?? "—"}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {FACTOR_FIELDS.map(([key, label]) => {
                  const val = boolish(
                    v?.[key as keyof NonNullable<typeof v>] as Scalar
                  );
                  return (
                    <span
                      key={key}
                      className={`rounded-md border px-2 py-0.5 text-[12.5px] font-medium ${
                        val === true
                          ? "border-amber-600/35 bg-amber-500/12 text-amber-800 dark:text-amber-300"
                          : val === false
                            ? "border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300"
                            : "border-zinc-200 text-zinc-400 dark:border-zinc-800 dark:text-zinc-500"
                      }`}
                    >
                      {label} {val === null ? "—" : val ? "是" : "否"}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function unlockTone(status: string | null): string {
  if (!status)
    return "border-zinc-200 text-zinc-400 dark:border-zinc-700 dark:text-zinc-500";
  const s = status.toLowerCase();
  if (/original|自制|partial|部分|受限|仅/.test(s))
    return "border-amber-600/35 bg-amber-500/12 text-amber-800 dark:text-amber-300";
  if (/yes|unlock|解锁|可用|成功|ok|available/.test(s))
    return "border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  if (/no|block|封|失败|不可|denied|banned/.test(s))
    return "border-rose-600/30 bg-rose-500/10 text-rose-700 dark:text-rose-300";
  return "border-zinc-300 bg-zinc-50 text-zinc-700 dark:border-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-200";
}

function UnlockGroup({
  title,
  entries
}: {
  title: string;
  entries: Array<[string, IpqUnlockItem | null]>;
}) {
  if (entries.length === 0) return null;
  return (
    <div className="space-y-2">
      <h4 className="text-[13px] font-semibold text-zinc-700 dark:text-zinc-300">{title}</h4>
      <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 xl:grid-cols-3">
        {entries.map(([name, item]) => {
          const status = text(item?.status);
          const sub = [text(item?.region), text(item?.method), text(item?.detail)]
            .filter(Boolean)
            .join(" · ");
          return (
            <div
              key={name}
              className="flex min-w-0 items-start justify-between gap-2 rounded-lg border border-zinc-200/80 dark:border-zinc-800 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-medium text-zinc-900 dark:text-zinc-100">
                  {name}
                </div>
                {sub && (
                  <div className="mt-0.5 break-words text-[12.5px] leading-snug text-zinc-500 dark:text-zinc-400">
                    {sub}
                  </div>
                )}
              </div>
              <span
                className={`shrink-0 rounded-md border px-2 py-0.5 text-[12.5px] font-semibold ${unlockTone(status)}`}
              >
                {status ?? "—"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function UnlockSection({ report }: { report: IpqReportData }) {
  const u = report.unlock ?? {};
  const global = orderedEntries(u.global, GLOBAL_PLATFORMS);
  const ai = orderedEntries(u.ai, AI_PLATFORMS);
  const regional = orderedEntries(u.regional, []);
  const suite = text(u.regionalSuite);
  return (
    <Section title="解锁检测">
      {global.length === 0 && ai.length === 0 && regional.length === 0 ? (
        <EmptyLine>暂无解锁检测数据。</EmptyLine>
      ) : (
        <div className="space-y-4">
          <UnlockGroup title="全球流媒体" entries={global} />
          <UnlockGroup title="AI 服务" entries={ai} />
          {regional.length > 0 && (
            <UnlockGroup
              title={suite ? `地区流媒体（${suite}）` : "地区流媒体"}
              entries={regional}
            />
          )}
        </div>
      )}
    </Section>
  );
}

function MailSection({ report }: { report: IpqReportData }) {
  const m = report.mail ?? {};
  const port = boolish(m.port25Outbound);
  const fcrdns = boolish(m.fcrdns);
  const dnsbl = m.dnsbl ?? null;
  const listedRaw = dnsbl?.listed;
  const listed = Array.isArray(listedRaw)
    ? listedRaw.map((x) => text(x)).filter(Boolean).join("、") ||
      `${listedRaw.length} 项`
    : text(listedRaw as Scalar);
  const fields: Array<[string, string | null]> = [
    [
      "25 端口出站",
      port === null ? text(m.port25Outbound) : port ? "开放" : "阻断"
    ],
    [
      "FCrDNS",
      fcrdns === null ? text(m.fcrdns) : fcrdns ? "通过" : "未通过"
    ],
    ["DNSBL 已查", text(dnsbl?.checked)],
    ["DNSBL 干净", text(dnsbl?.clean)],
    ["DNSBL 标记", text(dnsbl?.marked)],
    ["DNSBL 列入", listed]
  ];
  return (
    <Section title="邮件能力">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        {fields.map(([label, value]) => (
          <Field key={label} label={label} value={value} />
        ))}
      </div>
    </Section>
  );
}

/* ---------- 主面板 ---------- */

/**
 * enabled 为访客门禁（ip-info + streaming-unlock 均 ok）；关闭时不 fetch、直接渲染 fallback。
 * 有完整报告时整页替换为完整版式；无该节点数据时在 fallback 上方明确标注状态；
 * fetch 失败 / 404 时静默回退 fallback（不加提示、不报错）。
 */
export function IpqPanel({
  nodeName,
  enabled,
  fallback
}: {
  nodeName: string;
  enabled: boolean;
  fallback: ReactNode;
}) {
  const [file, setFile] = useState<IpqFile | null>(null);
  const [settled, setSettled] = useState(false);
  const [family, setFamily] = useState<"ipv4" | "ipv6">("ipv4");

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void loadIpq().then((data) => {
      if (!alive) return;
      setFile(data);
      setSettled(true);
    });
    return () => {
      alive = false;
    };
  }, [enabled]);

  const entry = enabled && file ? (file.nodes?.[nodeName] ?? null) : null;
  const hasV4 = Boolean(entry?.ipv4);
  const hasV6 = Boolean(entry?.ipv6);

  // 切节点后默认回到有数据的协议族（优先 IPv4）
  useEffect(() => {
    setFamily(hasV4 || !hasV6 ? "ipv4" : "ipv6");
  }, [nodeName, hasV4, hasV6]);

  const report = entry ? (family === "ipv4" ? entry.ipv4 : entry.ipv6) : null;
  const checkedAt = entry?.checkedAt ?? null;
  const stale = checkedAt !== null && Date.now() / 1000 - checkedAt > STALE_SECONDS;

  const headLine = useMemo(() => {
    const head = report?.head;
    if (!head) return null;
    const parts = [
      text(head.version) ? `检测脚本 ${text(head.version)}` : null,
      text(head.stack) ? `协议栈 ${text(head.stack)}` : null,
      text(head.time)
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : null;
  }, [report]);

  if (!enabled || !settled || !file) return <>{fallback}</>;

  if (!entry || (!hasV4 && !hasV6)) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 px-4 py-3 text-[13px] text-zinc-600 dark:text-zinc-300">
          <span className="font-semibold text-zinc-800 dark:text-zinc-100">
            完整 IP 质量报告：暂无数据
          </span>
          <span className="mt-0.5 block text-zinc-500 dark:text-zinc-400">
            该节点尚未完成完整检测，以下为现有公开信息。
            {file.generatedAt ? `数据生成于 ${fmtTime(file.generatedAt)}。` : ""}
          </span>
        </div>
        {fallback}
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      {/* 报告头：协议族切换 + 检测时间 / 过期状态 */}
      <div className="ds-surface flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-zinc-950 dark:text-zinc-50">
            完整 IP 质量报告
          </span>
          <div
            className="inline-flex rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 p-0.5"
            role="group"
            aria-label="IP 协议族切换"
          >
            {(["ipv4", "ipv6"] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={family === f}
                onClick={() => setFamily(f)}
                className={`rounded-md px-3 py-1 text-[13px] font-semibold uppercase transition-colors cursor-pointer ${
                  family === f
                    ? "bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          {stale && (
            <span className="rounded-md border border-amber-600/35 bg-amber-500/12 px-2 py-0.5 text-[12.5px] font-semibold text-amber-800 dark:text-amber-300">
              数据已过期（超过 48 小时）
            </span>
          )}
        </div>
        <span className="text-[12.5px] tabular-nums text-zinc-500 dark:text-zinc-400">
          {checkedAt
            ? `检测于 ${fmtTime(checkedAt)}（${ageText(checkedAt)}）`
            : "检测时间未知"}
        </span>
      </div>

      {report ? (
        <>
          <BasicSection report={report} />
          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
            <TypesSection report={report} />
            <ScoresSection report={report} />
          </div>
          <FactorsSection report={report} />
          <UnlockSection report={report} />
          <MailSection report={report} />
          {headLine && (
            <p className="px-1 text-[12.5px] text-zinc-400 dark:text-zinc-500">{headLine}</p>
          )}
        </>
      ) : (
        <div className="ds-surface rounded-xl border px-4 py-8 text-center">
          <p className="text-[14px] font-semibold text-zinc-800 dark:text-zinc-100">
            {family === "ipv6" ? "无 IPv6 出口" : "无 IPv4 出口"}
          </p>
          <p className="mt-1 text-[13px] text-zinc-500 dark:text-zinc-400">
            该节点未检测到 {family.toUpperCase()} 出口，未生成对应报告。
          </p>
        </div>
      )}
    </div>
  );
}
