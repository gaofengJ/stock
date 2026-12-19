const { createFixture } = require('./review-workflow.cjs');

// Synthetic data for the review desk and local browser regression.
function createDesk() {
  const { handle, stock, state, date } = createFixture();
  const sourceDate = '2026-10-22';
  const quote = {
    amount: 18603.25,
    up: 3245,
    down: 1984,
    flat: 122,
    limitUp: 72,
    limitDown: 6,
    maxHeight: 5,
    broken: 20,
    sealRate: 78.26,
  };
  const groups = ['算力', '智能制造', '半导体'].map((name, i) => ({
    name,
    count: 12 - i * 2,
    maxHeight: 4 - i,
    items: [{ ...stock, tsCode: '000002.SZ', name: '题材样本' }],
  }));
  const previous = {
    date: sourceDate,
    revision: 2,
    content: {
      private: { marketJudgment: '缩量整理后，留意成交额能否回升。' },
      workspace: {
        draft: {
          selected: [{ name: stock.name, tsCode: stock.tsCode }],
          notes: { [stock.tsCode]: '观察站上前高后能否维持放量。' },
          riskNotes: {},
        },
      },
    },
  };
  const notes = '上涨家数回升，成交温和放大。\n接下来关注题材分化后的持续性。';
  Object.assign(state.content.private, {
    marketJudgment: notes,
    themes: '算力方向集中，关注梯队变化。',
    execution: 'PRIVATE_TRADE',
    lesson: 'PRIVATE_REFLECTION',
  });
  delete state.content.article;
  async function respond(url, method = 'GET', body, { mismatch = false, ordinary = false } = {}) {
    const path = new URL(url, 'http://localhost').pathname;
    const response = await handle(url, method, body);
    if (ordinary && path === '/api/auth/access')
      response.data.user = { ...response.data.user, id: 23, roles: [] };
    if (path.endsWith('/candidate-environment')) response.data = { date, market: quote, breadth: null };
    if (path === '/api/review/notebook' && method === 'GET') response.data.previous = previous;
    if (path === '/api/strategy/chart') {
      response.data.series = Array.from({ length: 45 }, (_, i) => {
        const open = 10 + 0.04 * i + 0.3 * Math.cos(i * 0.55);
        const close = i === 44 ? 12 : open + 0.16 * Math.sin(i);
        const quote = {
          open,
          close,
          low: Math.min(open, close) - 0.1,
          high: Math.max(open, close) + 0.15,
          vol: 130000 + 53000 * Math.sin(i),
          preClose: open,
          pctChg: 100 * (close / open - 1),
          amount: 150000,
          turnoverRateTotal: 2.6,
        };
        return {
          date: new Date(Date.parse(date) - (44 - i) * 86400000).toISOString().slice(0, 10),
          ...quote,
          quote,
        };
      });
    }
    if (path.endsWith('/observations'))
      response.data = {
        date,
        sourceDate,
        revision: mismatch ? 1 : 2,
        items: [{ tsCode: stock.tsCode, close: 12, pct: 3.21, priorHigh: 11.74, volumeRatio: 1.82 }],
      };
    if (path.endsWith('/overview'))
      response.data = {
        date: mismatch ? sourceDate : date,
        snapshot: quote,
        previousAmount: 16932.35,
        indexes: [{ code: '000001.SH', name: '上证', series: [{ date, close: 3532.31, pctChg: 0.62 }] }],
        series: Array.from({ length: 20 }, (_, i) => ({
          date: '2026-10-' + String(4 + i).padStart(2, '0'),
          data:
            i === 19
              ? quote
              : {
                  ...quote,
                  amount: 15300 + 3200 * Math.sin(i * 1.77) + 135 * i,
                  up: Math.round(2750 + 1100 * Math.sin(i)),
                  down: Math.round(2400 - 1100 * Math.sin(i)),
                  limitUp: 52 + ((i * 7) % 41),
                  limitDown: 6 + ((i * 11) % 12),
                  broken: 15 + ((i * 9) % 13),
                },
        })),
      };
    if (path.endsWith('/theme-review')) response.data = { date, groups, ready: true };
    if (path.endsWith('/sectors'))
      response.data = {
        date,
        items: [{ code: '881001.TI', name: '电子', day: 1.23, five: 2.25, twenty: null }],
      };
    return response;
  }
  return { respond, stock, state, date, notes, sourceDate, previous };
}
module.exports = { createDesk };
