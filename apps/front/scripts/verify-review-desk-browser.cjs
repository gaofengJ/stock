/* End-to-end checks against the exported website, with isolated synthetic market and private data. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createDesk } = require('./fixtures/review-desk.cjs');
const base = process.env.FRONT_TEST_URL || 'http://127.0.0.1:8087';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname))
  throw Error('Local fixture server required');
const output = process.env.TEST_ARTIFACT_DIR || '/tmp/stock-review-desk';
fs.mkdirSync(output, { recursive: true });

async function verify(browser) {
  const context = await browser.newContext({
    viewport: { width: 1360, height: 840 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => localStorage.setItem('stock-theme', 'light'));
  const { respond, stock, state, date, notes, sourceDate, previous } = createDesk();
  let ordinary = false;
  let mismatch = false;
  await context.route('**/*', (r) =>
    new URL(r.request().url()).origin === new URL(base).origin ? r.continue() : r.abort(),
  );
  await context.route('**/api/**', async (route) => {
    const req = route.request();
    const response = await respond(req.url(), req.method(), req.postData() ? req.postDataJSON() : undefined, {
      mismatch,
      ordinary,
    });
    await route.fulfill({ json: response }).catch(() => {});
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const tab = (name) =>
    page
      .locator('.ant-segmented-item-label')
      .filter({ hasText: new RegExp('^' + name + '$') })
      .click();
  const load = () => page.goto(base + '/review/?date=' + date, { waitUntil: 'networkidle' });
  const screenshot = async (name) => page.screenshot({ path: output + '/' + name + '.png' });
  const judgment = page.locator('#note-marketJudgment');
  try {
    await load();
    await page.getByText(/前 5 日均量的 1.82 倍/).waitFor();
    assert.ok((await judgment.boundingBox()).y < 360);
    await screenshot('desk');
    await click('引用到市场判断');
    await click('引用到市场判断');
    assert.equal((await judgment.inputValue()).split('成交额').length, 2);
    await tab('指数');
    await click('引用上证指数');
    await tab('行业');
    await click('引用电子行业涨幅');
    assert.ok((await judgment.inputValue()).includes('+2.25%'));
    await tab('题材');
    await click('引用算力题材');
    assert.ok((await page.locator('#note-themes').inputValue()).includes('算力涨停 12 家'));
    await tab('成交额');
    await click('触发');
    await click('未触发');
    await page.getByText('已核对 1 / 1').waitFor();
    await click('沿用测试股份');
    const condition = page.getByRole('textbox', { name: '测试股份看图与计划' });
    assert.equal(await condition.inputValue(), previous.content.workspace.draft.notes[stock.tsCode]);
    await click('添加股票');
    const quick = page.getByRole('textbox', { name: '测试股份快速填写观察条件' });
    await quick.fill('PRIVATE_CONDITION');
    assert.equal(await condition.inputValue(), 'PRIVATE_CONDITION');
    await click('完成选股');
    await page.getByRole('textbox', { name: '测试股份风险核验记录' }).fill('PRIVATE_RISK');
    await click('生成快报');
    const canvas = page.getByRole('dialog').locator('canvas');
    await page.waitForFunction(() => document.querySelector('.brief-paper canvas')?.width === 1080);
    await page.waitForTimeout(400);
    await screenshot('desk-brief');
    await canvas.evaluate((node) => {
      const ctx = node.getContext('2d');
      const row = ctx.getImageData(0, node.height - 100, node.width, 100).data;
      if (!row.some((v, i) => i % 4 === 0 && v < 155)) throw Error('Footer missing from exported PNG');
    });
    await tab('深色');
    await page.getByRole('textbox', { name: '快报市场判断' }).fill('快报独立修改');
    await click('复制文字');
    await page.getByText('文字已复制').waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /快报独立修改/);
    assert.doesNotMatch(copied, /PRIVATE_|测试股份/);
    assert.doesNotMatch(await canvas.getAttribute('aria-label'), /PRIVATE_|测试股份/);
    const [png] = await Promise.all([page.waitForEvent('download'), click('下载长图')]);
    const bytes = fs.readFileSync(await png.path());
    assert.equal(bytes.readUInt32BE(16), 1080);
    assert.ok(bytes.readUInt32BE(20) > 800);
    assert.ok(bytes.length > 20000);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.ok((await judgment.inputValue()).startsWith(notes));
    await click('制作图文');
    await tab('公众号');
    await page.waitForTimeout(320);
    await screenshot('desk-article');
    const [article] = await Promise.all([page.waitForEvent('download'), click('下载图文 HTML')]);
    const html = fs.readFileSync(await article.path(), 'utf8');
    assert.match(html, /上涨家数回升/);
    assert.match(html, /font-size:16px/);
    assert.doesNotMatch(html, /PRIVATE_|测试股份|本文由 AI 生成/);
    await page.getByRole('checkbox', { name: '本次排版加入观察股票名和个人总结' }).check();
    await page.locator('.article-paper .notebook-article-preview').getByText('PRIVATE_REFLECTION').waitFor();
    await click('复制图文');
    await page.getByText(/已按公众号格式复制/).waitFor();
    assert.equal(state.submissions.length, 0);
    assert.equal(state.writes.length, 0);
    await click('返回当日记录');
    await click('保存复盘');
    await page.waitForFunction(() => document.querySelector('[aria-label="保存复盘"]')?.disabled);
    await page
      .getByText(/已保存到服务器/)
      .first()
      .waitFor();
    const saved = JSON.parse(state.writes.at(-1).content);
    assert.equal(saved.private.yesterday, sourceDate + ' 测试股份 000001.SZ：未触发');
    assert.equal(saved.workspace.draft.notes[stock.tsCode], 'PRIVATE_CONDITION');
    await page.setViewportSize({ width: 390, height: 844 });
    await load();
    await screenshot('desk-mobile');
    await click('展开行情详情');
    await tab('行业');
    await click('收起行情');
    await click('写判断');
    await page.waitForTimeout(350);
    const pos = await judgment.boundingBox();
    const toolbar = await page.locator('.notebook-toolbar').boundingBox();
    assert.ok(pos.y >= toolbar.y + toolbar.height - 2 && pos.y < 640, JSON.stringify({ pos, toolbar }));
    await click('选股票');
    await click('添加股票');
    await quick.waitFor();
    await screenshot('desk-mobile-pick');
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          document.querySelector('.review-page').scrollWidth <= innerWidth,
      ),
    );
    await click('看 K 线');
    const chart = page.getByRole('dialog');
    const canvasBox = await chart
      .locator('canvas')
      .first()
      .evaluate((element) => ({ width: element.clientWidth, height: element.clientHeight }));
    assert.ok(canvasBox.width >= 320 && canvasBox.height >= 360, JSON.stringify(canvasBox));
    await chart.getByRole('textbox', { name: '测试股份快速填写观察条件' }).fill('图中写下条件');
    await chart.getByRole('button', { name: 'Close', exact: true }).click();
    await chart.waitFor({ state: 'hidden' });
    assert.equal(await quick.inputValue(), '图中写下条件');
    await quick.fill('PRIVATE_CONDITION');
    await click('保存复盘');
    await page
      .getByText(/已保存到服务器/)
      .first()
      .waitFor();
    mismatch = true;
    await load();
    assert.equal(await button('引用到市场判断').count(), 0);
    await page.getByText('核对行情暂缺，原观察条件已保留').waitFor();
    assert.equal(await judgment.inputValue(), saved.private.marketJudgment);
    // Non-admin users retain their local draft and stay outside the private API.
    ordinary = true;
    mismatch = false;
    const requestsBefore = state.requests.length;
    await load();
    assert.equal(await button('生成快报').count(), 0);
    assert.equal(await button('保存复盘').count(), 0);
    await click('引用到市场判断');
    await click('引用到市场判断');
    const localText = await page.locator('#review-market-judgment').inputValue();
    assert.equal(localText.split('市场成交额').length, 2);
    await load();
    assert.equal(await page.locator('#review-market-judgment').inputValue(), localText);
    assert.equal(
      state.requests.slice(requestsBefore).filter((r) => r.path.startsWith('/api/review/notebook')).length,
      0,
    );
    assert.deepEqual(errors, []);
    console.log(
      'PASS review desk: citations, watch conditions, verification, local PNG, clipboard and HTML, mobile anchors and stale data',
    );
  } catch (error) {
    await screenshot('desk-failure');
    console.error(errors, (await page.locator('body').innerText()).slice(-650));
    throw error;
  } finally {
    await context.close();
  }
}
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE });
  try {
    await verify(browser);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
