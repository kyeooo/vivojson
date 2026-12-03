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
2. 脚本抓取 vivo 相册分享接口，拉全量帖子 + 每个帖子的详情（图片列表）
3. 生成 `data/photos.json`，有变化就自动提交回仓库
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

## 使用

1. 在仓库 Settings → Secrets 添加 `VIVO_USER_ID`（vivo 相册分享链接里的用户 ID）
2. 手动跑一次 Actions 验证，之后就会自动同步

## 本地调试

```bash
VIVO_USER_ID=你的id node src/sync.mjs
```

零依赖，Node 18+ 即可。
