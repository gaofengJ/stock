const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function('require', 'exports', code)((name) => imports[name] || require(name), exports);
  return exports;
}
const format = load('utils/format.ts');
const rotationTooltip = load('app/analysis/sectors/rotation-tooltip.ts', { '@/utils/format': format }).default;
const { heatmapRowTargets } = load('components/CChart/heatmap-row-hover.ts');

test('row hover highlights only matching heatmap cells, including sparse data and reordered names', () => {
  const option = {
    yAxis: [{ data: ['电池', '银行'] }, { data: ['电池'] }],
    series: [
      { type: 'heatmap', data: [[0, 1, .2], [0, 0, .5], { value: [2, 0, .8] }] },
      { type: 'line', data: [2, 4] },
      { type: 'heatmap', yAxisIndex: 1, data: [[0, 0, .9]] },
    ],
  };
  assert.deepEqual(heatmapRowTargets(option, 0, '电池'), [{ seriesIndex: 0, dataIndex: [1, 2] }]);
  assert.deepEqual(heatmapRowTargets(option, 0, '银行'), [{ seriesIndex: 0, dataIndex: [0] }]);
  assert.deepEqual(heatmapRowTargets(option, 1, '电池'), [{ seriesIndex: 2, dataIndex: [0] }]);
  assert.deepEqual(heatmapRowTargets(option, 0, '已筛除'), []);
  assert.deepEqual(heatmapRowTargets({}, 0, '电池'), []);
  assert.deepEqual(heatmapRowTargets({ yAxis: { data: [{ value: '电池' }] }, series: option.series[0] }, 0, '电池'), [{ seriesIndex: 0, dataIndex: [1, 2] }]);
});

test('rotation hover keeps edge cells reachable and formats the selected day and sector safely', () => {
  const rotation = [{ date: '2026-10-08', total: 90, values: [
    { code: 'a', rank: 1, value: 4.12 }, { code: 'b', rank: 25, value: -1.03 },
  ] }];
  const rows = [{ code: 'b', name: '电池' }, { code: 'a', name: '<img src=x onerror=alert(1)>' }];
  const tooltip = rotationTooltip(rotation, rows, 5);
  assert.equal(tooltip.renderMode, 'html');
  assert.equal(tooltip.enterable, false);
  assert.match(tooltip.extraCssText, /pointer-events:\s*none/);
  assert.equal(tooltip.transitionDuration, 0);
  assert.equal(tooltip.formatter({ value: [0, 0, .7] }), '2026-10-08<br/>电池<br/>5日涨跌幅 -1.03%<br/>排名 25／90');
  assert.match(tooltip.formatter({ value: [0, 1, 1] }), /&lt;img.*&gt;<br\/.*\+4\.12%/);
  assert.equal(tooltip.formatter({ value: [20, 0, 1] }), '');
  assert.equal(tooltip.formatter({ value: [0, 12, 1] }), '');
  assert.equal(tooltip.formatter({}), '');
  rotation[0].values[0].value = null;
  const missing = rotationTooltip(rotation, rows, 20).formatter({ value: [0, 1, 1] });
  assert.match(missing, /20日涨跌幅 —<br\//);
  assert.doesNotMatch(missing, /—%/);
});
const candleExtremaMarks = load('components/CChart/candle-extrema.ts', { '@/utils/format': format }).default;

test('candle extrema use wick prices in the visible zoom window and update on zoom/reset', () => {
  const echarts = require('echarts');
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 768, height: 440 });
  try {
    chart.setOption({
      animation: false,
      xAxis: { type: 'category', data: ['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24'] },
      yAxis: { scale: true },
      dataZoom: [{ type: 'inside', startValue: 1, endValue: 2, filterMode: 'filter' }],
      series: [{ type: 'candlestick', data: [[90, 95, 80, 110], [10, 15, 8, 25], [20, 18, 9, 30], [35, 38, 32, 40]], markPoint: candleExtremaMarks('#697386') }],
    });
    const svg = () => chart.renderToSVGString();
    assert.match(svg(), />最高</);
    assert.match(svg(), />最低</);
    assert.match(svg(), />30\.00</);
    assert.match(svg(), />8\.00</);
    assert.doesNotMatch(svg(), />110\.00</);
    chart.dispatchAction({ type: 'dataZoom', startValue: 2, endValue: 3 });
    assert.match(svg(), />40\.00</);
    assert.match(svg(), />9\.00</);
    assert.doesNotMatch(svg(), />8\.00</);
    chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    assert.match(svg(), />110\.00</);
    assert.match(svg(), />8\.00</);
    chart.setOption({ series: [{ data: [['-', '-', '-', '-'], [10, 15, 8, 25], ['-', '-', '-', '-'], ['-', '-', '-', '-']] }] });
    assert.match(svg(), />25\.00</);
    assert.match(svg(), />8\.00</);
    chart.setOption({ series: [{ data: Array.from({ length: 4 }, () => ['-', '-', '-', '-']) }] });
    assert.doesNotMatch(svg(), />最高<|>最低<|>NaN<|>Infinity</);
  } finally { chart.dispose(); }
});
const logs = load('app/admin/logs/log-display.ts');

