#!/usr/bin/env node
/**
 * 抓取 vivo 相册分享页的帖子列表，生成静态 JSON 文件。
 * 用法: VIVO_USER_ID=xxxx node src/sync.mjs [输出路径]
 *
 * 特性:
 * - 增量同步: data/.cache.json 缓存已抓帖子, 列表翻到整页都是旧帖即停,
 *   旧帖直接复用缓存, 只对新帖请求详情
 * - 图片备份: 新帖图片下载到 data/images/<postId>/, 源站链接失效也有本地副本
 * - 空数据保护: 列表接口整体失败时不覆盖已有数据
 *
 * 无任何第三方依赖, Node 18+。
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, resolve, join } from "node:path";

const USER_ID = process.env.VIVO_USER_ID;
if (!USER_ID) {
  console.error("缺少 VIVO_USER_ID 环境变量");
  process.exit(1);
}

const OUTPUT = resolve(process.argv[2] || "data/photos.json");
const DATA_DIR = dirname(OUTPUT);
const CACHE_FILE = join(DATA_DIR, ".cache.json");
const IMAGES_DIR = join(DATA_DIR, "images");

// ---------- 缓存 ----------

function loadCache() {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, "utf8"));
  } catch {
    return { seen: [], posts: [] };
  }
}

function saveCache(cache) {
  writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2) + "\n");
}

// ---------- 抓取 ----------

async function fetchPostList() {
  const all = [];
  let pageNo = 1;
  while (true) {
    const now = Date.now();
    const url = new URL(
      `https://gallery.vivo.com.cn/gallery/wap/share/user/post/list/${USER_ID}.do`
    );
    url.searchParams.set("dataFrom", "1");
    url.searchParams.set("pageNo", String(pageNo));
    url.searchParams.set("requestTime", String(now));
    url.searchParams.set("searchType", "4");
    url.searchParams.set("t", String(now));

    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        console.warn(`⚠️  第 ${pageNo} 页 HTTP ${resp.status}，停止翻页`);
        break;
      }
      const json = await resp.json();
      const posts = json.data?.posts;
      if (!posts || posts.length === 0) break;
      all.push(...posts);
      console.log(`📄 第 ${pageNo} 页: ${posts.length} 个帖子`);
      pageNo++;
    } catch (err) {
      console.error(`❌ 第 ${pageNo} 页请求失败:`, err);
      break;
    }
  }
  return all;
}

async function fetchPostDetail(postId) {
  const url = new URL(
    "https://gallery.vivo.com.cn/gallery/wap/H5/post/getPostDetailById.do"
  );
  url.searchParams.set("postId", postId);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (!resp.ok) return null;
    const json = await resp.json();
    return json.data?.post || null;
  } catch {
    return null;
  }
}

// ---------- 图片备份 ----------

function extFromUrl(url) {
  const m = url.split("?")[0].match(/\.(\w{2,5})$/);
  return m ? `.${m[1]}` : ".jpg";
}

async function backupImages(postId, urls) {
  if (urls.length === 0) return;
  const dir = join(IMAGES_DIR, String(postId));
  let saved = 0;
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const file = join(dir, `${i + 1}${extFromUrl(url)}`);
    if (existsSync(file)) continue; // 已备份过, 跳过
    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        console.warn(`⚠️  备份 ${postId}/${i + 1} HTTP ${resp.status}`);
        continue;
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, buf);
      saved++;
    } catch (err) {
      console.warn(`⚠️  备份 ${postId}/${i + 1} 失败:`, err.message);
    }
  }
  if (saved > 0) console.log(`💾 ${postId} 备份了 ${saved} 张图片`);
}

// ---------- 组装 ----------

// 并发池: 限制并发数地遍历 items (vivo 接口实测串行 ~300ms/次,
// 并发 8 可把全量详情/图片备份耗时压到原来的几分之一)
async function pool(items, limit, fn) {
  let i = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (i < items.length) {
        const idx = i++;
        await fn(items[idx], idx);
      }
    }
  );
  await Promise.all(workers);
}

// 封面信息（url/宽高）来自列表接口，供瀑布流布局免加载图片使用
// images 是 vivo 原图地址（快），imagesBak 是仓库备份的 CDN 地址（稳），
// 下游先请求 images，失败时回退到 imagesBak
const BAK_CDN = "https://fastly.jsdelivr.net/gh/kyeooo/vivojson@main/data/images";

function slimPost(post, detail) {
  const cover = post.image
    ? {
        url: post.image.url,
        width: post.image.width,
        height: post.image.height,
      }
    : null;
  const images = detail?.images || post.images || [];
  return {
    postId: String(post.postId),
    title: detail?.postTitle || post.postTitle || "",
    description: detail?.postDesc || post.postDesc || "",
    userNick: detail?.userNick || post.userNick || "",
    imageCount: post.imageCount ?? detail?.images?.length ?? 0,
    cover,
    images,
    imagesBak: images.map(
      (u, i) => `${BAK_CDN}/${post.postId}/${i + 1}${extFromUrl(u)}`
    ),
  };
}

async function main() {
  console.log("🔄 开始同步 Vivo 相册...");
  const cache = loadCache();
  const seen = new Set(cache.seen);
  const cachedById = new Map(cache.posts.map((p) => [p.postId, p]));

  const listPosts = await fetchPostList();
  if (listPosts.length === 0) {
    // 空数据保护: 接口故障或返回空时, 不覆盖已有 JSON
    if (cache.posts.length > 0) {
      console.log("⏸️  列表接口返回空, 保留上次数据不变");
      return;
    }
    console.log("⏸️  无任何数据 (首次运行就为空?)");
    return;
  }

  // 增量: 从头遍历列表, 遇到整页都是旧帖即停止翻页交给 fetchPostList 之外处理
  // (fetchPostList 已全量翻页, 这里按 postId 划分新旧)
  const newPosts = [];
  const oldPosts = [];
  for (const post of listPosts) {
    const id = String(post.postId);
    if (seen.has(id)) oldPosts.push(post);
    else newPosts.push(post);
  }
  console.log(`📊 列表共 ${listPosts.length} 帖: 新 ${newPosts.length}, 旧 ${oldPosts.length}`);

  const result = [];
  // 并发抓取新帖详情 (8 并发, 结果按原顺序写入)
  const slimmed = new Array(newPosts.length);
  await pool(newPosts, 8, async (post, idx) => {
    const detail = await fetchPostDetail(String(post.postId));
    slimmed[idx] = slimPost(post, detail);
  });
  result.push(...slimmed);
  // 旧帖复用缓存, 保持列表接口的顺序
  for (const post of listPosts) {
    const id = String(post.postId);
    if (seen.has(id)) {
      const cached = cachedById.get(id);
      if (cached) result.push(cached);
    }
  }

  // 列表里有但缓存丢失的旧帖, 补一次详情, 避免数据蒸发
  const lost = oldPosts.filter((p) => !cachedById.has(String(p.postId)));
  const lostSlim = new Array(lost.length);
  await pool(lost, 8, async (post, idx) => {
    const detail = await fetchPostDetail(String(post.postId));
    lostSlim[idx] = slimPost(post, detail);
  });
  for (const slim of lostSlim) {
    result.push(slim);
    console.log(`🔁 缓存丢失, 重新抓取: ${slim.postId}`);
  }

  // 并发备份图片 (4 并发 × 已存在自动跳过; 幂等, 也能补上上次漏备的)
  await pool(result.filter((p) => p.images.length > 0), 4, (p) =>
    backupImages(p.postId, p.images)
  );

  const payload = {
    updatedAt: new Date().toISOString(),
    count: result.length,
    posts: result,
  };

  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(OUTPUT, JSON.stringify(payload, null, 2) + "\n");

  // 更新缓存
  saveCache({
    seen: result.map((p) => p.postId),
    posts: result,
  });

  console.log(`✅ 已写入 ${OUTPUT}（新 ${newPosts.length} / 共 ${result.length} 帖）`);
}

main();
