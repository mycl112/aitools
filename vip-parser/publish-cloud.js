// 云端入口（GitHub Actions 执行）：采集多源接口 → 用 headless Chrome 真机检测 → 写出 vip-player/lines.json
// 与 publish.js 的区别：不调用 GitHub API 推送（Actions 里由 git commit/push 完成），只生成本地文件。
const fs = require('fs');
const path = require('path');
const { collectFromSources } = require('./collector');
const { detectAll } = require('./detector');

const VIDEO_URL = process.env.TEST_VIDEO || 'https://v.qq.com/x/cover/mzc002000tqsinr/y4103rgwuyw.html';
const CANDIDATES = parseInt(process.env.CANDIDATES || '30', 10);
// Actions 里从仓库根运行并设 LINES_OUT=vip-player/lines.json；本机直接跑用脚本同级默认路径
const OUT = process.env.LINES_OUT || path.join(__dirname, 'vip-player', 'lines.json');

async function main() {
  const started = new Date();
  console.log('[' + started.toISOString() + '] 云端采集开始，测试视频：' + VIDEO_URL);
  const collected = await collectFromSources({ max: CANDIDATES });
  console.log('采集：去重 ' + collected.total + ' 条，取前 ' + collected.lines.length + ' 条；错误：' + (collected.errors.join('; ') || '无'));

  // 已知广告/诱导站：直接从候选中剔除，不进入检测也不上线。
  const KNOWN_AD_HOST = /(?:^ad\.|ads?[0-9-]*\.|nmjsjs|jisuts|jisuzyv|jisu|666|888|bet|casino|lottery|porn|xxx|adult|apk|download|promo|landing|jump|goto|cpa|yunpan|pan\.baidu|tinyurl|suo\.im|hm\.baidu)/i;
  const clean = collected.lines.filter(l => {
    let h = ''; try { h = new URL(l.api).host; } catch (e) {}
    const bad = KNOWN_AD_HOST.test(h);
    if (bad) console.log('剔除广告域名候选：' + l.name + ' ' + h);
    return !bad;
  });

  const results = await detectAll(clean, VIDEO_URL, 12000);
  const ok = results.filter(r => r.status === 'ok');
  const partial = results.filter(r => r.status === 'partial');
  const ads = results.filter(r => r.status === 'ad');
  console.log('检测：可用 ' + ok.length + '，疑似 ' + partial.length + '，含广告已剔除 ' + ads.length + '，不可用 ' + (results.length - ok.length - partial.length - ads.length));

  // 可用/疑似写进配置，按 ok→partial、命中频次排序；不可用的只进诊断明细
  const order = { ok: 0, partial: 1 };
  const good = [...ok, ...partial].sort((a, b) => (order[a.status] - order[b.status]) ||
    ((clean.find(l => l.id === b.id) || {}).hits || 0) - ((clean.find(l => l.id === a.id) || {}).hits || 0));

  const data = {
    updatedAt: new Date().toISOString(),
    videoUrl: VIDEO_URL,
    runner: 'github-actions',
    sources: collected.sources,
    totalCollected: collected.total,
    lines: good.map(r => ({
      id: r.id, name: r.name, api: r.api, status: r.status,
      label: r.label, detail: r.detail,
      hits: (clean.find(l => l.id === r.id) || {}).hits || 1,
    })),
    diagnostics: results.map(r => ({ id: r.id, name: r.name, api: r.api, status: r.status, detail: r.detail })),
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  // 若本次一条都没测出可用（云端访问国内接口常受限），保留上一次的 lines，避免前端变空。
  // 诊断信息仍更新，方便观察云端检测是否可靠。
  if (!good.length && fs.existsSync(OUT)) {
    try {
      const prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
      if (prev.lines && prev.lines.length) {
        data.lines = prev.lines;
        console.log('本次云端未测出可用线路，保留上一次的 ' + prev.lines.length + ' 条线路');
      }
    } catch (e) {}
  }
  fs.writeFileSync(OUT, JSON.stringify(data, null, 2));
  console.log('已写出 ' + OUT + '（可用线路 ' + data.lines.length + ' 条）');
  if (!good.length) console.log('::warning::本次云端未检测到可用线路，已保留历史数据；建议查看 diagnostics');
}
main().catch(e => { console.error('云端发布失败：', e.stack || e.message); process.exit(1); });
