/* Run against a local static export. Only synthetic accounts and market data. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const base = process.env.FRONT_TEST_URL || 'http://127.0.0.1:8087';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw Error('Local fixture server required');
const output = process.env.TEST_ARTIFACT_DIR || '/tmp/stock-pulse-browser';
fs.mkdirSync(output, { recursive: true });
const date = '2026-12-18';
const dates = ['2026-12-16', '2026-12-17', date];
const status = { revision: 'pulse-fixture', latestDate: date, expectedDate: date, dates, stages: [], backfill: null };
const catalog = ['limits', 'senti', 'sectors', 'dragon'].map((k, i) => ({
  code: 'analysis:' + k,
  route: '/analysis/' + k,
  name: ['涨停复盘', '市场情绪', '板块分析', '龙虎榜'][i],
  group: '分析',
}));
const user = {
  id: 1,
  username: 'fixture',
  nickname: '测试账户',
  roles: [],
  permissions: catalog.map((r) => r.code),
  catalog,
};
const stock = (tsCode, name, limit, firstTime, openTimes, limitTimes) => ({
  tsCode,
  name,
  limit,
  firstTime,
  lastTime: openTimes ? '14:30:00' : firstTime,
  openTimes,
  limitTimes,
  close: '11',
  pctChg: limit === 'U' ? '10' : limit === 'Z' ? '6' : '-10',
  fdAmount: '150000000',
  amount: '700000000',
  totalMv: '3000000000',
  floatMv: '2000000000',
  industry: '通信设备',
  industries: [{ name: '通信设备', type: 'I', code: '881001.TI' }],
  topics: [{ name: '算力', type: 'N', code: '885001.TI' }],
});
const items = [
  stock('000001.SZ', '样本甲', 'U', '09:25:00', 0, 2),
  stock('000002.SZ', '样本乙', 'U', '10:20:00', 2, 1),
  stock('000003.SZ', '样本丙', 'Z', '09:33:00', 1, null),
  stock('000004.SZ', '样本丁', 'D', '09:38:00', 0, null),
];
const at = date + 'T06:31:00Z';
const pool = {
  date,
  ready: true,
  at,
  active: true,
  failed: [],
  items,
  changes: { '885001.TI': 2.32 },
  sectorDate: date,
};
const sources = ['hour', 'day', 'east', 'snow', 'tdx', 'cls'];
const lists = Object.fromEntries(sources.map((k) => [k, items.map((r) => r.tsCode)]));
const prev = Object.fromEntries(sources.map((k) => [k, [...lists[k]].reverse()]));
const feeds = sources.map((key) => ({
  key,
  at,
  rows: items.map((s, i) => ({
    name: s.name,
    code: s.tsCode,
    rank: i + 1,
    pct: Number(s.pctChg),
    heat: 2048 - i * 100,
    tags: ['算力'],
  })),
}));
feeds.push({
  key: 'concept',
  at,
  rows: [{ code: '885001.TI', rank: 1, name: '算力', pct: 2.32, heat: 1280, label: '连续上榜' }],
});
const review = dates.map((d, i) => ({
  date: d,
  next: dates[i + 1] || null,
  slot: 1360,
  lists,
  eod: { '000001.SZ': 1 },
  close: { '000001.SZ': 11 + i },
  outcomes: i === 2 ? {} : { '000001.SZ': { high: true, pct: 10, up: true } },
}));
const responses = {
  status,
  'sector-options': { items: [] },
  'live-limits': pool,
  'limit-board': pool,
  'dragon-list': { codes: ['000001.SZ'] },
  'live-boards': { at, items: [{ name: '云计算', code: 'BK1000', pct: 2.5 }] },
  heat: { date, today: date, slot: 870, active: false, failed: [], feeds, past: { 5: prev } },
  'heat-review': review,
  'heat-trend': review.map((r) => ({ date: r.date, close: r.close['000001.SZ'], ranks: { day: 1, eod: 1 } })),
};

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.TEST_CHROMIUM_PATH });
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === new URL(base).origin ? route.continue() : route.abort(),
    );
    await context.route('**/api/**', (route) => {
      const url = new URL(route.request().url());
      requests.push(url.pathname);
      const data =
        {
          '/api/auth/access': { user, trial: null },
          '/api/auth/csrf': { csrfToken: 'fixture' },
          '/api/feedback/unread': { unread: false },
          '/api/basic/trade-cal/list': dates.map((calDate) => ({ calDate, isOpen: 1 })),
        }[url.pathname] ||
        responses[url.pathname.split('/').pop()] ||
        {};
      return route.fulfill({ json: { code: 0, data } });
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const radio = (name) => page.getByText(name, { exact: true }).first().click();
    const download = async () => {
      const event = page.waitForEvent('download');
      await button('导出 CSV').click();
      return fs.readFileSync(await (await event).path(), 'utf8');
    };
    await page.goto(base + '/analysis/limits/?mode=live&scope=all', { waitUntil: 'networkidle' });
    await page.locator('.pulse-card').first().waitFor();
    assert.equal(await page.locator('.pulse-card').count(), 8);
    assert.equal(requests.filter((x) => x.endsWith('/live-boards')).length, 0);
    await page.screenshot({ path: output + '/limits.png' });
    await page.locator('.pulse-card').nth(1).hover();
    await page.locator('.pulse-panel:visible').getByText('样本丙', { exact: false }).waitFor();
    await button('仅看一字板').click();
    await page.getByText('股票列表（1）').waitFor();
    const csv = await download();
    assert.ok(csv.includes('样本甲') && !csv.includes('样本乙'));
    await button('仅看回封').click();
    await page.locator('.limits-results').getByText('样本乙').first().waitFor();
    await button('东财板块').first().hover();
    await page.getByText('云计算').first().waitFor();
    await button('暂停刷新').click();
    assert.equal(requests.filter((x) => x.endsWith('/live-limits')).length, 1);
    await button('炸板池').click();
    await page.locator('.limits-results').getByText('样本丙').first().waitFor();
    await page.getByRole('tab', { name: '涨停明细' }).click();
    await page.locator('.limits-results').getByText('样本甲').first().waitFor();
    await page.goto(base + '/analysis/senti/?view=heat', { waitUntil: 'networkidle' });
    const first = page.locator('td button.pulse-link').first();
    await first.waitFor();
    await page.screenshot({ path: output + '/heat.png' });
    await first.hover();
    await page.locator('.pulse-panel:visible').getByText('财联社热股', { exact: true }).click();
    await page.getByLabel('分榜', { exact: true }).first().waitFor({ state: 'attached' });
    await button('设置权重').click();
    await page.getByLabel('通达信人气权重').fill('30');
    await button('保存到本机').click();
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.pulse-sources summary').click();
    await page
      .getByText(/通达信人气.*权重 30/)
      .first()
      .waitFor();
    await radio('人气异动');
    await page.getByText('名次上升').first().waitFor();
    assert.ok((await download()).includes('样本甲'));
    await radio('概念热榜');
    await page.getByText('连续上榜').first().waitFor();
    await radio('多榜共振');
    await button('趋势').first().click();
    await page.getByText('样本甲 跨平台人气与股价').waitFor();
    await page.locator('.ant-modal canvas').first().waitFor();
    await page.locator('.ant-modal-close').click();
    await radio('次日复盘');
    await page.getByText('前 10').first().waitFor();
    await radio('同花顺日终');
    await page.setViewportSize({ width: 390, height: 844 });
    await radio('综合热度');
    await first.waitFor();
    await page.screenshot({ path: output + '/mobile.png' });
    assert.deepEqual(errors, []);
    console.log(
      'OK: live, history, board hover, filters, CSV, source jump, weights, movers, concepts, trends, review, mobile',
    );
  } catch (e) {
    console.log(errors, requests.slice(-15), (await page.locator('body').innerText()).slice(0, 600));
    await page.screenshot({ path: output + '/error.png' });
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
