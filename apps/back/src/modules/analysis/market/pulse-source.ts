import axios from 'axios';
import { inScope } from './market.constants';
import { AsyncTtlCache } from '../async-ttl-cache';

export interface HotItem {
  code: string;
  name: string;
  rank: number;
  pct: number | null;
  heat?: number | null;
  change?: number | null;
  tags?: string[];
  label?: string;
  activity?: string;
}
export type Feed = { key: string; rows: HotItem[]; at: string };
export type PoolType = 'U' | 'D' | 'Z';

const options = {
  timeout: 4000,
  maxRedirects: 0,
  maxContentLength: 1024 * 1024,
  proxy: false as const,
  headers: { 'User-Agent': 'Mozilla/5.0' },
};
function check(condition: unknown): asserts condition {
  if (!condition) throw Error('行情来源返回异常');
}
function numeric(v: unknown) {
  if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim()))
    return null;
  return Number.isFinite(Number(v)) ? Number(v) : null;
}
function stockCode(value: string) {
  const code = String(value)
    .toUpperCase()
    .replace(/^(SH|SZ|BJ)/, '');
  const other = /^(4|8|92)/.test(code) ? 'BJ' : 'SZ';
  const symbol = `${code}.${/^6/.test(code) ? 'SH' : other}`;
  check(
    /^\d{6}$/.test(code) &&
      inScope(symbol, 'all') &&
      (!symbol.endsWith('.BJ') || /^(4|8|92)/.test(code)),
  );
  return symbol;
}
function time(v: unknown) {
  const s = String(v).padStart(6, '0');
  return /^(09|1[0-5])[0-5]\d[0-5]\d$/.test(s)
    ? [s.slice(0, 2), s.slice(2, 4), s.slice(4)].join(':')
    : null;
}
function money(v: unknown) {
  const n = numeric(v);
  return n == null || n < 0 ? null : String(n);
}

export function parsePool(data: any, type: PoolType, day: string) {
  check(
    data?.rc === 0 &&
      String(data.data?.qdate) === day &&
      Array.isArray(data.data.pool),
  );
  const { pool, tc } = data.data;
  check(tc === pool.length && tc <= 500);
  const seen = new Set<string>();
  const entries: any[] = pool;
  return entries.map((s) => {
    const tsCode = stockCode(s.c);
    check(
      !seen.has(tsCode) &&
        typeof s.n === 'string' &&
        s.n &&
        numeric(s.zdp) != null &&
        numeric(s.p) != null,
    );
    seen.add(tsCode);
    return {
      tsCode,
      name: s.n as string,
      eastIndustry: typeof s.hybk === 'string' ? s.hybk : null,
      limit: type,
      pctChg: String(s.zdp),
      close: String(s.p / 1000),
      amount: money(s.amount),
      floatMv: money(s.ltsz),
      totalMv: money(s.tshare),
      turnoverRatio: money(s.hs),
      firstTime: time(s.fbt),
      lastTime: time(s.lbt),
      fdAmount: money(s.fund),
      openTimes: numeric(type === 'D' ? s.oc : s.zbc),
      limitTimes: type === 'U' ? numeric(s.lbc) : null,
      upStat:
        s.zttj?.ct && s.zttj?.days
          ? `${String(s.zttj.ct)}/${s.zttj.days}`
          : null,
    };
  });
}

export async function fetchPool(type: PoolType, date: string) {
  const [topic, sort] = {
    U: ['ZT', 'fbt:asc'],
    Z: ['ZB', 'zdp:desc'],
    D: ['DT', 'fund:asc'],
  }[type];
  const day = date.replace(/-/g, '');
  const res = await axios.get(
    `https://push2ex.eastmoney.com/getTopic${topic}Pool`,
    {
      ...options,
      params: {
        ut: '7eea3edcaed734bea9cbfc24409ed989',
        dpt: 'wz.ztzt',
        Pageindex: 0,
        pagesize: 500,
        sort,
        date: day,
      },
    },
  );
  return parsePool(res.data, type, day);
}

