# vivojson

把 vivo 相册分享页的图片同步成一个**公开的静态 JSON**，供其它项目直接读取。
替代之前那个带界面和数据库的 Cloudflare Worker —— 不再需要 Worker 和 D1，只用 GitHub Actions + 仓库里的一个 JSON 文件。

## 机制

- **增量同步**：`data/.cache.json` 记录已抓取的帖子，每次运行只对新帖请求详情接口，旧帖复用缓存，运行时间不随帖子数增长
- **图片备份**：新帖的图片会下载到 `data/images/<postId>/`，即使源站链接过期或相册被删，本地副本仍在
- **空数据保护**：列表接口整体失败时保留上次数据，不会把 JSON 覆盖成空文件
- **防重入**：workflow 使用 `concurrency` 组，定时与手动触发撞车时排队执行，不会互相覆盖提交

## 原理

1. GitHub Actions 定时（每 6 小时，可手动触发）运行 `src/sync.mjs`
2. 脚本请求 vivo 相册的列表接口翻页（整页都是已缓存旧帖即提前停止），只对**新帖**请求详情接口拿完整图片列表，旧帖复用缓存
3. 生成 `data/photos.json` 并增量备份图片，有变化就自动提交回仓库
4. 其它项目直接读这个 JSON：

```
https://raw.githubusercontent.com/<user>/vivojson/main/data/photos.json
```

或者用 jsDelivr 镜像（国内访问更快，`cdn.jsdelivr.net` 主域不稳定，建议用镜像域名）：

```
https://fastly.jsdelivr.net/gh/<user>/vivojson@main/data/photos.json
https://gcore.jsdelivr.net/gh/<user>/vivojson@main/data/photos.json
```

## JSON 格式

```json
{
  "updatedAt": "2026-12-03T00:00:00.000Z",
  "count": 12,
  "posts": [
    {
      "postId": "123456",
      "title": "标题",
      "description": "描述",
      "userNick": "昵称",
      "imageCount": 4,
      "cover": {
        "url": "https://...jpg",
        "width": 598,
        "height": 449
      },
      "images": ["https://...jpg"]
    }
  ]
}
```

`cover` 来自 vivo 列表接口（服务端生成的缩略封面，带宽高，适合瀑布流布局免加载图片）；`images` 是详情接口的原图列表。

## 图片双地址：`images` 与 `imagesBak`

每张图有两个地址，一一对应（下标相同）：

- **`images[i]`**：vivo 源站原图 —— 直连最快（国内实测 100–700ms）
- **`imagesBak[i]`**：本仓库的备份文件，经 jsDelivr 分发 —— 速度稍慢，但 **vivo 链接失效/相册删除后依然可用**

推荐下游这样消费：优先请求 `images[i]`，失败（404/超时）时回退 `imagesBak[i]`。前端示例：

```js
function imgSrc(post, i) {
  return post.images[i] || post.imagesBak[i];
}
// <img> 的 onerror 回退:
// <img src={img.src} onerror={e => { e.target.src = post.imagesBak[i]; }} />
```

备份文件在 `data/images/<postId>/<序号>.<扩展名>`，由 Actions 每次同步时自动增量下载。

## 项目结构

```
vivojson/
├── .github/workflows/sync.yml   # Actions 定时同步（cron 在此修改）
├── src/sync.mjs                 # �一的抓取/组装脚本（零依赖）
├── data/
│   ├── photos.json              # 对外公开的主产物，其它项目读这个
│   ├── .cache.json              # 增量缓存（已抓帖子的完整数据），勿手改
│   └── images/<postId>/N.webp   # 图片本地备份，N 从 1 起，与 images 下标对应
└── README.md
```

## 改造指南（后期改这里就行）

| 想做什么 | 改哪里 |
|---------|--------|
| 调整同步频率 | `sync.yml` 里的 `cron`（默认每 6 小时） |
| 换备份 CDN 域名（jsDelivr 主域/镜像变化时） | `sync.mjs` 顶部的 `BAK_CDN` 常量 |
| 调整抓取/备份并发数 | `sync.mjs` 中 `pool(..., 8/4, ...)` 的第二个参数（vivo 限流就调小） |
| 增减 JSON 字段 | `sync.mjs` 的 `slimPost()`（注意 `imagesBak` 与 `images` 必须一一对应） |
| 换输出路径 | `node src/sync.mjs <路径>` 的命令行参数（workflow 里也要同步改） |

两条设计底线，改造时请保持：

1. **`photos.json` 数据只增不减**：列表翻页失败或帖源消失时从 `.cache.json` 补回，宁可多留也不静默丢数据
2. **`images[i]` 与 `imagesBak[i]` 下标一一对应**：下游的双地址回退逻辑依赖这一点

## 使用

1. 在仓库 Settings → Secrets 添加 `VIVO_USER_ID`（vivo 相册分享链接里的用户 ID）
2. 手动跑一次 Actions 验证，之后就会自动同步

## 本地调试

```bash
VIVO_USER_ID=你的id node src/sync.mjs
```

零依赖，Node 18+ 即可。
