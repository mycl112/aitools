// 从源工具页自动采集解析线路列表：抓取页面 -> 找 vip-cinema 脚本 -> 解析 apis 数组。
const SOURCE_PAGE = 'https://qdcto.com/pages/vip_video_player.html';

async function fetchText(url, timeoutMs) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs || 15000);
  try {
    const res = await fetch(url, { signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    return await res.text();
  } finally { clearTimeout(t); }
}

function slugFromUrl(url) {
  try {
    const h = new URL(url).hostname;
    const parts = h.split('.');
    return parts.length >= 2 ? parts[parts.length - 2] : h.replace(/\W/g, '');
  } catch (e) { return 'line' + Math.random().toString(36).slice(2, 6); }
}

async function collectLines() {
  const html = await fetchText(SOURCE_PAGE);
  // 找脚本里含 apis / jiexi / tv.php 的那个 js
  const scripts = [...html.matchAll(/<script[^>]*src=["']([^"']+)["']/gi)].map(m => m[1]);
  let jsUrl = null;
  for (const s of scripts) {
    const full = s.startsWith('http') ? s : new URL(s, SOURCE_PAGE).href;
    if (/vip|cinema|player|jx|parse/i.test(full)) { jsUrl = full; break; }
  }
  if (!jsUrl) throw new Error('未在源页面找到解析脚本');
  const js = await fetchText(jsUrl);
  // 解析形如 ['https://...?url=', '接口0 名称'] 的条目
  const pairs = [...js.matchAll(/\[\s*['"](https?:\/\/[^'"]+\?url=)['"]\s*,\s*['"]([^'"]+)['"]\s*\]/g)];
  const seen = new Set();
  const lines = [];
  for (const m of pairs) {
    const api = m[1];
    if (seen.has(api)) continue;
    seen.add(api);
    let name = m[2].replace(/^接口\d+\s*/, '').trim() || slugFromUrl(api) + '解析';
    lines.push({ id: slugFromUrl(api), name, api });
  }
  if (!lines.length) throw new Error('解析脚本里未找到可用的接口定义');
  return { lines, source: SOURCE_PAGE, script: jsUrl };
}

// ===== 多源采集：从多个公开接口清单抓取，按出现频次排序取候选 =====
const EXTRA_SOURCES = [
  'https://raw.githubusercontent.com/ZhuJD-China/FreeVideos/main/README.md',
  'https://raw.githubusercontent.com/huangguangda/free_vip_video/master/README.md',
  'https://raw.githubusercontent.com/Army121/json/main/vip%E8%A7%86%E9%A2%91%E8%A7%A3%E6%9E%90%E6%8E%A5%E5%8F%A3.txt',
  'https://raw.githubusercontent.com/ttt12334/video-analytic-interfaces/master/README.md',
];

function slugFromUrl(url) {
  try {
    const h = new URL(url).hostname.replace(/^www\./, '');
    const parts = h.split('.');
    return parts.length >= 2 ? parts[parts.length - 2] : h.replace(/\W/g, '');
  } catch (e) { return 'line' + Math.random().toString(36).slice(2, 6); }
}

// 从一段文本里抽出形如 https://host/path?url= 的接口，归一化去重（按 host+path）
function extractApis(text) {
  const out = [];
  const re = /https?:\/\/[^\s<>"'`|,，、]+?\?(?:url|v|jx)=/gi;
  const seen = new Set();
  let m;
  while ((m = re.exec(text)) !== null) {
    let api = m[0];
    // 去掉尾部残留标点
    api = api.replace(/[)\]}+.。；;]+$/, '');
    try {
      const u = new URL(api);
      const host = u.hostname.replace(/^www\./, '');
      if (!host.includes('.')) continue;
      const key = host + u.pathname;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ api, host, key });
    } catch (e) {}
  }
  return out;
}

// 多源采集：统计每条接口(key=host+path)在多少个不同来源出现，频次越高越可靠。
// 返回按频次降序的去重候选 [{id,name,api,host,hits}]
async function collectFromSources(opts) {
  opts = opts || {};
  const timeout = opts.timeout || 15000;
  const sources = [SOURCE_PAGE, ...EXTRA_SOURCES];
  const freq = new Map();   // key -> { api, host, hits, srcs:Set }
  const errors = [];

  // 主源 qdcto：解析脚本里的 apis 数组，带接口名
  const named = new Map();
  try {
    const base = await collectLines();
    for (const l of base.lines) {
      const u = new URL(l.api);
      const key = u.hostname.replace(/^www\./, '') + u.pathname;
      named.set(key, l.name);
      const e = freq.get(key) || { api: l.api, host: u.hostname.replace(/^www\./, ''), hits: 0, srcs: new Set() };
      e.hits += 2; e.srcs.add('qdcto'); freq.set(key, e); // 主源权重 2（刚验证过）
    }
  } catch (e) { errors.push('qdcto: ' + e.message); }

  for (const src of EXTRA_SOURCES) {
    try {
      const text = await fetchText(src, timeout);
      const apis = extractApis(text);
      for (const a of apis) {
        const e = freq.get(a.key) || { api: a.api, host: a.host, hits: 0, srcs: new Set() };
        e.hits += 1;
        e.srcs.add(src.split('/')[3] || src);
        freq.set(a.key, e);
      }
    } catch (e) { errors.push(src.split('/')[3] + ': ' + e.message); }
  }

  let items = [...freq.entries()].map(([key, e]) => ({
    id: slugFromUrl(e.api),
    name: named.get(key) || e.host.split('.')[0] + '解析',
    api: e.api,
    host: e.host,
    hits: e.hits,
  }));
  // 频次高的优先；同频次优先 https
  items.sort((a, b) => (b.hits - a.hits) || (b.api.startsWith('https') - a.api.startsWith('https')));

  const max = opts.max || 30;
  return { lines: items.slice(0, max), total: items.length, errors, sources: sources.length };
}

module.exports = { collectLines, collectFromSources, extractApis, SOURCE_PAGE };
