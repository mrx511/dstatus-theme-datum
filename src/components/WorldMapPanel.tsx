import { createGlobeSurface, toUnit, type Surface } from "./GlobeSurface";
import { GlobeMotion } from "./GlobeMotion";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LazyModules, MapOutline, RegionSummary } from "../dstatus-theme";
import { getSdk, RegionIcon, useConfig, useStore } from "../sdk";

type MapMod = LazyModules["map"];

interface GlobeDot {
  lon: number;
  lat: number;
  code: string;
}

interface HitMarker {
  region: RegionSummary;
  name: string;
  count: string;
  code: string;
  x: number;
  y: number;
  z: number;
}

interface GlobePalette {
  hi: string;
  mid: string;
  edge: string;
  rim: string;
  grat: string;
  back: string;
  dot: string;
  dotActive: string;
  dotFocus: string;
  label: string;
  halo: string;
  arcTrack: string;
  arcBeam: string;
  arcTip: string;
  flatLand: string;
  flatBorder: string;
  flatActive: string;
  chipBorder: string;
}

let cachedMapMod: MapMod | null = null;
let cachedOutline: MapOutline | null = null;
let cachedGlobeDots: GlobeDot[] | null = null;
let loadPromise: Promise<{ mod: MapMod; outline: MapOutline; dots: GlobeDot[] } | null> | null =
  null;

function pointInRing(lon: number, lat: number, ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 从官方世界轮廓一次性生成细腻均匀球面陆地点阵（~1100 点，耗时 < 12ms，永久缓存） */
function buildGlobeDots(outline: MapOutline): GlobeDot[] {
  const indexed = outline.countries.map((c) => {
    let minLon = 180;
    let maxLon = -180;
    let minLat = 90;
    let maxLat = -90;
    const polys: Array<{
      outer: Array<[number, number]>;
      holes: Array<Array<[number, number]>>;
      minLon: number;
      maxLon: number;
      minLat: number;
      maxLat: number;
    }> = [];
    for (const poly of c.polygons) {
      if (!poly.length || poly[0].length < 3) continue;
      let pMinLon = 180;
      let pMaxLon = -180;
      let pMinLat = 90;
      let pMaxLat = -90;
      for (const [lon, lat] of poly[0]) {
        if (lon < pMinLon) pMinLon = lon;
        if (lon > pMaxLon) pMaxLon = lon;
        if (lat < pMinLat) pMinLat = lat;
        if (lat > pMaxLat) pMaxLat = lat;
      }
      if (pMinLon < minLon) minLon = pMinLon;
      if (pMaxLon > maxLon) maxLon = pMaxLon;
      if (pMinLat < minLat) minLat = pMinLat;
      if (pMaxLat > maxLat) maxLat = pMaxLat;
      polys.push({
        outer: poly[0],
        holes: poly.slice(1),
        minLon: pMinLon,
        maxLon: pMaxLon,
        minLat: pMinLat,
        maxLat: pMaxLat
      });
    }
    return { code: c.code, minLon, maxLon, minLat, maxLat, polys };
  });

  const dots: GlobeDot[] = [];
  const latStep = 1.8; // 点阵加密一档，陆地轮廓才立得住
  for (let lat = -58; lat <= 78; lat += latStep) {
    const cosLat = Math.max(0.24, Math.cos((lat * Math.PI) / 180));
    const lonStep = latStep / cosLat;
    const candidates = indexed.filter((c) => lat >= c.minLat && lat <= c.maxLat);
    if (!candidates.length) continue;
    for (let lon = -178; lon <= 178; lon += lonStep) {
      let hitCode: string | null = null;
      for (const c of candidates) {
        if (lon < c.minLon || lon > c.maxLon) continue;
        for (const p of c.polys) {
          if (lon < p.minLon || lon > p.maxLon || lat < p.minLat || lat > p.maxLat) continue;
          if (pointInRing(lon, lat, p.outer)) {
            const inHole = p.holes.some((h) => pointInRing(lon, lat, h));
            if (!inHole) {
              hitCode = c.code;
              break;
            }
          }
        }
        if (hitCode) break;
      }
      if (hitCode) dots.push({ lon, lat, code: hitCode });
    }
  }
  return dots;
}

function ensureMapData(): Promise<{ mod: MapMod; outline: MapOutline; dots: GlobeDot[] } | null> {
  if (cachedMapMod && cachedOutline && cachedGlobeDots) {
    return Promise.resolve({
      mod: cachedMapMod,
      outline: cachedOutline,
      dots: cachedGlobeDots
    });
  }
  if (loadPromise) return loadPromise;
  const ds = window.DStatusTheme;
  if (!ds || !ds.hasCapability("map")) return Promise.resolve(null);
  loadPromise = ds
    .load("map")
    .then(async (mod) => {
      const outline = await mod.outline();
      const dots = buildGlobeDots(outline);
      cachedMapMod = mod;
      cachedOutline = outline;
      cachedGlobeDots = dots;
      return { mod, outline, dots };
    })
    .catch(() => {
      loadPromise = null;
      return null;
    });
  return loadPromise;
}

function readGlobePalette(): GlobePalette {
  const s = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback;
  return {
    hi: v("--ds-globe-hi", "#ffffff"),
    mid: v("--ds-globe-mid", "#f4f4f5"),
    edge: v("--ds-globe-edge", "#e4e4e7"),
    rim: v("--ds-globe-rim", "rgba(161, 161, 170, 0.52)"),
    grat: v("--ds-globe-grat", "rgba(24, 24, 27, 0.055)"),
    back: v("--ds-globe-back", "rgba(24, 24, 27, 0.045)"),
    dot: v("--ds-globe-dot", "#a1a1aa"),
    dotActive: v("--ds-globe-dot-active", "#3f3f46"),
    dotFocus: v("--ds-globe-dot-focus", "#09090b"),
    label: v("--ds-globe-label", "#18181b"),
    halo: v("--ds-globe-halo", "rgba(255, 255, 255, 0.94)"),
    arcTrack: v("--ds-arc-track", "rgba(24, 24, 27, 0.16)"),
    arcBeam: v("--ds-arc-beam", "#10b981"),
    arcTip: v("--ds-arc-tip", "#047857"),
    flatLand: v("--ds-flat-land", "#f4f4f5"),
    flatBorder: v("--ds-flat-border", "rgba(24, 24, 27, 0.12)"),
    flatActive: v("--ds-flat-active", "#52525b"),
    chipBorder: v("--ds-globe-chip-border", "rgba(24, 24, 27, 0.22)")
  };
}

function regionDotColor(health: RegionSummary["health"]): string {
  if (health === "down") return "#f43f5e";
  if (health === "partial") return "#f59e0b";
  return "#10b981";
}

function regionCountText(r: RegionSummary): string {
  return r.online < r.total ? `${r.online}/${r.total}` : `${r.online}`;
}

/** 按经度环状串联真实地区骨干链路（避免单点硬拉或跨弧断线） */
function buildBackbonePairs<T extends { region: RegionSummary; code: string; coord: [number, number] }>(
  items: T[]
): Array<[T, T]> {
  if (items.length < 2) return [];
  const sorted = [...items].sort((a, b) => a.coord[0] - b.coord[0]);
  const pairs: Array<[T, T]> = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    pairs.push([sorted[i], sorted[i + 1]]);
  }
  if (sorted.length >= 3) {
    pairs.push([sorted[sorted.length - 1], sorted[0]]);
  }
  return pairs.slice(0, 7);
}