test('access log labels distinguish authenticated accounts, guests, failures and millisecond durations', () => {
  assert.equal(logs.accessUser({actorType:'user',userId:2,username:'alice',nickname:'小牛'}), '小牛（alice）');
  assert.equal(logs.accessUser({actorType:'user',userId:2}), '用户 #2');
  assert.equal(logs.accessUser({actorType:'guest'}), '游客体验');
  assert.equal(logs.accessUser({actorType:'anonymous'}), '未认证');
  assert.equal(logs.accessStatus({result:'client-error',statusCode:403}), '请求未通过（4xx），状态码 403');
  assert.equal(logs.durationText(0), '0 毫秒');
  assert.equal(logs.durationText(20), '20 毫秒');
  assert.equal(logs.durationText(1200), '1.20 秒');
  assert.equal(logs.durationText(NaN), '—');
  assert.equal(logs.requestDate('2026-10-06T18:30:00Z'), '2026-10-07');
  assert.equal(logs.requestDate('2026-10-07 02:30:00'), '2026-10-07');
  assert.equal(logs.accessAlertType(500), 'error');
  assert.equal(logs.accessColor(403), 'orange');
  assert.match(logs.accessGuidance(499), /操作审计核对结果/);
});

test('admin log dates and timestamps stay in Beijing across UTC midnight', () => {
  assert.equal(logs.beijingDate(new Date('2026-10-06T18:30:00.000Z')), '2026-10-07');
  assert.equal(logs.beijingTime('2026-10-06T18:30:00.000Z'), '2026-10-07 02:30:00');
  assert.equal(logs.beijingTime('2026-10-07 02:30:00'), '2026-10-07 02:30:00');
  assert.equal(logs.beijingTime(undefined), '—');
});

test('audit targets link only sync job identifiers and preserve unfamiliar details', () => {
  assert.equal(logs.jobLink('sync.complete', '123'), '/admin/sync/?job=123');
  assert.equal(logs.jobLink('role.save', '123'), undefined);
  assert.equal(logs.jobLink('sync.scheduled', null), undefined);
  assert.equal(logs.jobLink(undefined, '123'), undefined);
  assert.equal(logs.auditResult('sync.submit', 'success'), '已提交');
  assert.equal(logs.auditResult('sync.complete', 'success'), '校验完成');
  assert.equal(logs.auditTarget('role.save', 2), '角色 #2');
  assert.equal(logs.auditTarget('user.update', 3), '用户 #3');
  assert.deepEqual(logs.auditDetail('{"active":false}'), {active: false});
  assert.deepEqual(logs.auditDetail('历史说明'), {内容: '历史说明'});
});
const avatars = load('auth/avatars.ts');
const market = load('app/analysis/components/market-display.ts');
const funds = load('utils/active-funds.ts');
const navigation = load('app/analysis/components/market-navigation.ts');
const chartNavigation = load('app/strategy/chart-navigation.ts');
test('stock chart initially includes post-signal candles and can return to the latest window', () => {
  const dates = Array.from({ length: 300 }, (_, i) => `day-${i}`);
  assert.deepEqual(chartNavigation.initialChartRange(dates, 'day-230', 'signal'), { start: 191, end: 250 });
  assert.deepEqual(chartNavigation.initialChartRange(dates, 'day-230', 'latest'), { start: 240, end: 299 });
  assert.deepEqual(chartNavigation.initialChartRange(dates, 'day-290', 'signal'), { start: 240, end: 299 });
  assert.deepEqual(chartNavigation.initialChartRange(dates.slice(0, 5), 'day-2', 'signal'), { start: 0, end: 4 });
});
test('stock chart paging retains the zoom width and forward pages skip MA warmup candles', () => {
  assert.deepEqual(chartNavigation.shiftedChartRange({ start: 191, end: 250 }, 300, 1), { start: 192, end: 251 });
  assert.deepEqual(chartNavigation.shiftedChartRange({ start: 221, end: 280 }, 300, 1), { start: 222, end: 281 });
  assert.deepEqual(chartNavigation.shiftedChartRange({ start: 10, end: 29 }, 100, -1), { start: 9, end: 28 });
  const dates = Array.from({ length: 379 }, (_, i) => `day-${i}`);
  assert.deepEqual(chartNavigation.initialChartRange(dates, 'day-250', 'after', 'day-119'), { start: 119, end: 178 });
});
const promotion = load('app/analysis/components/promotion-display.ts', {'@/utils/format': format});

