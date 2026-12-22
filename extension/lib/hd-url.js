const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)(?:[?#]|$)/i;
const SVG_RE = /\.svg(?:[?#]|$)/i;

function isSupportedHttpImageUrl(value) {
  if (!value || typeof value !== "string") return false;
  if (!/^https?:\/\//i.test(value)) return false;
  if (SVG_RE.test(value)) return false;
  return true;
}

/**
 * Generates ordered higher-resolution candidate URLs for a given image URL.
 * Always keeps the original URL as the final guaranteed fallback.
 */
export function buildHdCandidates(rawUrl, extraCandidates = []) {
  const ordered = [];
  const seen = new Set();

  function add(candidate) {
    if (!isSupportedHttpImageUrl(candidate)) return;
    if (seen.has(candidate)) return;
    seen.add(candidate);
    ordered.push(candidate);
  }

  // 1. Site & CDN URL-level upgrades for the primary URL and any DOM-discovered candidates.
  const inputs = [];
  if (Array.isArray(extraCandidates)) {
    for (const item of extraCandidates) {
      if (isSupportedHttpImageUrl(item) && !inputs.includes(item)) {
        inputs.push(item);
      }
    }
  }
  if (isSupportedHttpImageUrl(rawUrl) && !inputs.includes(rawUrl)) {
    inputs.push(rawUrl);
  }

  for (const input of inputs) {
    for (const upgraded of upgradeUrlByPattern(input)) {
      add(upgraded);
    }
    // DOM-provided extras (like <a href="...full.jpg">, data-original, <picture> max srcset)
    // should be tried BEFORE the fallback rawUrl.
    if (input !== rawUrl) {
      add(input);
    }
  }

  // 2. Always keep rawUrl last as the guaranteed fallback.
  add(rawUrl);
  return ordered;
}

function upgradeUrlByPattern(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return [];
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;
  const out = [];

  // Next.js Image Optimization proxy: /_next/image?url=...&w=...
  if (pathname === "/_next/image" && parsed.searchParams.has("url")) {
    const inner = parsed.searchParams.get("url") || "";
    try {
      const resolved = new URL(inner, parsed.origin).href;
      if (isSupportedHttpImageUrl(resolved)) {
        out.push(...upgradeUrlByPattern(resolved), resolved);
      }
    } catch {
      // Ignore malformed proxy target.
    }
  }

  // Pinterest: i.pinimg.com/{236x|474x|564x|736x|1200x}/... -> /originals/...
  if (host === "i.pinimg.com" || host.endsWith(".pinimg.com")) {
    const match = pathname.match(/^\/(\d+x(?:_\w+)?|originals)\/(.+)$/i);
    if (match && match[1].toLowerCase() !== "originals") {
      const tail = match[2];
      const baseOriginals = `${parsed.origin}/originals/${tail}`;
      out.push(baseOriginals);
      // Pinterest sometimes converts PNG/WebP originals to .jpg for thumbnails.
      if (/\.jpe?g$/i.test(tail)) {
        out.push(`${parsed.origin}/originals/${tail.replace(/\.jpe?g$/i, ".png")}`);
        out.push(`${parsed.origin}/originals/${tail.replace(/\.jpe?g$/i, ".webp")}`);
      } else if (/\.webp$/i.test(tail)) {
        out.push(`${parsed.origin}/originals/${tail.replace(/\.webp$/i, ".jpg")}`);
        out.push(`${parsed.origin}/originals/${tail.replace(/\.webp$/i, ".png")}`);
      }
      if (!/^1200x/i.test(match[1])) {
        out.push(`${parsed.origin}/1200x/${tail}`);
      }
      if (!/^(?:736x|1200x)/i.test(match[1])) {
        out.push(`${parsed.origin}/736x/${tail}`);
      }
    }
  }

  // Twitter / X: pbs.twimg.com/media/... -> name=orig
  if (host === "pbs.twimg.com" && pathname.startsWith("/media/")) {
    const origUrl = new URL(parsed.href);
    const currentName = origUrl.searchParams.get("name");
    if (currentName !== "orig") {
      if (origUrl.pathname.includes(":")) {
        origUrl.pathname = origUrl.pathname.replace(/:[^/]+$/, "");
      }
      origUrl.searchParams.set("name", "orig");
      out.push(origUrl.href);
      if (currentName !== "large") {
        const largeUrl = new URL(origUrl.href);
        largeUrl.searchParams.set("name", "large");
        out.push(largeUrl.href);
      }
    }
  }

  // Unsplash: images.unsplash.com -> remove downscale/crop query params
  if (host === "images.unsplash.com") {
    const resizeKeys = ["w", "h", "fit", "crop", "dpr", "q", "fm", "auto"];
    if (resizeKeys.some((k) => parsed.searchParams.has(k))) {
      const full = new URL(parsed.href);
      for (const k of resizeKeys) full.searchParams.delete(k);
      out.push(full.href);
    }
  }

  // Weibo: wx*.sinaimg.cn / tvax*.sinaimg.cn -> /large/
  if (/(?:^|\.)sinaimg\.cn$/i.test(host)) {
    const upgraded = pathname.replace(
      /^\/(?:thumb\d+|orj\d+|mw\d+|bmiddle|small|square|wap\d+)\//i,
      "/large/",
    );
    if (upgraded !== pathname) {
      out.push(`${parsed.origin}${upgraded}`);
    }
  }

  // Xiaohongshu CDN: strip !nd_dft_* or imageView2 suffix
  if (/(?:^|\.)(?:xhscdn\.com|xiaohongshu\.com)$/i.test(host)) {
    const strippedPath = pathname.replace(/![^/]+$/, "");
    if (strippedPath !== pathname || parsed.search) {
      out.push(`${parsed.origin}${strippedPath}`);
    }
  }

  // Wikimedia Commons thumbnails -> original image
  if (host === "upload.wikimedia.org" && pathname.includes("/thumb/")) {
    const wikiMatch = pathname.match(/^(\/wikipedia\/[^/]+)\/thumb\/(.+?)\/[^/]+$/);
    if (wikiMatch && !SVG_RE.test(wikiMatch[2])) {
      out.push(`${parsed.origin}${wikiMatch[1]}/${wikiMatch[2]}`);
    }
  }

  // Reddit preview -> i.redd.it original
  if (host === "preview.redd.it") {
    const cleanPath = pathname.replace(/^\/[^-]+-/, "/");
    if (IMAGE_EXT_RE.test(pathname)) {
      out.push(`https://i.redd.it${pathname}`);
      if (cleanPath !== pathname) {
        out.push(`https://i.redd.it${cleanPath}`);
      }
    }
  }

  // Dribbble CDN -> remove resize/compress params
  if (host === "cdn.dribbble.com" && parsed.search) {
    out.push(`${parsed.origin}${pathname}`);
  }

  // Behance project modules -> /source/ -> /fs/
  if (host === "mir-s3-cdn-cf.behance.net" && pathname.includes("/project_modules/")) {
    const modMatch = pathname.match(/^(\/project_modules\/)([^/]+)(\/.+)$/);
    if (modMatch && modMatch[2] !== "source") {
      out.push(`${parsed.origin}${modMatch[1]}source${modMatch[3]}`);
      if (modMatch[2] !== "fs") {
        out.push(`${parsed.origin}${modMatch[1]}fs${modMatch[3]}`);
      }
    }
  }

  // ArtStation -> /4k/ -> /large/
  if (/^cdn[ab]?\.artstation\.com$/i.test(host)) {
    const artMatch = pathname.match(/^(.+\/)(small|medium|large)(\/[^/]+)$/);
    if (artMatch) {
      out.push(`${parsed.origin}${artMatch[1]}4k${artMatch[3]}`);
      if (artMatch[2] !== "large") {
        out.push(`${parsed.origin}${artMatch[1]}large${artMatch[3]}`);
      }
    }
  }

  // Bilibili CDN: strip @... resize suffix
  if (/^i\d+\.hdslb\.com$/i.test(host) && pathname.includes("@")) {
    const cleanPath = pathname.replace(/@[^/]+$/, "");
    if (cleanPath && cleanPath !== pathname) {
      out.push(`${parsed.origin}${cleanPath}`);
    }
  }

  // Huaban (花瓣): strip _fw658 / _fw236 / _sq236 / _fw1200webp resize suffix
  if (/(?:^|\.)(?:huaban\.com|huabanimg\.com)$/i.test(host)) {
    const cleaned = pathname.replace(/_(?:fw|sq)\d+(?:webp)?$/i, "");
    if (cleaned !== pathname) {
      out.push(`${parsed.origin}${cleaned}`);
    }
  }

  // Zcool (站酷): strip @... resize suffix
  if (/(?:^|\.)zcool\.cn$/i.test(host) && pathname.includes("@")) {
    const cleaned = pathname.replace(/@[^/]+$/, "");
    if (cleaned && cleaned !== pathname) {
      out.push(`${parsed.origin}${cleaned}`);
    }
  }

  // Zhihu (知乎): upgrade _720w / _b / _l / _hd -> _r original
  if (/(?:^|\.)zhimg\.com$/i.test(host)) {
    const zhMatch = pathname.match(/^(.+?)(?:_\d+w|_[bl]|_hd)(\.(?:jpe?g|png|webp|gif))$/i);
    if (zhMatch) {
      out.push(`${parsed.origin}${zhMatch[1]}_r${zhMatch[2]}`);
      out.push(`${parsed.origin}${zhMatch[1]}${zhMatch[2]}`);
    }
  }

  // Douban (豆瓣): /view/photo/m|s|sqxs/public/... -> /l/public/...
  if (/(?:^|\.)doubanio\.com$/i.test(host)) {
    const dbMatch = pathname.match(/^(\/view\/[^/]+\/)(?:s|m|sqxs|small|median)(\/public\/.+)$/i);
    if (dbMatch) {
      out.push(`${parsed.origin}${dbMatch[1]}raw${dbMatch[2]}`);
      out.push(`${parsed.origin}${dbMatch[1]}l${dbMatch[2]}`);
    }
  }

  // Lofter: strip ?imageView&... query params
  if (/(?:^|\.)lf127\.net$/i.test(host) && parsed.search.includes("imageView")) {
    out.push(`${parsed.origin}${pathname}`);
  }

  // Pexels: strip ?auto=compress&cs=tinysrgb&w=...
  if (host === "images.pexels.com" && parsed.search) {
    out.push(`${parsed.origin}${pathname}`);
  }

  // Medium: /v2/resize:fit:700/format:webp/... -> /v2/...
  if (host === "miro.medium.com") {
    const medMatch = pathname.match(/^(\/v2\/)(?:(?:resize|format|da|fit):[^/]+\/)+(.+)$/i);
    if (medMatch) {
      out.push(`${parsed.origin}${medMatch[1]}${medMatch[2]}`);
    }
  }

  // Discord media proxy -> cdn.discordapp.com original without width/height
  if (host === "media.discordapp.net" && pathname.startsWith("/attachments/")) {
    const full = new URL(`https://cdn.discordapp.com${pathname}${parsed.search}`);
    full.searchParams.delete("width");
    full.searchParams.delete("height");
    full.searchParams.delete("format");
    out.push(full.href);
  }

  // Generic Aliyun OSS / Tencent COS / Qiniu resize params
  const ossParams = ["x-oss-process", "imageView2", "imageMogr2", "image_process"];
  if (
    ossParams.some(
      (key) => parsed.searchParams.has(key) || parsed.search.includes(key),
    )
  ) {
    const clean = new URL(parsed.href);
    for (const key of ossParams) clean.searchParams.delete(key);
    if (clean.search === `?${ossParams[1]}` || /^\?(?:imageView2|imageMogr2)\b/.test(parsed.search)) {
      clean.search = "";
    }
    if (clean.href !== parsed.href) {
      out.push(clean.href);
    }
  }

  // WordPress sized thumbnails: /photo-300x200.jpg -> /photo.jpg
  if (/-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|webp|gif))$/i.test(pathname)) {
    const stripped = pathname.replace(
      /-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|webp|gif))$/i,
      "$1",
    );
    out.push(`${parsed.origin}${stripped}`);
  }

  // Shopify CDN: strip _600x / _large / ?width=...
  if (host === "cdn.shopify.com" || pathname.includes("/cdn/shop/")) {
    const shopifyUrl = new URL(parsed.href);
    const cleanedPath = shopifyUrl.pathname.replace(
      /_(?:pico|icon|thumb|small|compact|medium|large|grande|\d*x\d*)(?:_crop_[a-z]+)?(\.(?:jpe?g|png|webp|gif))$/i,
      "$1",
    );
    let changed = false;
    if (cleanedPath !== shopifyUrl.pathname) {
      shopifyUrl.pathname = cleanedPath;
      changed = true;
    }
    for (const key of ["width", "height", "crop"]) {
      if (shopifyUrl.searchParams.has(key)) {
        shopifyUrl.searchParams.delete(key);
        changed = true;
      }
    }
    if (changed) out.push(shopifyUrl.href);
  }

  return out;
}

export function isLikelyImageLink(href) {
  return isSupportedHttpImageUrl(href) && IMAGE_EXT_RE.test(href);
}