/** 绘制飞线基轨与动态流动脉冲尾迹 */
function drawArcTrackAndPulse(
  ctx: CanvasRenderingContext2D,
  pts: Array<[number, number, number]>,
  phase: number,
  idx: number,
  isFocus: boolean,
  dimmed: boolean,
  animated: boolean,
  palette: GlobePalette
) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = palette.arcTrack;
  ctx.globalAlpha = dimmed ? 0.32 : isFocus ? 1 : 0.82;
  ctx.lineWidth = isFocus ? 1.15 : 0.85;
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]);
    else ctx.lineTo(pts[i][0], pts[i][1]);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  if (animated) {
    const headT = (phase + idx * 0.21) % 1;
    const tailStart = Math.max(0, headT - 0.18);
    // 轨迹只采样一次，脉冲的首尾沿线段连续移动。
    let last = 1;
    while (last < pts.length && pts[last][2] < headT) last++;
    let first = last;
    while (first > 1 && pts[first - 1][2] > tailStart) first--;
    if (last < pts.length && headT >= pts[0][2]) {
      const at = (i: number, t: number, axis: 0 | 1) => {
        const a = pts[i - 1], b = pts[i];
        return a[axis] + (b[axis] - a[axis]) * Math.max(0, (t - a[2]) / (b[2] - a[2]));
      };
      const x = at(last, headT, 0), y = at(last, headT, 1);
      ctx.beginPath();
      ctx.moveTo(at(first, tailStart, 0), at(first, tailStart, 1));
      for (let i = first; i < last; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.lineTo(x, y);
      ctx.lineCap = "round";
      ctx.strokeStyle = palette.arcBeam;
      ctx.globalAlpha = dimmed ? 0.08 : isFocus ? 0.28 : 0.15;
      ctx.lineWidth = 3.4;
      ctx.stroke();

      ctx.globalAlpha = dimmed ? 0.2 : isFocus ? 0.95 : 0.82;
      ctx.lineWidth = isFocus ? 1.85 : 1.35;
      ctx.stroke();

      ctx.fillStyle = palette.arcTip;
      ctx.globalAlpha = dimmed ? 0.25 : 0.98;
      ctx.beginPath();
      ctx.arc(x, y, isFocus ? 2.6 : 2.0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

type Caption = { key: string; width: number; height: number; image: HTMLCanvasElement };
type Captions = Map<string, Caption>;
/** 国旗图缓存：SDK 内置的真实国旗 SVG（region.flagUrl），和地区芯片/卡片同一套资源 */
type FlagImages = Map<string, { image: HTMLImageElement; ready: boolean }>;

function flagFor(cache: FlagImages, url: string, onLoad: () => void) {
  let entry = cache.get(url);
  if (!entry) {
    const image = new Image();
    entry = { image, ready: false };
    cache.set(url, entry);
    image.onload = () => {
      entry!.ready = true;
      onLoad(); // 静止模式（reduced motion）没有常驻帧，加载完要主动补一帧
    };
    image.onerror = () => onLoad();
    image.src = url;
  }
  return entry;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

interface ChipSpec {
  fs: number;
  flagW: number;
  flagH: number;
  h: number;
}

const CHIP_PAD = 5; // 精灵图四周留的阴影余量，贴图时扣掉

/**
 * 地区标记芯片（两版统一规格）：圆角小旗 + 地区名 + 节点数 + 状态点，
 * 整张按 DPR 预渲染成精灵图缓存——每帧只贴图，国旗是矢量源直接按
 * 物理像素光栅化，小旗也认得出。无旗（本地/未知）或站长关了国旗
 * 开关时芯片自动收窄为纯文字；旗还在加载时先留位画中性占位，不跳版。
 */
function captionFor(
  cache: Captions,
  m: HitMarker,
  spec: ChipSpec,
  dpr: number,
  palette: GlobePalette,
  flag: { url: string; image: HTMLImageElement; ready: boolean } | null,
  hot: boolean
) {
  const family = `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`;
  const nameFont = `550 ${spec.fs}px ${family}`;
  const countFont = `600 ${spec.fs}px ${family}`;
  const key = [
    m.name, m.count, m.region.health, spec.fs, dpr,
    flag ? (flag.ready ? flag.url : "pending") : "noflag", hot ? "hot" : ""
  ].join("|");
  const cacheKey = `${m.code}|${hot ? 1 : 0}`;
  const old = cache.get(cacheKey);
  if (old && old.key === key) return old;

  const image = old?.image ?? document.createElement("canvas");
  const ctx = image.getContext("2d")!;
  ctx.font = nameFont;
  const nameW = ctx.measureText(m.name).width;
  ctx.font = countFont;
  const countW = ctx.measureText(m.count).width;
  const dotR = 2.6;
  const width =
    (flag ? 4 + spec.flagW + 5 : 8) + nameW + 4.5 + countW + 5 + dotR * 2 + 7;
  const height = spec.h;
  image.width = Math.ceil((width + CHIP_PAD * 2) * dpr);
  image.height = Math.ceil((height + CHIP_PAD * 2) * dpr);
  ctx.scale(dpr, dpr);
  ctx.translate(CHIP_PAD, CHIP_PAD);

  // 芯片本体：纸色底 + 细墨边 + 轻阴影，四套配色共用中性墨，选中/悬停才染强调色边
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.16)";
  ctx.shadowBlur = 3.5;
  ctx.shadowOffsetY = 1;
  roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, height / 2);
  ctx.fillStyle = palette.halo;
  ctx.fill();
  ctx.restore();
  roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, height / 2);
  ctx.strokeStyle = hot ? palette.arcBeam : palette.chipBorder;
  ctx.lineWidth = hot ? 1.2 : 1;
  ctx.stroke();

  let x = flag ? 4 : 8;
  if (flag) {
    const fy = (height - spec.flagH) / 2;
    ctx.save();
    roundRectPath(ctx, x, fy, spec.flagW, spec.flagH, 2.5);
    ctx.clip();
    if (flag.ready && flag.image.naturalWidth) {
      // object-cover 居中裁切：靠目标矩形溢出 + 上面的圆角 clip，
      // 不能用源矩形裁切——SDK 国旗是只有 viewBox 的 SVG，Chrome 对
      // 无固有尺寸 SVG 的源坐标换算和 naturalWidth 对不上，旗会缩成一小块
      const iw = flag.image.naturalWidth;
      const ih = flag.image.naturalHeight;
      const scale = Math.max(spec.flagW / iw, spec.flagH / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      ctx.drawImage(flag.image, x + (spec.flagW - dw) / 2, fy + (spec.flagH - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = palette.grat;
      ctx.fillRect(x, fy, spec.flagW, spec.flagH);
    }
    ctx.restore();
    // 白旗（日本等）靠这圈细边立得住
    roundRectPath(ctx, x + 0.4, fy + 0.4, spec.flagW - 0.8, spec.flagH - 0.8, 2.2);
    ctx.strokeStyle = palette.chipBorder;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    x += spec.flagW + 5;
  }

  const base = height / 2 + spec.fs * 0.36;
  ctx.font = nameFont;
  ctx.fillStyle = palette.label;
  ctx.fillText(m.name, x, base);
  x += nameW + 4.5;
  ctx.font = countFont;
  ctx.fillStyle = palette.dot;
  ctx.fillText(m.count, x, base);
  x += countW + 5;
  ctx.beginPath();
  ctx.arc(x + dotR, height / 2, dotR, 0, Math.PI * 2);
  ctx.fillStyle = regionDotColor(m.region.health);
  ctx.fill();

  const entry = { key, width, height, image };
  cache.set(cacheKey, entry);
  return entry;
}

/** 球缘淡出：背面整颗标记不进名单，靠近轮廓时信标与芯片按 z 平滑淡没 */
function edgeAlpha(z: number): number {
  const t = Math.max(0, Math.min(1, (z - 0.04) / 0.2));
  return t * t * (3 - 2 * t);
}

/** 绘制节点信标与视口安全防碰撞标注（悬停/选中置顶，整球可见所以下半球也标） */
function drawMarkersAndLabels(
  ctx: CanvasRenderingContext2D,
  markers: HitMarker[],
  w: number,
  h: number,
  r: number,
  phase: number,
  animated: boolean,
  hoveredRegion: string | null,
  selectedRegions: string[],
  suppressIdleLabels: boolean,
  rightSafeInset: number,
  captions: Captions,
  dpr: number,
  palette: GlobePalette,
  flags: { show: boolean; images: FlagImages; onLoad: () => void },
  flat: boolean
) {
  const ordered = [...markers].sort((a, b) => {
    const aHot = a.code === hoveredRegion || selectedRegions.includes(a.code);
    const bHot = b.code === hoveredRegion || selectedRegions.includes(b.code);
    if (aHot !== bHot) return aHot ? 1 : -1;
    return a.region.total - b.region.total;
  });

  const labelPriority = [...markers].sort((a, b) => {
    const aHot = a.code === hoveredRegion || selectedRegions.includes(a.code);
    const bHot = b.code === hoveredRegion || selectedRegions.includes(b.code);
    if (aHot !== bHot) return aHot ? -1 : 1;
    // 正面的先占位，球缘快淡没的靠后，免得一个影子挤掉正脸的标签
    const aEdge = a.z < 0.18 ? 1 : 0;
    const bEdge = b.z < 0.18 ? 1 : 0;
    if (aEdge !== bEdge) return aEdge - bEdge;
    return b.region.total - a.region.total;
  });

  const placedLabels: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const hits = (
    box: { x1: number; y1: number; x2: number; y2: number },
    b: { x1: number; y1: number; x2: number; y2: number },
    gx: number,
    gy: number
  ) => !(box.x2 + gx < b.x1 || box.x1 - gx > b.x2 || box.y2 + gy < b.y1 || box.y1 - gy > b.y2);

  // 第 1 轮：信标圆点与扩散涟漪
  ctx.save();
  ordered.forEach((m, idx) => {
    const active = hoveredRegion === m.code || selectedRegions.includes(m.code);
    const c = regionDotColor(m.region.health);
    const fade = edgeAlpha(m.z);
    if (fade <= 0.01) return;

    if (animated) {
      const pulse = (phase * 1.35 + idx * 0.19) % 1;
      const pr = (active ? 6 : 4) + pulse * (r >= 130 ? 11 : 7.5);
      ctx.strokeStyle = c;
      ctx.globalAlpha = (1 - pulse) * 0.5 * fade;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(m.x, m.y, pr, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalAlpha = (active ? 0.28 : 0.15) * fade;
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(m.x, m.y, active ? 9 : 6.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = fade;
    ctx.beginPath();
    ctx.arc(m.x, m.y, active ? 4.2 : r >= 120 ? 3.3 : 2.8, 0, Math.PI * 2);
    ctx.fillStyle = c;
    ctx.fill();
    ctx.strokeStyle = palette.halo;
    ctx.lineWidth = 1.35;
    ctx.stroke();
  });
  ctx.restore();

  // 第 2 轮：国旗芯片避让排布。2D 全图幅小一档；3D 按球半径分档
  const spec: ChipSpec = flat
    ? w >= 380
      ? { fs: 10, flagW: 15, flagH: 11, h: 19 }
      : { fs: 9.2, flagW: 14, flagH: 10, h: 17 }
    : r >= 150
      ? { fs: 11, flagW: 17, flagH: 12, h: 20 }
      : r >= 100
        ? { fs: 10, flagW: 15, flagH: 11, h: 19 }
        : { fs: 9.2, flagW: 14, flagH: 10, h: 17 };
  const maxIdle = flat ? (w >= 380 ? 7 : 4) : r >= 128 ? 5 : r >= 92 ? 4 : 3;
  let idleCount = 0;
  const placements: Array<{
    m: HitMarker;
    chip: Caption;
    x: number;
    y: number;
    alpha: number;
  }> = [];

  for (const m of labelPriority) {
    const isHot = hoveredRegion === m.code || selectedRegions.includes(m.code);
    const alpha = edgeAlpha(m.z);
    if (alpha <= 0.08) continue; // 淡到只剩影子就收牌，免得球缘挂个鬼影芯片
    if (!isHot && (suppressIdleLabels || idleCount >= maxIdle)) continue;

    const url = flags.show ? m.region.flagUrl : null;
    const flag = url ? { url, ...flagFor(flags.images, url, flags.onLoad) } : null;
    const chip = captionFor(captions, m, spec, dpr, palette, flag, isHot);
    const lw = chip.width;
    const lh = chip.height;
    const right = w - rightSafeInset;
    const gap = 9;
    const side = m.x + gap + lw <= right ? 1 : -1;
    // 其他地区的信标也是障碍：芯片宁可绕开，也不盖住邻居的点
    // （香港/中国/日本、英国/德国这种近距离簇主要靠这一条）
    const beacons = markers
      .filter((o) => o !== m && edgeAlpha(o.z) > 0.1)
      .map((o) => ({ x1: o.x - 5, x2: o.x + 5, y1: o.y - 5, y2: o.y + 5 }));

    // 候选位：先贴身同侧，再同侧上下错开一格，再对侧/正上正下，最后错开两格
    const at = (dir: number, dy: number) => ({
      x: dir > 0 ? m.x + gap : m.x - gap - lw,
      y: m.y - lh / 2 + dy
    });
    const step = lh + 4;
    const candidates = [
      at(side, 0),
      at(side, -step),
      at(side, step),
      at(-side, 0),
      { x: m.x - lw / 2, y: m.y - gap - lh },
      { x: m.x - lw / 2, y: m.y + gap },
      at(-side, -step),
      at(-side, step),
      // 斜上/斜下贴身位：2D 里日本这类靠右缘的点，靠它不用被赶到两格外
      { x: m.x + 14 - lw, y: m.y - gap - lh },
      { x: m.x - 14, y: m.y - gap - lh },
      { x: m.x + 14 - lw, y: m.y + gap },
      { x: m.x - 14, y: m.y + gap },
      at(side, -step * 2),
      at(side, step * 2),
      at(-side, -step * 2),
      at(-side, step * 2)
    ];
    let spot: { x: number; y: number } | null = null;
    for (const c of candidates) {
      if (c.x < 4 || c.x + lw > right || c.y < 4 || c.y + lh > h - 4) continue;
      const box = { x1: c.x, x2: c.x + lw, y1: c.y, y2: c.y + lh };
      if (placedLabels.some((b) => hits(box, b, 3, 3))) continue;
      if (beacons.some((b) => hits(box, b, 1, 1))) continue;
      spot = c;
      break;
    }
    if (!spot) {
      if (!isHot) continue; // 实在没空位就只留信标，悬停/选中时再强制亮牌
      spot = {
        x: Math.max(4, Math.min(right - lw, side > 0 ? m.x + gap : m.x - gap - lw)),
        y: Math.max(4, Math.min(h - 4 - lh, m.y - lh / 2))
      };
    }
    placedLabels.push({ x1: spot.x, x2: spot.x + lw, y1: spot.y, y2: spot.y + lh });
    if (!isHot) idleCount++;
    placements.push({ m, chip, x: spot.x, y: spot.y, alpha });
  }

  // 先画引线再贴芯片：错开避让的芯片也能一眼认回自己的信标
  ctx.save();
  for (const { m, chip, x, y, alpha } of placements) {
    const cx = Math.max(x, Math.min(x + chip.width, m.x));
    const cy = Math.max(y, Math.min(y + chip.height, m.y));
    if (Math.hypot(cx - m.x, cy - m.y) < 5) continue;
    ctx.strokeStyle = palette.rim;
    ctx.globalAlpha = alpha * 0.6;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(m.x, m.y);
    ctx.lineTo(cx, cy);
    ctx.stroke();
  }
  for (const { chip, x, y, alpha } of placements) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(
      chip.image,
      x - CHIP_PAD,
      y - CHIP_PAD,
      chip.image.width / dpr,
      chip.image.height / dpr
    );
  }
  ctx.restore();
}

/**
 * Retina 级 3D 点阵地球 + 2D 矢量世界地图 + 全宽居中地区快筛条：
 * - 球面与前景独立绘制（零 SVG DOM 数量膨胀、拖拽/自转零 React 重渲染）
 * - 3D 与 2D 自动适配各自天然高宽比；3D/2D 开关轻量浮于画幅角落，不挤占画幅高度
 * - 仅鼠标悬停显示角标（点选地区后不再常驻重复角标遮挡 2D 版图）
 */
export function WorldMapPanel({
  regions,
  selectedRegions,
  hoveredRegion,
  onHoverRegion,
  onToggleRegion,
  showRegionPills = true,
  suppressIdleLabels = false,
  viewMode: controlledViewMode,
  onViewModeChange,
}: {
  regions: RegionSummary[];
  selectedRegions: string[];
  hoveredRegion: string | null;
  onHoverRegion: (code: string | null) => void;
  onToggleRegion: (code: string) => void;
  showRegionPills?: boolean;
  suppressIdleLabels?: boolean;
  viewMode?: "2d" | "3d";
  onViewModeChange?: (mode: "2d" | "3d") => void;
}) {
  const ds = getSdk();
  const fm = ds.format;
  const cfg = useConfig();
  const features = useStore(ds.features);
  const colorMode = useStore(ds.colorMode);

  const [mapState, setMapState] = useState<{
    mod: MapMod;
    outline: MapOutline;
    dots: GlobeDot[];
  } | null>(() =>
    cachedMapMod && cachedOutline && cachedGlobeDots
      ? { mod: cachedMapMod, outline: cachedOutline, dots: cachedGlobeDots }
      : null
  );
  const [internalViewMode, setInternalViewMode] = useState<"2d" | "3d">(cfg.home.regionMap.view);

  useEffect(() => {
    setInternalViewMode(cfg.home.regionMap.view);
  }, [cfg.home.regionMap.view]);

  const viewMode = controlledViewMode ?? internalViewMode;
  const setViewMode = (mode: "2d" | "3d") => {
    setInternalViewMode(mode);
    onViewModeChange?.(mode);
  };

  const captions = useRef<Captions>(new Map());
  const flagImages = useRef<FlagImages>(new Map());
  const flatKey = useRef("");
  const context = useRef<CanvasRenderingContext2D | null>(null);
  const surfaceRef = useRef<HTMLCanvasElement>(null);
  const globe = useRef<Surface | null>(null);
  const [software, setSoftware] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paletteRef = useRef<GlobePalette | null>(null);
  const [motion] = useState(() => new GlobeMotion());
  const phaseRef = useRef(0);
  const markersRef = useRef<HitMarker[]>([]);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 0 });
  const invalidate = useRef<() => void>(() => {});
  const pointerOnCanvasRef = useRef(false);

  const mapVisible =
    cfg.home.regionMap.enabled && features["region-map"]?.availability === "ok";
  const pillsVisible = showRegionPills && cfg.home.region.enabled && regions.length > 0;

  useEffect(() => {
    if (!mapVisible) return;
    let alive = true;
    ensureMapData().then((res) => {
      if (alive && res) setMapState(res);
    });
    return () => {
      alive = false;
    };
  }, [mapVisible]);

  const activeRegionCodes = useMemo(
    () => new Set(regions.map((r) => r.code).filter((c): c is string => Boolean(c))),
    [regions]
  );

  const scene = useMemo(() => {
    if (!mapState) return null;
    const anchors = regions.flatMap((region) => {
      const code = region.code;
      const coord = code && mapState.mod.anchor(code);
      if (!code || !coord) return [];
      const name = fm.region(region, "short").text;
      return [{ region, code, coord, name, count: regionCountText(region), unit: toUnit(...coord), x: 0, y: 0, z: 1 }];
    });
    const links = cfg.home.regionMap.arcs ? buildBackbonePairs(anchors).map(([src, dst]) => {
      const arc = viewMode === "3d" ? mapState.mod.arcPoints?.(src.coord, dst.coord, 28) : undefined;
      const points = arc?.map(([lon, lat], i) => {
        const t = i / Math.max(1, arc.length - 1);
        return { unit: toUnit(lon, lat), lift: Math.sin(Math.PI * t), t };
      });
      return { src, dst, points, path: [] as Array<[number, number, number]>, width: 0, height: 0 };
    }) : [];
    return { anchors, links };
  }, [regions, mapState, fm, cfg.home.regionMap.arcs, viewMode]);

  const paintKey = [hoveredRegion, ...selectedRegions, "|", ...activeRegionCodes].join(",");
  const snapshot = {
    selectedRegions,
    hoveredRegion,
    viewMode,
    arcs: cfg.home.regionMap.arcs,
    showFlags: cfg.home.regionMap.flags,
    suppressIdleLabels,
    mapState,
    activeRegionCodes,
    paintKey,
    scene
  };
  const latestRef = useRef(snapshot);
  latestRef.current = snapshot;

  const drawNow = useCallback(() => {
    const canvas = canvasRef.current;
    const snap = latestRef.current;
    if (!canvas || !snap.mapState || !snap.scene) return;
    const { w, h, dpr } = sizeRef.current;
    if (!w || !h) return;
    const ctx = context.current;
    if (!ctx) return;
    if (!paletteRef.current) paletteRef.current = readGlobePalette();
    const palette = paletteRef.current;
    const animated = !motion.reduced;
    const { mod, outline } = snap.mapState;
    const activeCodes = snap.activeRegionCodes;
    const focusCode =
      snap.hoveredRegion || snap.selectedRegions[snap.selectedRegions.length - 1] || null;
    const { anchors, links } = snap.scene;
    ctx.clearRect(0, 0, w, h);

    if (snap.viewMode === "3d" && mod.projectGlobe) {
      let cx = w / 2;
      let cy = h / 2;
      let r = Math.min(w, h) * 0.44;
      const latTilt = -6;
      const rightSafeInset = 12;
      // 整颗球完整放进画幅并垂直居中：不贴底、不渐隐，球底轮廓是干净的圆。
      // 画布向左右各借 36px（见 canvasBoxClass），半径按高宽里紧的一边取。
      // w 含左右各借的 36px：球体本身必须收在容器内，借来的边只给飞线与标签
      r = Math.min((w - 72) * 0.5 - 2, (h - 8) * 0.5, 238);
      cx = w / 2;
      cy = h / 2;

      motion.radius = r;
      const lng0 = motion.position.lng0;
      const lat0 = motion.position.lat0 + latTilt;
      const l = lng0 * Math.PI / 180;
      const p = lat0 * Math.PI / 180;
      const cl = Math.cos(l), sl = Math.sin(l), cp = Math.cos(p), sp = Math.sin(p);
      globe.current?.draw({ cx, cy, r, dpr, lng0, lat0, cl, sl, cp, sp }, palette, snap);

      for (const m of anchors) {
        const [x, y, z] = m.unit;
        const front = x * sl + z * cl;
        m.x = cx + r * (x * cl - z * sl);
        m.y = cy - r * (y * cp - front * sp);
        m.z = y * sp + front * cp;
      }
      if (snap.arcs) {
        links.forEach(({ src, dst, points: ptsRaw, path: pts }, idx) => {
          if (!ptsRaw) return;
          if (src.z <= 0.01 || dst.z <= 0.01) return;
          const chord = Math.hypot(dst.x - src.x, dst.y - src.y);
          if (chord < 12) return;
          const liftPeak = Math.min(0.17, (chord / (r * 2)) * 0.2);
          let count = 0;
          for (const point of ptsRaw) {
            const [x, y, z] = point.unit;
            const front = x * sl + z * cl;
            if (y * sp + front * cp <= -0.02) continue;
            const radius = r * (1 + point.lift * liftPeak);
            const out = (pts[count++] ??= [0, 0, 0]);
            out[0] = cx + radius * (x * cl - z * sl);
            out[1] = cy - radius * (y * cp - front * sp);
            out[2] = point.t;
          }
          pts.length = count;
          if (pts.length < 4) return;
          const isArcFocus =
            snap.hoveredRegion === src.code ||
            snap.hoveredRegion === dst.code ||
            snap.selectedRegions.includes(src.code) ||
            snap.selectedRegions.includes(dst.code);
          const dimmed = Boolean(snap.hoveredRegion || snap.selectedRegions.length) && !isArcFocus;
          drawArcTrackAndPulse(
            ctx,
            pts,
            phaseRef.current,
            idx,
            isArcFocus,
            dimmed,
            animated,
            palette
          );
        });
      }

      const visibleMarkers = anchors.filter((m) => m.z > 0.04);
      markersRef.current = visibleMarkers;

      drawMarkersAndLabels(
        ctx,
        visibleMarkers,
        w,
        h,
        r,
        phaseRef.current,
        animated,
        snap.hoveredRegion,
        snap.selectedRegions,
        snap.suppressIdleLabels,
        rightSafeInset,
        captions.current,
        dpr,
        palette,
        { show: snap.showFlags, images: flagImages.current, onLoad: () => invalidate.current() },
        false
      );
    } else {
      // 2D 矢量世界轮廓图：保持自然全景长宽比，完全填充画幅不留大块黑边
      const flatView = mod.fitFlat ? mod.fitFlat(w, h) : null;
      const proj = (lon: number, lat: number): [number, number] =>
        flatView && mod.projectFlat
          ? mod.projectFlat(flatView, lon, lat)
          : mod.project(lon, lat, w, h);

      const surface = surfaceRef.current;
      const key = snap.paintKey;
      if (surface && flatKey.current !== key) {
        surface.width = canvas.width;
        surface.height = canvas.height;
        const ctx = surface.getContext("2d")!;
        ctx.scale(dpr, dpr);
        ctx.lineWidth = 0.65;
        for (const country of outline.countries) {
          const isFocus =
            focusCode === country.code || snap.selectedRegions.includes(country.code);
          const hasNodes = activeCodes.has(country.code);
          ctx.fillStyle = isFocus
            ? palette.flatActive
            : hasNodes
              ? palette.dot
              : palette.flatLand;
          ctx.strokeStyle = palette.flatBorder;
          for (const poly of country.polygons) {
            ctx.beginPath();
            for (const ring of poly) {
              if (ring.length < 2) continue;
              for (let i = 0; i < ring.length; i++) {
                const [px, py] = proj(ring[i][0], ring[i][1]);
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
              }
              ctx.closePath();
            }
            ctx.fill();
            ctx.stroke();
          }
        }
        flatKey.current = key;
      }

      const flatMarkers = anchors;
      for (const m of anchors) {
        [m.x, m.y] = proj(m.coord[0], m.coord[1]);
        m.z = 1;
      }
      if (snap.arcs) {
        links.forEach((link, idx) => {
          const { src, dst, path: pts } = link;
          const dist = Math.hypot(dst.x - src.x, dst.y - src.y);
          if (dist < 14 || Math.abs(dst.x - src.x) > w * 0.68) return;
          if (link.width !== w || link.height !== h) {
            link.width = w;
            link.height = h;
            pts.length = 0;
            const mx = (src.x + dst.x) / 2;
            const my = Math.max(8, (src.y + dst.y) / 2 - Math.min(38, Math.max(11, dist * 0.17)));
            const steps = 22;
            for (let k = 0; k <= steps; k++) {
              const t = k / steps;
              const u = 1 - t;
              const x = u * u * src.x + 2 * u * t * mx + t * t * dst.x;
              const y = u * u * src.y + 2 * u * t * my + t * t * dst.y;
              pts.push([x, y, t]);
            }
          }
          const isArcFocus =
            snap.hoveredRegion === src.code ||
            snap.hoveredRegion === dst.code ||
            snap.selectedRegions.includes(src.code) ||
            snap.selectedRegions.includes(dst.code);
          const dimmed = Boolean(snap.hoveredRegion || snap.selectedRegions.length) && !isArcFocus;
          drawArcTrackAndPulse(
            ctx,
            pts,
            phaseRef.current,
            idx,
            isArcFocus,
            dimmed,
            animated,
            palette
          );
        });
      }

      markersRef.current = flatMarkers;
      drawMarkersAndLabels(
        ctx,
        flatMarkers,
        w,
        h,
        Math.min(w, h) * 0.56,
        phaseRef.current,
        animated,
        snap.hoveredRegion,
        snap.selectedRegions,
        snap.suppressIdleLabels,
        12,
        captions.current,
        dpr,
        palette,
        { show: snap.showFlags, images: flagImages.current, onLoad: () => invalidate.current() },
        true
      );
    }

  }, [motion]);

  // 同一显示帧合并数据、指针与布局更新。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !mapVisible || !mapState) {
      motion.paused = false;
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    let raf = 0;
    let last = 0;

    const redraw = () => {
      if (raf || document.hidden || !visible || !sizeRef.current.w || !sizeRef.current.h) return;
      raf = requestAnimationFrame(tick);
    };
    function tick(now: number) {
      raf = 0;
      if (document.hidden || !visible) return;
      const dt = last ? Math.max(0, Math.min(80, now - last)) : 0;
      last = now;
      if (sizeRef.current.dpr !== Math.min(2.5, window.devicePixelRatio || 1)) measure();
      if (!motion.reduced) {
        if (viewMode === "3d") motion.advance(now, dt);
        phaseRef.current = (phaseRef.current + dt * 0.00032) % 20;
      }
      drawNow();
      if (!motion.reduced && (viewMode === "3d" || markersRef.current.length)) redraw();
    }
    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      sizeRef.current = {
        w: Math.round(rect.width), h: Math.round(rect.height),
        dpr: Math.min(2.5, window.devicePixelRatio || 1)
      };
      const { w, h, dpr } = sizeRef.current;
      if (w && h) {
        const pw = Math.round(w * dpr);
        const ph = Math.round(h * dpr);
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        context.current = canvas.getContext("2d");
        context.current?.setTransform(dpr, 0, 0, dpr, 0, 0);
        flatKey.current = "";
      }
      redraw();
    };
    const visibility = () => {
      if (!visible || document.hidden) {
        if (raf) cancelAnimationFrame(raf);
        raf = last = 0;
        motion.cancel();
        motion.paused = false;
      } else {
        motion.paused = canvas.closest("section")?.matches(":hover") ?? false;
        redraw();
      }
    };
    const preference = () => {
      motion.reduced = reduced.matches;
      if (motion.reduced) motion.cancel();
      last = 0;
      redraw();
    };
    const colors = () => {
      const palette = readGlobePalette();
      if (JSON.stringify(paletteRef.current) === JSON.stringify(palette)) return;
      paletteRef.current = palette;
      captions.current.clear();
      flatKey.current = "";
      redraw();
    };
    invalidate.current = redraw;
    const surface = surfaceRef.current;
    flatKey.current = "";
    if (surface && viewMode === "3d" && mapState.mod.projectGlobe) {
      globe.current = createGlobeSurface(surface, mapState.dots, software);
      if (!globe.current && !software) setSoftware(true);
    }
    const lost = () => {
      setSoftware(true);
    };
    surface?.addEventListener("webglcontextlost", lost);
    const io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      visibility();
    }) : null;
    io?.observe(canvas);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(canvas);
    const mo = new MutationObserver(colors);
    // 球体中性墨不变，飞线与选中点跟配色走，明暗/配色切换都要重读令牌。
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-color-mode", "data-datum-palette", "class", "style"] });
    window.addEventListener("resize", measure);
    document.addEventListener("visibilitychange", visibility);
    reduced.addEventListener("change", preference);
    preference();
    colors();
    measure();
    return () => {
      invalidate.current = () => {};
      surface?.removeEventListener("webglcontextlost", lost);
      globe.current?.destroy();
      globe.current = null;
      if (raf) cancelAnimationFrame(raf);
      io?.disconnect();
      ro?.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", measure);
      document.removeEventListener("visibilitychange", visibility);
      reduced.removeEventListener("change", preference);
      motion.cancel();
      context.current = null;
      markersRef.current = [];
    };
  }, [mapVisible, mapState, viewMode, motion, drawNow, software]);

  useEffect(() => {
    invalidate.current();
  }, [regions, selectedRegions, hoveredRegion, suppressIdleLabels, cfg.home.regionMap.arcs, cfg.home.regionMap.flags, colorMode]);

  const focusRegionOnGlobe = useCallback(
    (code: string) => {
      if (!mapVisible || viewMode !== "3d" || !mapState?.mod.projectGlobe) return;
      const coord = mapState.mod.anchor(code);
      if (!coord) return;
      motion.focus(coord[0], coord[1]);
      invalidate.current();
    },
    [viewMode, mapState, mapVisible, motion]
  );

  const focusCode = hoveredRegion || selectedRegions[selectedRegions.length - 1] || null;
  useEffect(() => {
    if (focusCode) focusRegionOnGlobe(focusCode);
  }, [focusCode, focusRegionOnGlobe]);

  const hitTestMarker = (clientX: number, clientY: number, maxDist = 16): string | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    let nearest: string | null = null;
    let bestD = maxDist;
    for (const m of markersRef.current) {
      const d = Math.hypot(m.x - mx, m.y - my);
      if (d < bestD) {
        bestD = d;
        nearest = m.code;
      }
    }
    return nearest;
  };

  // 仅悬停显示地图角标；点击选中地区后底部筛选条与地图本身已亮起，不再常驻多余角标遮盖版图
  const activeHover = hoveredRegion
    ? regions.find((r) => r.code && r.code === hoveredRegion) ?? null
    : null;
  const can3d = Boolean(mapState?.mod.projectGlobe);

  if (!mapVisible && !pillsVisible) return null;

  const hudBadge = activeHover ? (
    <span className="ds-popover pointer-events-auto inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12.5px] font-medium text-zinc-800 dark:text-zinc-100 truncate shadow-xs">
      {cfg.home.regionMap.flags && <RegionIcon region={activeHover} size="sm" />}
      <span className="font-semibold shrink-0">{fm.region(activeHover, "short").text}</span>
      <span className="tabular-nums shrink-0 text-zinc-600 dark:text-zinc-300">
        {activeHover.online}/{activeHover.total} 在线
      </span>
      {activeHover.network.latencyMs !== null && (
        <span className="tabular-nums shrink-0 font-semibold text-zinc-600 dark:text-zinc-300">
          {fm.latency(activeHover.network.latencyMs).text}
        </span>
      )}
      {cfg.home.regionMap.speed &&
        activeHover.speed.in !== null && (
          <span className="tabular-nums shrink-0 text-zinc-600 dark:text-zinc-300">
            ↓ {fm.speed(activeHover.speed.in).text}
          </span>
        )}
    </span>
  ) : null;

  const modeSwitcher = can3d ? (
    <div className="pointer-events-auto inline-flex shrink-0 items-center gap-0.5 rounded-md border border-zinc-400/25 dark:border-white/10 bg-white/75 dark:bg-zinc-900/55 backdrop-blur-md p-0.5 text-[11.5px]">
      <button
        type="button"
        aria-pressed={viewMode === "3d"}
        onClick={() => setViewMode("3d")}
        className={`rounded px-1.5 py-0.5 leading-none transition-colors cursor-pointer ${
          viewMode === "3d"
            ? "bg-zinc-950/10 dark:bg-white/15 font-semibold text-zinc-950 dark:text-zinc-50"
            : "font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
        }`}
      >
        3D
      </button>
      <button
        type="button"
        aria-pressed={viewMode === "2d"}
        onClick={() => setViewMode("2d")}
        className={`rounded px-1.5 py-0.5 leading-none transition-colors cursor-pointer ${
          viewMode === "2d"
            ? "bg-zinc-950/10 dark:bg-white/15 font-semibold text-zinc-950 dark:text-zinc-50"
            : "font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
        }`}
      >
        2D
      </button>
    </div>
  ) : null;

  // 3D 向左右各借一点画幅给飞线与标签；2D 严格贴容器。两者都不加渐隐遮罩。
  const canvasBoxClass = viewMode === "3d" ? "absolute -left-2 -right-2 sm:-left-9 sm:-right-9 inset-y-0" : "absolute inset-0";

  return (
    <section
      aria-label="全球节点分布"
      className="relative flex h-full w-full flex-col items-center"
      onPointerEnter={(e) => {
        motion.paused = e.pointerType !== "touch";
      }}
      onPointerLeave={() => {
        motion.paused = false;
        if (pointerOnCanvasRef.current) {
          pointerOnCanvasRef.current = false;
          onHoverRegion(null);
        }
      }}
    >
      {mapVisible && (
        <div
          className={`relative h-full w-full ${
            cfg.home.regionMap.hideMobile ? "hidden sm:block" : ""
          }`}
        >
          {/* 轻透悬浮角标与 3D/2D 切换：不单独占整行高度挤压缩小下方地图 */}
          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex h-6 items-center justify-between gap-2">
            <div className="min-w-0 flex-1">{hudBadge}</div>
            {modeSwitcher}
          </div>

          {!mapState ? (
            <div className="flex h-full min-h-[120px] items-center justify-center text-xs text-zinc-400">
              正在加载地理轮廓…
            </div>
          ) : (
            <div className={canvasBoxClass}>
              <canvas key={viewMode + software} ref={surfaceRef} aria-hidden="true" className="ds-globe-surface pointer-events-none absolute left-0 top-0 h-full w-full" />
              <canvas
                ref={canvasRef}
                role="img"
                aria-label={viewMode === "3d" ? "可拖拽 3D 点阵节点地球" : "2D 矢量节点分布图"}
                className={`relative block h-full w-full select-none ${viewMode === "3d" ? "touch-none cursor-grab active:cursor-grabbing" : "touch-pan-y"}`}
                onPointerDown={(e) => {
                  if (!e.isPrimary || e.button !== 0 || motion.pointerId != null) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  e.currentTarget.style.cursor = "";
                  motion.down(e);
                }}
                onPointerMove={(e) => {
                  if (!e.isPrimary) return;
                  if (motion.pointerId != null) {
                    if (motion.pointerId !== e.pointerId) return;
                    motion.move(e, viewMode === "3d");
                    if (pointerOnCanvasRef.current && hoveredRegion) {
                      pointerOnCanvasRef.current = false;
                      onHoverRegion(null);
                    }
                    invalidate.current();
                    return;
                  }
                  if (e.pointerType === "touch") return;
                  pointerOnCanvasRef.current = true;
                  const hit = hitTestMarker(e.clientX, e.clientY);
                  if (hit !== hoveredRegion) onHoverRegion(hit);
                  e.currentTarget.style.cursor = hit ? "pointer" : "";
                }}
                onPointerUp={(e) => {
                  if (motion.pointerId !== e.pointerId) return;
                  if (motion.up(e, viewMode === "3d")) {
                    const hit = hitTestMarker(e.clientX, e.clientY, 18);
                    if (hit) onToggleRegion(hit);
                  }
                  invalidate.current();
                }}
                onPointerCancel={(e) => {
                  if (e.pointerId === motion.pointerId) motion.cancel();
                }}
                onLostPointerCapture={(e) => {
                  if (e.pointerId === motion.pointerId) motion.cancel();
                }}
                onMouseLeave={() => {
                  if (motion.pointerId != null) return;
                  pointerOnCanvasRef.current = false;
                  if (hoveredRegion) onHoverRegion(null);
                }}
              />
            </div>
          )}
        </div>
      )}

      {pillsVisible && (
        <div className="mt-2 w-full">
          <RegionFilterStrip
            regions={regions}
            selectedRegions={selectedRegions}
            hoveredRegion={hoveredRegion}
            onHoverRegion={(code) => {
              onHoverRegion(code);
              if (code) focusRegionOnGlobe(code);
            }}
            onToggleRegion={(code) => {
              focusRegionOnGlobe(code);
              onToggleRegion(code);
            }}
            centered
          />
        </div>
      )}
    </section>
  );
}

