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

// 判断一条线路能否真正播放。返回 { status, label, detail }
async function testLine(browser, line, videoUrl, timeoutMs) {
  const url = playerUrl(line, videoUrl);
  const page = await browser.newPage();
  let media = [];
  try {
    await page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    await page.setViewport({ width: 1280, height: 720 });
    page.on('request', r => {
      const u = r.url();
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
        return { vids: found, text: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300), title: document.title };
      }).catch(() => ({ vids: [], text: '', title: '' }));
    }

    let r = await scan(page);
    if (!r.vids.length) {
      for (const f of page.frames()) {
        if (f === page.mainFrame()) continue;
        try {
          const fr = await scan(f);
          if (fr.vids.length) { r = fr; break; }
        } catch (e) {}
      }
    }

    const realStream = media.find(u => /omts\.tc\.qq\.com|\.m3u8|\.mp4|svp_|\.flv/i.test(u));
    const playing = r.vids.find(v => v.readyState >= 3 && !v.paused && v.error === null) ||
                    r.vids.find(v => v.readyState >= 2 && v.error === null);

    if (playing && (realStream || (playing.w > 0 && playing.duration > 0))) {
      return {
        status: 'ok', label: '可用',
        detail: `识别成功${playing.w ? ' ' + playing.w + 'x' + playing.h : ''}${playing.duration > 0 ? ' · ' + Math.round(playing.duration) + '秒' : ''}`,
        stream: realStream ? realStream.slice(0, 180) : (playing.src || ''),
      };
    }
    if (r.vids.length || realStream) {
      return { status: 'partial', label: '疑似可用', detail: '拿到视频元素/流地址但未确认播放，请在播放器内确认', stream: realStream ? realStream.slice(0,180) : '' };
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