export function parseThs(data: any, plate: boolean): HotItem[] {
  const list = plate ? data?.data?.plate_list : data?.data?.stock_list;
  check(data?.status_code === 0 && Array.isArray(list));
  return list.slice(0, 100).map((s: any) => {
    if (plate) check(/^88[56]\d{3}$/.test(s.code));
    return {
      code: plate ? `${s.code}.TI` : stockCode(s.code),
      name: s.name,
      rank: Number(s.order),
      pct: numeric(s.rise_and_fall),
      heat: numeric(s.rate),
      change: numeric(s.hot_rank_chg),
      tags: Array.isArray(s.tag?.concept_tag)
        ? s.tag.concept_tag.filter((k: unknown) => typeof k === 'string')
        : [],
      label: String(s.hot_tag || s.tag?.popularity_tag || ''),
      activity: plate && typeof s.tag === 'string' ? s.tag : undefined,
    };
  });
}

async function ths(type: 'hour' | 'day' | 'concept') {
  const plate = type === 'concept';
  const { data } = await axios.get(
    `https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/${
      plate ? 'plate' : 'stock'
    }`,
    {
      ...options,
      params: plate ? { type } : { stock_type: 'a', type, list_type: 'normal' },
    },
  );
  return parseThs(data, plate);
}

// Only the symbol and position are present in the Eastmoney ranking.
export function parseQuotes(body: string, date: string, codes: string[]) {
  const results = new Map<string, { name: string; pct: number | null }>();
  body.split(';').forEach((line) => {
    const fields = line.split('~');
    const code = codes.find((c) => c.slice(0, 6) === fields[2]);
    if (!code || !fields[1] || fields[1].length > 40) return;
    const current = fields[30]?.slice(0, 8) === date.replace(/-/g, '');
    results.set(code, {
      name: fields[1],
      pct: current ? numeric(fields[32]) : null,
    });
  });
  return results;
}

export async function quotes(codes: string[], date: string) {
  const ids = codes.map((c) => c.slice(-2).toLowerCase() + c.slice(0, 6));
  const res = await axios.get(`https://qt.gtimg.cn/q=${ids.join(',')}`, {
    ...options,
    responseType: 'arraybuffer',
  });
  return parseQuotes(new TextDecoder('gb18030').decode(res.data), date, codes);
}

export function parseBoards(data: any) {
  check(data?.rc === 0 && data?.data?.diff);
  const rows: any[] = Object.values(data.data.diff);
  check(rows.length === data.data.total);
  return rows
    .filter(
      (r) =>
        /^BK[0-9]+$/.test(r.f12) &&
        typeof r.f14 === 'string' &&
        numeric(r.f3) != null &&
        !/^(昨日|最近多板|近期|融资融券|深股通|沪股通|东方财富热股|题材股|趋势股|百日新高|股东户数)/.test(
          r.f14,
        ),
    )
    .map((r) => ({
      code: String(r.f12),
      name: String(r.f14),
      pct: Number(r.f3) / 100,
    }))
    .sort((a, b) => b.pct - a.pct);
}

export async function fetchBoards(code: string) {
  const secid = (code.endsWith('.SH') ? '1.' : '0.') + code.slice(0, 6);
  const { data } = await axios.get(
    'https://push2.eastmoney.com/api/qt/slist/get',
    {
      ...options,
      params: {
        spt: 3,
        fltt: 1,
        invt: 2,
        fields: 'f12,f13,f14,f3',
        secid,
        pn: 1,
        pz: 100,
        po: 1,
        wbp2u: '|0|0|0|0',
        fid: 'f3',
      },
    },
  );
  return parseBoards(data);
}