/**
 * 均衡断行：flex-wrap 只会把上一行塞满再换，7 个芯片差一口气时就成 6+1，
 * 最后一个孤零零挂在第二行。这里按实测宽度先算最少几行，再优先用理想均分
 * （7 个两行是 4+3、三行是 3+2+2，前行不少于后行）；名字长短太悬殊、
 * 理想均分塞不下时，在塞得下的分法里挑个数差最小、行宽最接近的。
 * 返回要在第几个芯片前断行；一排排得下时返回空，不插任何占位。
 */
function balancedRowBreaks(widths: number[], available: number, gap: number): number[] {
  const n = widths.length;
  if (n < 2 || available <= 0) return [];
  const rowWidth = (start: number, end: number) =>
    widths.slice(start, end).reduce((s, w) => s + w, 0) + gap * (end - start - 1);
  const fits = (start: number, end: number) => end - start === 1 || rowWidth(start, end) <= available;
  if (rowWidth(0, n) <= available) return [];

  // 最少行数：贪心塞满每一行
  let rows = 1;
  let start = 0;
  for (let i = 1; i <= n; i++) {
    if (i === n || !fits(start, i + 1)) {
      if (i < n) rows++;
      start = i;
    }
  }
  if (rows < 2) return [];

  const breaksOf = (counts: number[]) => {
    const out: number[] = [];
    let at = 0;
    for (const c of counts.slice(0, -1)) out.push((at += c));
    return out;
  };
  const fitsAll = (counts: number[]) => {
    let at = 0;
    return counts.every((c) => fits(at, (at += c)));
  };

  const base = Math.floor(n / rows);
  const extra = n % rows;
  const ideal = Array.from({ length: rows }, (_, i) => base + (i < extra ? 1 : 0));
  if (fitsAll(ideal)) return breaksOf(ideal);

  // 理想均分塞不下（长名字扎堆）：枚举同行数的可行分法，芯片最多十几个，枚举很便宜
  let best: { counts: number[]; cost: [number, number, number] } | null = null;
  const walk = (at: number, left: number, counts: number[]) => {
    if (left === 1) {
      if (!fits(at, n)) return;
      const all = [...counts, n - at];
      let pos = 0;
      const slackSq = all.reduce((s, c) => {
        const slack = Math.max(0, available - rowWidth(pos, (pos += c)));
        return s + slack * slack;
      }, 0);
      const cost: [number, number, number] = [
        Math.max(...all) - Math.min(...all),
        all.reduce((s, c, i) => s + (i > 0 ? Math.max(0, c - all[i - 1]) : 0), 0),
        slackSq
      ];
      if (
        !best ||
        cost[0] < best.cost[0] ||
        (cost[0] === best.cost[0] &&
          (cost[1] < best.cost[1] || (cost[1] === best.cost[1] && cost[2] < best.cost[2])))
      ) {
        best = { counts: all, cost };
      }
      return;
    }
    for (let end = at + 1; end <= n - (left - 1); end++) {
      if (!fits(at, end)) break;
      walk(end, left - 1, [...counts, end - at]);
    }
  };
  walk(0, rows, []);
  return best ? breaksOf((best as { counts: number[] }).counts) : [];
}

