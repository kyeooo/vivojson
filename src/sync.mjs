#!/usr/bin/env node
/**
 * 抓取 vivo 相册分享页的帖子列表，生成静态 JSON 文件。
 * 用法: VIVO_USER_ID=xxxx node src/sync.mjs [输出路径]
 * 无任何第三方依赖。
 */
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const USER_ID = process.env.VIVO_USER_ID;
if (!USER_ID) {
  console.error("缺少 VIVO_USER_ID 环境变量");
  process.exit(1);
}

const OUTPUT = resolve(process.argv[2] || "data/photos.json");

// 详情字段保留哪些（与原 worker 保持一致，但不再入库）
// 封面信息（url/宽高）来自列表接口，供瀑布流布局免加载图片使用
function slimPost(post, detail) {
  const cover = post.image
    ? {
        url: post.image.url,
        width: post.image.width,
        height: post.image.height,
      }
    : null;
  return {
    postId: String(post.postId),
    title: detail?.postTitle || post.postTitle || "",
    description: detail?.postDesc || post.postDesc || "",
    userNick: detail?.userNick || post.userNick || "",
    imageCount: post.imageCount ?? detail?.images?.length ?? 0,
    cover,
    images: detail?.images || post.images || [],
  };
}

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
  console.log(`📊 共找到 ${all.length} 个帖子`);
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

async function main() {
  console.log("🔄 开始同步 Vivo 相册...");
  const posts = await fetchPostList();

  // 每个帖子拉一次详情拿完整图片列表；失败的退回列表接口里的数据
  const result = [];
  for (const post of posts) {
    const detail = await fetchPostDetail(String(post.postId));
    result.push(slimPost(post, detail));
  }

  const payload = {
    updatedAt: new Date().toISOString(),
    count: result.length,
    posts: result,
  };

  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, JSON.stringify(payload, null, 2) + "\n");
  console.log(`✅ 已写入 ${OUTPUT}（${result.length} 个帖子）`);
}

main();
