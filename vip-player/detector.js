// 用真实 Chrome 逐条验证解析线路是否可用（JS 反爬需要执行页面脚本）。
// puppeteer-core 优先用项目本地，其次回退到 DSH 自带的副本，开箱即用无需额外安装。
let puppeteer;
try {
  puppeteer = require('puppeteer-core');
} catch (e) {
  const path = require('path');
  const os = require('os');
  const fallback = path.join(os.homedir(), '.dsh/profiles/desktop/node_modules/puppeteer-core');
  try { puppeteer = require(fallback); }
  catch (e2) { throw new Error('未找到 puppeteer-core，请在项目目录执行 npm install'); }
}

// 本机 macOS + GitHub Actions ubuntu runner（预装 google-chrome）都可运行
const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

function findChrome() {
  const fs = require('fs');
  for (const p of CHROME) { try { if (fs.existsSync(p)) return p; } catch (e) {} }
  return null;
}

function playerUrl(line, videoUrl) {
  return line.api + encodeURIComponent(videoUrl) + '&autoplay=1';
}

// 广告域名黑名单（硬判据）：命中即判定为广告线路并剔除（比页面文字可靠）。
// 实测 jx.yparse 请求了 ad.nmjsjs.com、p.jisuts.com:999 等广告域名。
const AD_HOST = /(?:^ad\.|ads?[0-9-]*\.|nmjsjs|jisuts|jisuzyv|jisuts|666|888|bet|casino|lottery|porn|xxx|adult|apk|download|promo|landing|jump|goto|cpa|yunpan|pan\.baidu|tinyurl|suo\.im)/i;

