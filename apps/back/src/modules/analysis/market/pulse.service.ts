import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { shanghaiDate } from '@/modules/daily-task/sync.utils';
import { AsyncTtlCache } from '../async-ttl-cache';
import { MarketService } from './market.service';
import { SectorService } from './sector.service';
import { MarketQueryDto } from './market.dto';
import { inScope } from './market.constants';
import { fetchBoards, fetchPool, quotes, readHeat } from './pulse-source';
import { PulseHistory, minute } from './pulse-history';

const types = ['U', 'Z', 'D'] as const;
export function isLive(slot: number) {
  return (slot >= 555 && slot <= 690) || (slot >= 780 && slot <= 905);
}
@Injectable()
export class PulseService {
  private fast = new AsyncTtlCache(9000, 3);

  private idle = new AsyncTtlCache(300000, 4);

  private recent = new AsyncTtlCache(30000, 8);

  constructor(
    private db: DataSource,
    private market: MarketService,
    private sectors: SectorService,
    private history: PulseHistory,
  ) {}

  private boards = new AsyncTtlCache(60000, 500);

  async liveBoards(code: string, date: string) {
    const pool = await this.limits({ scope: 'all', type: 'U', days: 20 }, true);
    if (pool.date !== date || !pool.items.some((r) => r.tsCode === code))
      throw new BadRequestException('该股票不在当前行情池');
    return this.boards.getOrCreate(date + code, async () => {
      const items = await fetchBoards(code).catch(() => null);
      if (!items) throw new ServiceUnavailableException('板块行情暂不可用');
      return { items, at: new Date().toISOString() };
    });
  }

  private async trading(now: Date) {
    const today = shanghaiDate(now);
    const m = minute(now);
    const [day] = await this.db.query(
      `SELECT DATE_FORMAT(cal_date,'%Y-%m-%d') day FROM t_source_trade_cal WHERE is_open=1 AND cal_date${
        m < 555 ? '<' : '<='
      }? ORDER BY cal_date DESC LIMIT 1`,
      [today],
    );
    if (!day) throw new ServiceUnavailableException('交易日历尚未同步');
    return { date: day.day as string, active: today === day.day && isLive(m) };
  }

  private async moves(date: string, live: boolean) {
    return this.recent.getOrCreate(date + String(live), async () => {
      const [r] = await this.db.query(
        `SELECT DATE_FORMAT(MAX(trade_date),'%Y-%m-%d') day FROM t_sync_run WHERE task='ths-daily' AND status='success' AND trade_date${
          live ? '<=' : '='
        }?`,
        [date],
      );
      if (!r.day) return { sectorDate: null, changes: {} };
      const rows: { code: string; pct: string }[] = await this.db.query(
        "SELECT ts_code code,JSON_UNQUOTE(JSON_EXTRACT(data,'$.pctChange')) pct FROM t_source_ths_daily WHERE trade_date=?",
        [r.day],
      );
      return {
        sectorDate: r.day as string,
        changes: Object.fromEntries(
          rows
            .filter((s) => s.pct != null && Number.isFinite(Number(s.pct)))
            .map((s) => [s.code, Number(s.pct)]),
        ),
      };
    });
  }

  async limits(q: MarketQueryDto, live: boolean) {
    if (!live) {
      if (!q.date) throw new BadRequestException('请选择交易日期');
      const [pools, changes] = await Promise.all([
        Promise.all(
          types.map((type) =>
            this.market.limits({
              ...q,
              type,
              keyword: undefined,
              height: undefined,
            }),
          ),
        ),
        this.moves(q.date, false),
      ]);
      return {
        date: q.date,
        active: false,
        ready: pools.every((r) => r.ready),
        ...changes,
        items: pools.flatMap((r) => r.items),
        failed: [],
        at: null,
      };
    }
    const { date, active } = await this.trading(new Date());
    const base = await (active ? this.fast : this.idle).getOrCreate(
      date + String(active),
      async () => {
        const result = await Promise.allSettled(
          types.map((type) => fetchPool(type, date)),
        );
        const failed = types.filter((_, i) => result[i].status === 'rejected');
        if (failed.length === 3)
          throw new ServiceUnavailableException(
            '东财涨跌停池暂不可用，请稍后重试',
          );
        const items = result.flatMap((r) =>
          r.status === 'fulfilled' ? r.value : [],
        );
        const sealed = new Set(
          items.filter((r) => r.limit === 'U').map((r) => r.tsCode),
        );
        const filtered = items.filter(
          (r) => r.limit !== 'Z' || !sealed.has(r.tsCode),
        );
        return {
          items: await this.sectors.decorate(filtered, date),
          failed,
          at: new Date().toISOString(),
        };
      },
    );
    const members = q.sector ? await this.sectors.codes(q.sector, date) : null;
    return {
      date,
      active,
      ready: true,
      ...base,
      ...(await this.moves(date, true)),
      items: base.items.filter(
        (s) =>
          inScope(s.tsCode, q.scope) && (!members || members.has(s.tsCode)),
      ),
    };
  }

  async heat() {
    const now = new Date();
    const today = shanghaiDate(now);
    const slot = Math.floor(minute(now) / 5) * 5;
    return this.recent.getOrCreate(`heat${today}${slot}`, async () => {
      const [{ date, active }, data] = await Promise.all([
        this.trading(now),
        readHeat().catch(() => {
          throw new ServiceUnavailableException('各榜单来源暂不可用');
        }),
      ]);
      const codes =
        data.feeds.find((f) => f.key === 'east')?.rows.map((s) => s.code) || [];
      const [past, prices] = await Promise.all([
        this.history.movements(today, slot).catch(() => null),
        codes.length
          ? this.db.query(
              `SELECT s.ts_code code, s.name, d.pct_chg pct FROM t_source_stock s
           LEFT JOIN t_source_daily d ON d.ts_code=s.ts_code AND d.trade_date=?
            AND EXISTS(SELECT 1 FROM t_sync_run WHERE task='daily' AND status='success' AND trade_date=?)
           WHERE s.ts_code IN (?)`,
              [date, date, codes],
            )
          : [],
      ]);
      const local = new Map<string, { name: string; pct: string | null }>(
        prices.map((s: any) => [s.code, s]),
      );
      const missing = codes.filter((code) => local.get(code)?.pct == null);
      const fallback = missing.length
        ? await quotes(missing, date).catch(() => null)
        : null;
      const feeds = data.feeds.map((f) => ({
        ...f,
        rows: f.rows.map((s) => {
          if (f.key !== 'east') return s;
          const price = local.get(s.code);
          const external = fallback?.get(s.code);
          return {
            ...s,
            name: price?.name || external?.name || s.name,
            pct: price?.pct != null ? Number(price.pct) : external?.pct ?? null,
          };
        }),
      }));
      return { ...data, feeds, date, active, today, slot, past };
    });
  }
}