async function east() {
  const { data } = await axios.post(
    'https://emappdata.eastmoney.com/stockrank/getAllCurrentList',
    {
      appId: 'appId01',
      globalId: '786e4c21-70dc-435a-93bb-38',
      marketType: '',
      pageNo: 1,
      pageSize: 100,
    },
    options,
  );
  check(data?.code === 0 && Array.isArray(data.data));
  return data.data.map((s: any) => ({
    code: stockCode(s.sc),
    rank: Number(s.rk),
    change: numeric(s.rc),
    name: stockCode(s.sc),
    pct: null,
  })) as HotItem[];
}
// Use only the anonymous cookies issued for this request by the public quotes page.
async function snow() {
  const page = await axios.get('https://www.xueqiu.com/hq', options);
  const cookie = (page.headers['set-cookie'] || [])
    .map((s) => s.split(';')[0])
    .join('; ');
  const { data } = await axios.get(
    'https://stock.xueqiu.com/v5/stock/hot_stock/list.json',
    {
      ...options,
      headers: { ...options.headers, cookie },
      params: { type: 12, size: 8 },
    },
  );
  check(Array.isArray(data?.data?.items));
  return data.data.items
    .filter((s: any) => !s.ad)
    .map((s: any, i: number) => ({
      code: stockCode(s.code),
      name: s.name,
      rank: i + 1,
      pct: numeric(s.percent),
      heat: numeric(s.value),
      change: numeric(s.rank_change),
    })) as HotItem[];
}

export function verifiedFeed(key: string, rows: HotItem[]): Feed {
  check(
    rows.length > 0 &&
      rows.length <= 100 &&
      (!['hour', 'day', 'east', 'tdx'].includes(key) || rows.length === 100) &&
      new Set(rows.map((r) => r.code)).size === rows.length,
  );
  rows.sort((a, b) => a.rank - b.rank);
  check(
    rows.every(
      (s, i) =>
        s.rank === i + 1 &&
        typeof s.name === 'string' &&
        s.name.length > 0 &&
        s.name.length <= 40,
    ),
  );
  return { key, rows, at: new Date().toISOString() };
}
export function parseTdx(data: any): HotItem[] {
  check(
    Array.isArray(data) &&
      data[0]?.[0] === 0 &&
      data[0][2] === data.length - 3 &&
      Array.isArray(data[1]),
  );
  const fields: string[] = data[1];
  const at = (row: string[], key: string) => row[fields.indexOf(key)];
  return data.slice(3).map((r: string[]) => ({
    code: stockCode(at(r, 'sec_code')),
    name: at(r, 'stock_name'),
    pct: numeric(at(r, 'chg')),
    rank: Number(at(r, 'ranking')),
    heat: numeric(at(r, 'totalCount')),
  }));
}
async function tdx() {
  const { data } = await axios.post(
    'https://pul.tdx.com.cn/TQLEX?Entry=JNLPSE.hotStockList&RI=',
    JSON.stringify([{ listType: '0', cycle: '0' }]),
    {
      ...options,
      headers: {
        ...options.headers,
        'Content-Type': 'text/plain;charset=UTF-8',
        Referer:
          'https://pul.tdx.com.cn/site/app/gzhbd/tdx-topsearch/page-main.html?pageName=page_topsearch&tabClickIndex=0&subtabIndex=0',
      },
    },
  );
  return parseTdx(data);
}

export function parseCls(data: any): HotItem[] {
  check(Number(data?.errno) === 0 && Array.isArray(data.data));
  return data.data.map((r: any, i: number) => ({
    code: stockCode(r.stock.StockID),
    name: r.stock.name,
    pct: numeric(r.stock.RiseRange),
    rank: i + 1,
    change: numeric(r.ranking_change),
  }));
}

async function cls() {
  const { data } = await axios.get(
    'https://api3.cls.cn/v1/hot_stock?app=cailianpress&os=ios&sv=800&sign=f7f970ee36fc102317eeea2e5a6eb178',
    options,
  );
  return parseCls(data);
}

const sources: Record<string, () => Promise<HotItem[]>> = {
  hour: () => ths('hour'),
  day: () => ths('day'),
  east,
  snow,
  tdx,
  cls,
  concept: () => ths('concept'),
};
const heatCache = new AsyncTtlCache(300000, 2);

export function readHeat() {
  return heatCache.getOrCreate(
    String(Math.floor(Date.now() / 300000)),
    async () => {
      const keys = Object.keys(sources);
      const result = await Promise.allSettled(
        keys.map(async (key) => verifiedFeed(key, await sources[key]())),
      );
      if (result.every((r) => r.status === 'rejected'))
        throw Error('各榜单来源暂不可用');
      return {
        feeds: result.flatMap((r) =>
          r.status === 'fulfilled' ? [r.value] : [],
        ),
        failed: keys.filter((_, i) => result[i].status === 'rejected'),
      };
    },
  );
}