/** 全宽紧凑地区快筛条：<=8 个地区移动端亦优雅居中折叠两行，>8 个移动端保持单行顺滑横滑 */
export function RegionFilterStrip({
  regions,
  selectedRegions,
  hoveredRegion,
  onHoverRegion,
  onToggleRegion,
  centered = false,
  maxPills = 14
}: {
  regions: RegionSummary[];
  selectedRegions: string[];
  hoveredRegion: string | null;
  onHoverRegion: (code: string | null) => void;
  onToggleRegion: (code: string) => void;
  centered?: boolean;
  maxPills?: number;
}) {
  const ds = getSdk();
  const fm = ds.format;
  const cfg = useConfig();
  const [expanded, setExpanded] = useState(false);

  const validRegions = useMemo(
    () => regions.filter((r): r is RegionSummary & { code: string } => Boolean(r.code)),
    [regions]
  );
  const visibleRegions = useMemo(() => {
    if (expanded || validRegions.length <= maxPills) return validRegions;
    const head = validRegions.slice(0, maxPills);
    const headCodes = new Set(head.map((r) => r.code));
    const extras = validRegions.filter(
      (r) => selectedRegions.includes(r.code) && !headCodes.has(r.code)
    );
    return [...head, ...extras];
  }, [validRegions, expanded, maxPills, selectedRegions]);
  const collapsedCount = Math.max(0, validRegions.length - visibleRegions.length);

  // 实测芯片宽度算均衡断行（见 balancedRowBreaks）：渲染后先量一次，
  // 容器变宽变窄时 ResizeObserver 再量。横滑单行模式（>8 个的移动端）不插断行。
  const [nav, setNav] = useState<HTMLElement | null>(null);
  const [rowBreaks, setRowBreaks] = useState<number[]>([]);
  const measure = useCallback(() => {
    if (!nav) return;
    const style = getComputedStyle(nav);
    const widths = [...nav.querySelectorAll(":scope > button")].map(
      (b) => b.getBoundingClientRect().width
    );
    const next =
      style.flexWrap === "nowrap"
        ? []
        : balancedRowBreaks(widths, nav.clientWidth, parseFloat(style.columnGap) || 6);
    setRowBreaks((prev) => (prev.join(",") === next.join(",") ? prev : next));
  }, [nav]);
  useLayoutEffect(measure);
  useEffect(() => {
    if (!nav || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [nav, measure]);

  if (!cfg.home.region.enabled || validRegions.length === 0) return null;

  const wrapMobile = visibleRegions.length <= 8;

  return (
    <nav
      ref={(el) => setNav(el)}
      aria-label="按地区筛选"
      className={`ds-no-scrollbar flex w-full items-center gap-x-1.5 ${
        wrapMobile
          ? `flex-wrap overflow-visible ${centered ? "justify-center" : "justify-start"}`
          : `overflow-x-auto sm:flex-wrap sm:overflow-visible ${
              centered ? "sm:justify-center" : "sm:justify-start"
            }`
      }`}
    >
      {visibleRegions.map((r, i) => {
        const code = r.code;
        const active = selectedRegions.includes(code);
        const hovered = hoveredRegion === code;
        const hasOffline = r.online < r.total;
        const allOffline = r.online === 0 && r.total > 0;
        return (
          <Fragment key={code}>
            {rowBreaks.includes(i) && <span aria-hidden="true" className="ds-region-break" />}
            <button
              type="button"
              onMouseEnter={() => onHoverRegion(code)}
              onMouseLeave={() => onHoverRegion(null)}
              onClick={() => onToggleRegion(code)}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-[7px] sm:px-[11px] text-[14px] font-semibold transition-colors cursor-pointer ${
                active
                  ? "ds-selected"
                  : hovered
                    ? "border-zinc-300 dark:border-zinc-700 bg-zinc-200/80 dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50"
                    : "border-zinc-200/90 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-50 hover:bg-zinc-200/80 dark:hover:bg-zinc-800"
              }`}
            >
              <RegionIcon region={r} size="sm" />
              <span>{fm.region(r, "short").text}</span>
              {/* 数字跟中文同重同色（继承芯片），只有离线才走语义色，不再单独淡一档 */}
              <span
                className={`tabular-nums ${
                  active
                    ? ""
                    : allOffline
                      ? "text-rose-600 dark:text-rose-400"
                      : hasOffline
                        ? "text-amber-600 dark:text-amber-400"
                        : ""
                }`}
              >
                {regionCountText(r)}
              </span>
            </button>
          </Fragment>
        );
      })}
      {rowBreaks.includes(visibleRegions.length) && (
        <span aria-hidden="true" className="ds-region-break" />
      )}
      {collapsedCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="inline-flex h-8 shrink-0 items-center rounded-full border border-zinc-200/90 dark:border-zinc-800 px-3 text-[13.5px] font-semibold text-zinc-700 dark:text-zinc-200 hover:text-zinc-950 dark:hover:text-zinc-50 cursor-pointer"
        >
          +{collapsedCount}
        </button>
      )}
      {expanded && validRegions.length > maxPills && (
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="inline-flex h-8 shrink-0 items-center rounded-full border border-zinc-200/90 dark:border-zinc-800 px-3 text-[13.5px] font-semibold text-zinc-700 dark:text-zinc-200 hover:text-zinc-950 dark:hover:text-zinc-50 cursor-pointer"
        >
          收起
        </button>
      )}
    </nav>
  );
}