test('trend averages retain zero and exclude missing or invalid values', () => {
  assert.equal(market.seriesAverage([null, undefined, NaN, Infinity]), null);
  assert.equal(market.seriesAverage([0, 30, 60, null]), 30);
  assert.equal(market.seriesAverage([-3, 0, 3]), 0);
});

test('review links select only supported event tabs', () => {
  for (const type of ['U', 'D', 'Z']) {
    const href = navigation.marketHref('/analysis/limits', {date:'2026-09-28',scope:'gem'}, {type});
    assert.equal(navigation.linkedLimitType(new URL(href, 'https://example.test').searchParams.get('type')), type);
  }
  for (const invalid of [null, '', 'invalid', 'd']) assert.equal(navigation.linkedLimitType(invalid), 'U');
});

test('promotion tooltip distinguishes no cohort, failed promotion, valid rate and missing data', () => {
  const stats = (rate, numerator, denominator, from = 3) => ({upgrades: [{from, rate, numerator, denominator}]});
  assert.equal(promotion.promotionTooltip(stats(null, 0, 0), 3), '昨日三板样本为 0，暂无晋级率');
  assert.equal(promotion.promotionTooltip(stats(0, 0, 4), 3), '0.00%（晋级 0 只／昨日样本 4 只）');
  assert.equal(promotion.promotionTooltip(stats(50, 2, 4), 3), '50.00%（晋级 2 只／昨日样本 4 只）');
  assert.equal(promotion.promotionTooltip(null, 3), '当日统计数据缺失');
  assert.equal(promotion.promotionTooltip(stats(null, 0, 4), 3), '晋级率数据缺失（晋级 0 只／昨日样本 4 只）');
  assert.equal(promotion.promotionTooltip(stats(null, 0, 0, 4), 4), '昨日四板及以上样本为 0，暂无晋级率');
});

test('seat association matches typography variants but never another branch', () => {
  const rows = [
    {name:'甲', orgs:['高盛（中国）证券有限公司上海世纪大道证券营业部']},
    {name:'乙', orgs:['高盛(中国)证券有限公司上海世纪大道证券营业部']},
    {name:'丙', orgs:['高盛(中国)证券有限公司上海南京路证券营业部']},
  ];
  assert.deepEqual(funds.matchingFunds(rows, ' 高盛(中国)证券有限公司 上海世纪大道证券营业部 ').map(r=>r.name), ['甲','乙']);
  assert.deepEqual(funds.matchingFunds(rows, '机构专用'), []);
  assert.deepEqual(funds.matchingFunds(rows, ''), []);
  assert.equal(new URL(funds.activeFundsHref('席位 & 名称'), 'https://example.test').searchParams.get('org'), '席位 & 名称');
});

