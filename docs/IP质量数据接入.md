# IP 质量数据接入（可选增强）

v1.0.6 起，节点详情的「IP 信息」页签可以展示一份完整的 IP 质量报告：
基础信息（ASN、组织、网段归属与历史、注册地 / 使用地、城市、时区、
Google 定位与 Meta 定位、原生 IP、所有权）、九个数据库的 IP 类型
（使用类型 / 公司类型，如家宽、商业、机房）、四个数据库的风险评分、
八个数据库的风险因子（代理 / Tor / VPN / 服务器 / 滥用 / 机器人）、
解锁检测（全球流媒体、AI 服务含 MetaAI、按出口地区匹配的地区流媒体）、
邮件能力（25 端口出站、FCrDNS、DNSBL），并支持 IPv4 / IPv6 双栈切换。

这份报告**不是面板原生数据**，主题 SDK 里也没有对应通道，所以它走一条
站长自建的数据链：节点定时自测 → 脱敏回传 → 面板机聚合 → 主题读取。
**不配这条链主题照常可用**：页签自动回退到面板原生的 IP 风险九项信号 +
流媒体与 AI 解锁矩阵，不报错、不留空。

## 数据链长什么样

```
每台节点（每天定时，错峰）
  ip.sh -4 -I -j        # IPv4 出口报告（JSON）
  ip.sh -6 -I -j        # 探测到 IPv6 出口才跑；没有 v6 就记 null，不是错误
        │  节点侧脱敏：删 ip / lat / lon / 坐标 / mapUrl 等键
        ▼  POST /ipq/report（请求头 X-IPQ-Token 校验）
面板机聚合服务（tools/ip-quality/agg-server.py）
        │  服务端再脱敏一遍，合并后原子写 nodes.json
        ▼  GET /ipq/nodes.json（与面板同源）
主题节点详情「IP 信息」页签 fetch 后按节点名取报告渲染
```

聚合文件格式（示例为虚构数据）：

```json
{
  "generatedAt": 1798169236,
  "nodes": {
    "节点A": {
      "checkedAt": 1798169000,
      "ipv4": { "basic": { "asn": "AS64500", "organization": "Example ISP" },
                "types": {}, "scores": {}, "factors": {},
                "unlock": {}, "mail": {} },
      "ipv6": null
    }
  }
}
```

主题只读同源相对路径 `/ipq/nodes.json`，节点名必须与面板里的节点名
完全一致才能对上号。数据超过 48 小时未更新时页签会标注「数据已过期」；
某台节点没有 IPv6 出口时，IPv6 页签显示「未检测到 IPv6 出口」。

## 你需要自己配什么

仓库 `tools/ip-quality/` 里有可直接改用的参考实现（已脱敏，改占位符即可）：

| 文件 | 作用 |
| --- | --- |
| `ip-types-factors.patch` | 给上游 ip-quality 脚本打的补丁：原版 JSON 缺多库「IP 类型」与「风险因子」矩阵（只在终端表格里），补丁把它们并入 JSON 的 `types` / `factors` 字段 |
| `wrapper.sh` | 节点采集：跑 IPv4（及探测到的 IPv6）报告、脱敏、带 token 回传；单实例锁、失败只写本地日志 |
| `agg-server.py` | 面板机聚合：token 校验、节点名白名单、服务端再脱敏、原子写聚合 JSON |

步骤概要：

1. **节点侧**：装依赖 `bash / curl / jq`（可选 `dig / openssl / nc`，
   缺了则 DNSBL / FCrDNS 等邮件项不全）。下载
   [Stance-git/ip-quality](https://github.com/Stance-git/ip-quality) 的
   `ip.sh`，打上 `ip-types-factors.patch`（`patch ip.sh < ip-types-factors.patch`），
   放到节点上（如 `/opt/ip-quality/ip.sh`），同目录放 `wrapper.sh`、
   `node-name`（面板里的节点名）和 `token`（自己生成的一串随机字符，权限 600）。
   改 `wrapper.sh` 里的回传地址（或用环境变量 `IPQ_URL`）。
   注意 `-I` 参数必须保留：它关闭报告图生成与图床上传，报告只在本机产出。
2. **面板机侧**：跑 `agg-server.py`（默认监听本机 18099），用环境变量
   `IPQ_NODES` 设节点名白名单（逗号分隔），token 文件放聚合目录；
   再在面板站点的反向代理里加一条 `location ^~ /ipq/` 转发到它，
   这样主题才能同源读到 `/ipq/nodes.json`。
3. **定时**：每台节点每天跑一次 `wrapper.sh` 就够（cron 或面板的定时任务
   都行），逐台错开几分钟、避开整点；单台一轮约几十秒。
4. **访客可见性**：沿用面板的访客门禁——只有「IP 信息」与「流媒体解锁」
   两个访客功能都放行时，主题才去拉聚合数据并展示完整报告；关掉任意一个，
   访客看到的就是面板原生展示（或看不到该页签）。聚合 JSON 本身是公开
   可读的静态文件，所以**脱敏是硬要求**：报告里不含真实 IP 与坐标，
   但 ASN、组织、网段归属等会公开，介意的话就不要配这条链，
   或只对管理员开放该页签。

上游脚本升级后补丁可能要重打：锚点是主 `jq -cn` 组装报告之前插入
`types` / `factors`，细节见补丁文件本身；打完在一台节点手动跑
`bash ip.sh -4 -I -j | jq '.types, .factors'` 确认非空再分发。

## 隐私口径

- 节点侧与服务端各脱敏一遍：`ip / lat / lon / latitude / longitude /
  coordinate(s) / coord / mapUrl` 等键与报告图链接全部删除，
  聚合文件里没有真实 IP、没有坐标。
- 主题不向任何第三方发请求：除面板 SDK 外，唯一的额外请求就是同源的
  `/ipq/nodes.json`；不配聚合时连这个请求失败也只是静默回退。
- token 只用于节点回传鉴权，不要写进主题设置（主题设置会公开下发给访客）。
