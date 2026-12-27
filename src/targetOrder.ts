/**
 * 逐线路延迟目标排序（首页卡片 / 列表 / 节点详情图例共用同一顺序）。
 *
 * 固定阅读顺序：Home → 山东电信 → 教育网 → 山东联通v6 → 山东电信 IPv6 → 教育网v6。
 * 桌面 6 列一排按此顺序，手机 3 列两行正好呈现为
 * 第一行 Home / 电信 / 教育网，第二行 联通v6 / 电信v6 / 教育网v6。
 * 其余已知运营商组合排在这六条之后，未知目标保持后端顺序垫后（动态扩展不丢目标）。
 * 首页卡片 / 列表只展示 v4 目标（isV6Target 过滤），v6 三目标只在
 * 节点详情抽屉与网络质量页展示；详情侧不做过滤，监测目标本身不删。
 */

/** 目标名是否为 IPv6 目标（联通v6 / 电信 IPv6 / 教育网v6 等）。 */
export function isV6Target(name: string): boolean {
  return /v6|ipv6/i.test(name);
}
export function targetRank(name: string): number {
  const isV6 = /v6|ipv6/i.test(name);
  const isHome = /home/i.test(name);
  const isTelecom = name.includes("电信");
  const isUnicom = name.includes("联通");
  const isMobile = name.includes("移动");
  const isEducation = name.includes("教育");

  if (isHome && !isV6) return 0;
  if (isTelecom && !isV6) return 1;
  if (isEducation && !isV6) return 2;
  if (isUnicom && isV6) return 3;
  if (isTelecom && isV6) return 4;
  if (isEducation && isV6) return 5;

  // 六条固定顺序之外的已知组合：排在其后、未知目标之前。
  if (isUnicom && !isV6) return 6;
  if (isMobile && !isV6) return 7;
  if (isMobile && isV6) return 8;
  if (isHome && isV6) return 9;

  return 100;
}

/** 按 targetRank 稳定排序；同级（含未知目标）保持传入的后端顺序。 */
export function sortByTargetName<T>(items: readonly T[], getName: (item: T) => string): T[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => targetRank(getName(a.item)) - targetRank(getName(b.item)) || a.i - b.i)
    .map(({ item }) => item);
}

/** 目标对象本身带 name 时的便捷排序。 */
export function sortTargets<T extends { name: string }>(targets: readonly T[]): T[] {
  return sortByTargetName(targets, (t) => t.name);
}