test('directory omits blank and duplicate seats while retaining original links and distinct branches', () => {
  const seats = [' ', '华泰（中国）上海营业部', '华泰(中国) 上海营业部', '华泰(中国)南京营业部'];
  const cleaned = funds.uniqueFundOrgs(seats);
  assert.deepEqual(cleaned, ['华泰（中国）上海营业部', '华泰(中国)南京营业部']);
  assert.equal(seats.length, 4);
  assert.equal(new URL(funds.activeFundsHref(cleaned[0]), 'https://example.test').searchParams.get('org'), cleaned[0]);
});
test('only explicit market detail links carry validated date and scope', () => {
  const href = navigation.marketHref('/analysis/limits', {date:'2026-09-28',scope:'gem'}, {keyword:'300001.SZ'});
  const params = new URL(href, 'https://example.test').searchParams;
  assert.equal(params.get('keyword'), '300001.SZ');
  assert.deepEqual(navigation.linkedSelection(params.toString()), {date:'2026-09-28',scope:'gem'});
  assert.deepEqual(navigation.linkedSelection('scope=invalid&date=hello'), {});
  assert.deepEqual(navigation.linkedSelection(''), {});
});

const candle = (date, low, high, close = high) => ({ date, start: date, end: date, value: [low, close, low, high] });
test('index volume and market amount share candle dates and sum complete calendar periods', () => {
  const dates = ['2025-12-29', '2025-12-31', '2026-01-02', '2026-01-05'];
  const points = dates.map((date, i) => ({date, open: 100 + i, close: 101 + i, low: 99 + i, high: 102 + i, vol: (i + 1) * 10000}));
  const amounts = dates.map((date, i) => ({date, value: (i + 1) * 100}));
  for (const period of ['day', 'week', 'month']) {
    const candles = market.indexCandles(points, dates, period);
    const totals = market.periodTotals(amounts, dates, period);
    assert.deepEqual(candles.map(c => [c.start, c.end, c.date]), totals.map(c => [c.start, c.end, c.date]));
  }
  assert.deepEqual(market.indexCandles(points, dates, 'week').map(c => c.volume), [6, 4]);
  assert.deepEqual(market.indexCandles(points, dates, 'month').map(c => c.volume), [3, 7]);
  assert.deepEqual(market.periodTotals(amounts, dates, 'week').map(c => c.value), [600, 400]);
  assert.deepEqual(market.periodTotals(amounts, dates, 'month').map(c => c.value), [300, 700]);
});

test('missing or invalid volume leaves a gap independently of valid prices, while zero is retained', () => {
  const dates = ['2026-09-21', '2026-09-22'];
  const points = dates.map(date => ({date, open: 100, close: 101, low: 99, high: 102, vol: 0}));
  assert.equal(market.indexCandles(points, dates, 'week')[0].volume, 0);
  for (const invalid of [undefined, null, NaN, -1]) {
    const candles = market.indexCandles([points[0], {...points[1], vol: invalid}], dates, 'week');
    assert.equal(candles[0].volume, null);
    assert.deepEqual(candles[0].value, [100, 101, 99, 102]);
    assert.equal(market.periodTotals([{date: dates[0], value: 100}, {date: dates[1], value: invalid}], dates, 'month')[0].value, null);
  }
  assert.equal(market.periodTotals([{date: dates[0], value: 100}], dates, 'week')[0].value, null);
});

test('paired index charts keep matching gaps and retain valid zero volume in every period', () => {
  const dates = ['2026-09-21', '2026-09-22'];
  const points = dates.map(date => ({date, open: 100, close: 101, low: 99, high: 102, vol: 0}));
  for (const period of ['day', 'week', 'month']) {
    const valid = market.pairedIndexCandles(points, dates, period);
    assert.ok(valid.every(c => c.value && c.volume === 0));
    for (const invalid of [{...points[1], vol: undefined}, {...points[1], high: undefined}]) {
      const rows = market.pairedIndexCandles([points[0], invalid], dates, period);
      assert.equal(rows.at(-1).value, null);
      assert.equal(rows.at(-1).volume, null);
      if (period === 'day') assert.deepEqual(rows[0].value, [100, 101, 99, 102]);
    }
  }
});

test('moving averages use full history before clipping and restart after missing candles', () => {
  const candles = Array.from({ length: 300 }, (_, i) => candle(String(i), i + 1, i + 1));
  const ma = market.movingAverage(candles, 250);
  assert.equal(ma[248], null);
  assert.equal(ma[249], 125.5);
  assert.equal(ma.at(-1), 175.5);
  const missing = [...candles.slice(0, 5), { value: null }, ...candles.slice(6, 12)];
  assert.deepEqual(market.movingAverage(missing, 5).slice(4, 11), [3, null, null, null, null, null, 9]);
});