// 判断一条线路能否真正播放。返回 { status, label, detail }
// status: ok=实测可用 / partial=疑似可用 / ad=含广告已剔除 / fail=不可用
async function testLine(browser, line, videoUrl, timeoutMs) {
  const url = playerUrl(line, videoUrl);
  const page = await browser.newPage();
  let media = [];
  try {
    await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    await page.setViewport({ width: 1280, height: 720 });
    const adDomains = new Set();
    page.on('request', r => {
      const u = r.url();
      try {
        const h = new URL(u).host;
        if (AD_HOST.test(h)) adDomains.add(h);
      } catch (e) {}
      if (/\.m3u8|\.mp4|\.flv|m3u8\?|mp4\?|parse_video|resolve\.php|\/api\/title|jiexi\.php|omts\.tc\.qq\.com/i.test(u)) {
        media.push(u);
      }
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await new Promise(r => setTimeout(r, timeoutMs));

    async function scan(target) {
      return await target.evaluate(() => {
        const found = [];
        const walk = doc => {
          doc.querySelectorAll('video').forEach(v => found.push({
            src: (v.currentSrc || v.src || '').slice(0, 200),
            readyState: v.readyState,
            networkState: v.networkState,
            paused: v.paused,
            error: v.error ? (v.error.code + ':' + v.error.message) : null,
            duration: v.duration,
            w: v.videoWidth, h: v.videoHeight,
          }));
          doc.querySelectorAll('iframe').forEach(f => { try { if (f.contentDocument) walk(f.contentDocument); } catch (e) {} });
        };
        walk(document);
        const bodyText = (document.body && document.body.innerText || '').replace(/\s+/g, ' ');
        // 广告/诱导关键词（排除「无广告 / 没有广告」这类反向表述）
        const AD_WORDS = ['广告','推广','赞助','点击下载','下载APP','下载安装','关注公众号','扫码','长按识别',
          '领取福利','免费领取','博彩','彩票','赌博','色情','加群','QQ群','微信群','邀请码','返利','刷单',
          '兼职赚钱','充值返利','邀请好友','福利'];
        const adHits = AD_WORDS.filter(w => bodyText.includes(w) && !bodyText.includes('无'+w) && !bodyText.includes('没有'+w));
        // 浮层广告：fixed 定位、z-index 高、面积大（正常播放器控件一般不满足面积阈值）
        let popups = 0;
        document.querySelectorAll('body *').forEach(el => {
          try {
            const s = getComputedStyle(el);
            if (s.position === 'fixed' && parseInt(s.zIndex || 0) > 100) {
              const r = el.getBoundingClientRect();
              if (r.width > 300 && r.height > 200) popups++;
            }
          } catch (e) {}
        });
        return { vids: found, text: bodyText.slice(0, 300), adHits, popups,
          title: document.title, href: location.href };
      }).catch(() => ({ vids: [], text: '', adHits: [], popups: 0, title: '', href: '' }));
    }

    // 收集主页面 + 所有可访问子 frame 的信号；播放判定取有 video 的那一帧，广告信号合并全部。
    const scans = [await scan(page)];
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      try { scans.push(await scan(f)); } catch (e) {}
    }
    const r = scans.find(s => s.vids.length) || scans[0];
    const adHits = [...new Set(scans.flatMap(s => s.adHits || []))];
    const popups = scans.reduce((n, s) => n + (s.popups || 0), 0);

    const realStream = media.find(u => /omts\.tc\.qq\.com|\.m3u8|\.mp4|svp_|\.flv/i.test(u));
    const playing = r.vids.find(v => v.readyState >= 3 && !v.paused && v.error === null) ||
                    r.vids.find(v => v.readyState >= 2 && v.error === null);

    // —— 广告线路剔除 ——
    let hostOf = s => { try { return new URL(s).host; } catch (e) { return ''; } };
    const apiHost = hostOf(line.api);
    const endHost = hostOf(r.href || url);
    const jumpedToAd = endHost && apiHost && endHost !== apiHost && AD_HOST.test(endHost);
    const adReq = [...adDomains];
    if (adReq.length || jumpedToAd || adHits.length >= 2 || (popups >= 2 && adHits.length >= 1)) {
      return {
        status: 'ad', label: '含广告',
        detail: '含广告已剔除：' + (adReq.length ? '广告域名 ' + adReq.slice(0, 3).join('/') :
          (adHits.slice(0, 4).join('/') || (jumpedToAd ? '跳转广告域名 ' + endHost : '大面积弹窗浮层'))),
        stream: realStream ? realStream.slice(0, 180) : '',
      };
    }

    // —— 可用性判定（收紧：必须有明确时长，避免把试看碎片/视频壳当成可用）——
    if (playing && playing.duration > 0 && (realStream || playing.w > 0)) {
      return {
        status: 'ok', label: '可用',
        detail: `识别成功${playing.w ? ' ' + playing.w + 'x' + playing.h : ''}${playing.duration > 0 ? ' · ' + Math.round(playing.duration) + '秒' : ''}`,
        stream: realStream ? realStream.slice(0, 180) : (playing.src || ''),
      };
    }
    if (r.vids.length || realStream) {
      return { status: 'partial', label: '疑似可用', detail: '拿到视频元素/流地址但未确认完整播放，请在播放器内确认', stream: realStream ? realStream.slice(0,180) : '' };
    }
    const failHint = /未提供视频地址|无法解析|解析失败|系统错误|just a moment|cloudflare|403/i.test(r.text)
      ? r.text.slice(0, 60) : '未能在页面中找到可播放视频';
    return { status: 'fail', label: '不可用', detail: failHint };
  } catch (e) {
    return { status: 'fail', label: '不可用', detail: String(e.message || e).slice(0, 80) };
  } finally {
    try { await page.close(); } catch (e) {}
  }
}

async function detectAll(lines, videoUrl, timeoutMs) {
  timeoutMs = timeoutMs || 12000;
  const chrome = findChrome();
  if (!chrome) throw new Error('未找到 Chrome 浏览器，无法执行自动检测');
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: 'new',
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled',
           '--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'],
    userDataDir: '/tmp/viphub-chrome-' + process.pid,
  });
  const out = [];
  try {
    for (const line of lines) {
      const res = await testLine(browser, line, videoUrl, timeoutMs);
      out.push({ id: line.id, name: line.name, api: line.api, url: playerUrl(line, videoUrl), ...res });
    }
  } finally {
    try { await browser.close(); } catch (e) {}
  }
  return out;
}

module.exports = { detectAll, playerUrl, findChrome };