test('gap bands shrink on partial fills and disappear on full fills without treating missing days as gaps', () => {
  const up = [candle('1', 90, 100), candle('2', 105, 110), candle('3', 103, 108)];
  assert.deepEqual(market.unfilledGaps(up), [{ start: '1', low: 100, high: 103, direction: 'up' }]);
  assert.deepEqual(market.unfilledGaps([...up, candle('4', 99, 106)]), []);
  const down = [candle('1', 100, 110), candle('2', 90, 95), candle('3', 91, 98)];
  assert.deepEqual(market.unfilledGaps(down), [{ start: '1', low: 98, high: 100, direction: 'down' }]);
  assert.deepEqual(market.unfilledGaps([...down, candle('4', 92, 101)]), []);
  assert.deepEqual(market.unfilledGaps([up[0], { value: null }, up[1]]), []);
});

test('trillion reference lines convert from hundred-million units and leave small charts unscaled', () => {
  assert.deepEqual(market.amountReferenceLevels([null, 400, 9000]), []);
  assert.deepEqual(market.amountReferenceLevels([10000]), [10000]);
  assert.deepEqual(market.amountReferenceLevels([16800]), [10000, 20000]);
  assert.deepEqual(market.amountReferenceLevels([25000, NaN]), [10000, 20000, 30000]);
  assert.deepEqual(market.amountReferenceLevels([520000]), [100000, 200000, 300000, 400000, 500000, 600000]);
});

test('market scope selects relevant reference indexes without leaking Shanghai into Beijing', () => {
  const indexes = ['000001.SH', '399001.SZ', '399006.SZ', '000688.SH', '899050.BJ', '000300.SH'].map(code => ({code}));
  assert.deepEqual(market.scopeIndexes(indexes, 'bj').map(x => x.code), ['899050.BJ']);
  assert.deepEqual(market.scopeIndexes(indexes, 'gem').map(x => x.code), ['399006.SZ']);
  assert.deepEqual(market.scopeIndexes(indexes, 'star').map(x => x.code), ['000688.SH']);
  assert.deepEqual(market.scopeIndexes(indexes, 'main').map(x => x.code), ['000001.SH', '399001.SZ']);
  assert.equal(market.scopeIndexes(indexes, 'hs').length, 5);
  assert.equal(market.scopeIndexes(indexes, 'all').length, 6);
});

test('weekly and monthly candles use first open, last close and actual high/low, across year boundaries', () => {
  const points = [
    {date:'2025-12-29',open:100,close:103,low:98,high:105},
    {date:'2025-12-31',open:103,close:102,low:101,high:110},
    {date:'2026-01-02',open:102,close:107,low:100,high:108},
    {date:'2026-01-05',open:107,close:106,low:104,high:109},
  ];
  const dates = points.map(x => x.date);
  assert.deepEqual(market.indexCandles(points, dates, 'day').map(x=>x.value), points.map(p=>[p.open,p.close,p.low,p.high]));
  assert.deepEqual(market.indexCandles(points, dates, 'week').map(x=>x.value), [[100,107,98,110],[107,106,104,109]]);
  assert.deepEqual(market.indexCandles(points, dates, 'month').map(x=>x.value), [[100,102,98,110],[102,106,100,109]]);
  assert.equal(points[0].open,100);
});

test('missing daily data leaves a gap instead of fabricating weekly or monthly candles', () => {
  const points=[{date:'2026-09-21',open:100,close:101,low:99,high:102}];
  const dates=['2026-09-21','2026-09-22'];
  assert.equal(market.indexCandles(points, dates, 'day')[1].value,null);
  assert.equal(market.indexCandles(points, dates, 'week')[0].value,null);
  assert.equal(market.indexCandles(points, dates, 'month')[0].value,null);
  assert.equal(market.indexCandles([{...points[0],high:NaN}], dates.slice(0,1), 'day')[0].value,null);
  assert.deepEqual(market.indexCandles([], [], 'month'),[]);
});
test('all users share 28 choices and explicit choices override role defaults', () => {
  const admin = [{ code: 'admin' }];
  assert.equal(avatars.avatarId('bull-admin-heart', admin), 'bull-red-heart');
  assert.equal(avatars.avatarId('animal-5', admin), 'bull-red-star');
  assert.equal(avatars.avatarId('animal-5', [{ code: 'user' }]), 'animal-5');
  assert.equal(avatars.avatarId('bull-admin-heart', [{ code: 'user' }]), 'bull-red-heart');
  assert.equal(avatars.avatarId('../invalid'), 'bull-pink-star');
  assert.equal(avatars.avatarId('auto-bull-blue-flower', admin), 'bull-red-star');
  assert.equal(avatars.avatarId('auto-bull-blue-flower', []), 'bull-blue-flower');
  assert.equal(avatars.avatarId(undefined, admin), 'bull-red-star');
  assert.equal(avatars.avatarOptions().length, 28);
  for (const option of avatars.avatarOptions()) {
    assert.equal(avatars.avatarId(option.id, admin), option.id);
    assert.equal(avatars.avatarId(option.id, []), option.id);
    assert.ok(fs.existsSync(path.join(__dirname, '../public/avatars', `${option.id}.svg`)));
  }
  for (const color of avatars.avatarColors) assert.equal(avatars.avatarOptions().filter(x => x.color === color.id).length, 4);
});
test('missing and non-finite values remain distinct from real zero', () => {
  for (const value of [null, undefined, '', ' ', NaN, Infinity, -Infinity, true, {}, 'unknown']) assert.equal(format.numberText(value), '—');
  assert.equal(format.numberText(0), '0.00');
  assert.equal(format.numberText('0'), '0.00');
});
test('precision, grouping, signs and negative zero are consistent', () => {
  assert.equal(format.numberText(16685.034529), '16,685.03');
  assert.equal(format.numberText(-0.00004, 2, true), '0.00');
  assert.equal(format.numberText(1.237, 2, true), '+1.24');
  assert.equal(format.numberText(-1.237, 2, true), '-1.24');
  assert.equal(format.numberText(4306, 0), '4,306');
  assert.equal(format.numberText(1.005), '1.01');
  assert.equal(format.numberText(-1.005), '-1.01');
  assert.equal(format.changeClass(-0.00004), 'quote-flat');
});
test('each source amount is converted once and preserves missing values', () => {
  assert.equal(format.scaledNumber(1234567, 10), '123,456.70'); // 千元 -> 万元
  assert.equal(format.scaledNumber(1234567, 100000), '12.35'); // 千元 -> 亿元
  assert.equal(format.scaledNumber(1234567, 10000), '123.46'); // 万元 -> 亿元
  assert.equal(format.scaledNumber(1234567890, 100000000), '12.35'); // 元 -> 亿元
  for (const value of [null, undefined, '']) assert.equal(format.scaledNumber(value, 10000), '—');
});
test('historical update times use Beijing timezone including year boundaries', () => {
  assert.equal(format.beijingTime('2024-12-31T17:02:00.000Z'), '2025-01-01 01:02');
  assert.equal(format.beijingTime('invalid'), '—');
});
const dates = load('hooks/useDefaultTradeDate.ts', { '@/api/services': {}, '@/api/errors': {} });
test('default trade date switches at 20:30 Beijing regardless of system timezone', () => {
  assert.equal(dates.getCandidateDate(new Date('2026-09-24T12:29:59Z')).format('YYYY-MM-DD'), '2026-09-23');
  assert.equal(dates.getCandidateDate(new Date('2026-09-24T12:30:00Z')).format('YYYY-MM-DD'), '2026-09-24');
  assert.equal(dates.getCandidateDate(new Date('2025-01-01T00:00:00Z')).format('YYYY-MM-DD'), '2024-12-31');
});

test('stock chart crosses loaded page boundaries by exactly one candle and preserves zoom width', () => {
  const candles=Array.from({length:1000},(_,i)=>({date:String(i).padStart(4,'0'),close:i}));
  const previous=candles.slice(260,520);
  const backward=chartNavigation.pagedChartRange(previous,candles.slice(0,261),{start:0,end:99},-1);
  assert.equal(backward.series[backward.range.start].date,'0259');
  assert.equal(backward.series[backward.range.end].date,'0358');
  const forward=chartNavigation.pagedChartRange(previous,candles.slice(400,780),{start:200,end:259},1);
  assert.equal(forward.series[forward.range.start].date,'0461');
  assert.equal(forward.series[forward.range.end].date,'0520');
  const wide=chartNavigation.pagedChartRange(previous,candles.slice(400,780),{start:0,end:259},1);
  assert.equal(wide.series[wide.range.start].date,'0261');
  assert.equal(wide.series[wide.range.end].date,'0520');
  assert.deepEqual(chartNavigation.shiftedChartRange({start:0,end:9},100,-1),{start:0,end:9});
  assert.deepEqual(chartNavigation.shiftedChartRange({start:90,end:99},100,1),{start:90,end:99});
});

const pulse = load('app/analysis/components/pulse.ts');
const heat = load('app/analysis/senti/heat.ts');

test('涨停、炸板和回封分开计数，缺失来源与零封单区分', () => {
  const a = { limit: 'U', firstTime: '09:25:00', openTimes: 0, limitTimes: 2, fdAmount: '10', floatMv: '500' };
  const b = { ...a, openTimes: 1, limitTimes: 3, fdAmount: '0' };
  const items = [a, b, { limit: 'Z' }, { limit: 'D' }];
  const stats = pulse.summarize({ items, failed: [] });
  assert.equal(stats.rate, 200 / 3);
  const cold = pulse.summarize({ items: [{ ...a, eastIndustry: '电子' }], failed: [] });
  assert.equal(cold.industrySource, '东财');
  assert.equal(cold.industries[0][0], '电子');
  assert.equal(stats.total, 10);
  assert.deepEqual(stats.one, [a]);
  assert.deepEqual(stats.resealed, [b]);
  assert.deepEqual(stats.chains, [b, a]);
  assert.equal(pulse.sealShare(a), 2);
  assert.equal(pulse.sealShare(b), 0);
  assert.equal(pulse.sealShare({ ...a, floatMv: 0 }), null);
  assert.equal(pulse.summarize({ items, failed: ['Z'] }).rate, null);
  assert.equal(pulse.asCsv([['=A1', 'a"b', -1, null]]), '"\'=A1","a""b","-1",""');
});

test('六榜去重、权重归一化、名次异动和来源缺口', () => {
  const weights = { ...heat.defaults, hour: 0, snow: 0, day: 60, east: 40 };
  assert.equal(heat.validWeights(weights), true);
  assert.equal(heat.validWeights({ ...weights, day: 0, east: 0 }), false);
  const data = {
    feeds: [
      { key: 'day', rows: [{ code: 'a', pct: 3 }, { code: 'b', pct: -1 }] },
      { key: 'east', rows: [{ code: 'b', pct: 1 }, { code: 'a', pct: null }] },
      { key: 'tdx', rows: [{ code: 'a', pct: 2 }, { code: 'c', pct: 0 }] },
      { key: 'concept', rows: [{ code: 'plate' }] },
    ],
    past: { 5: { day: ['b', 'a'], east: ['b', 'a'] }, 30: { day: ['b', 'a'] } },
  };
  const { rows, comparable } = heat.combine(data, weights, 5);
  assert.equal(comparable, true);
  assert.deepEqual(rows.map(r => [r.code, r.count, r.score, r.pct, r.delta]), [
    ['a', 3, 100, 2.5, 1], ['b', 2, 87.5, 0, -1], ['c', 1, 0, 0, null],
  ]);
  assert.equal(rows[2].consensus, null);
  assert.equal(heat.combine(data, weights, 30).comparable, false);
  assert.equal(heat.combine(data, weights, 60).rows[0].delta, null);
});

test('次日复盘遵循真实榜单名次、个股成交与涨停有效样本', () => {
  const day = {
    lists: Object.fromEntries(heat.keys.map(k => [k, ['a', 'b', 'c']])),
    eod: { a: 1, b: 11, c: 21 },
    outcomes: { a: { pct: 10, high: true, up: true }, b: { pct: -2, high: false, up: null } },
  };
  const [combined] = heat.performances([day], heat.defaults, 'combined');
  assert.deepEqual(combined.resonance, { total: 3, n: 2, high: 50, avg: 4, limit: 100, validLimit: 1 });
  const [eod] = heat.performances([day], heat.defaults, 'eod');
  assert.equal(eod.ten.total, 1);
  assert.equal(eod.twenty.total, 2);
  const [partial] = heat.performances([{ ...day, lists: { day: ['a'] } }], heat.defaults, 'combined');
  assert.equal(partial.ten.avg, null);
  assert.equal(partial.resonance.limit, null);
});
