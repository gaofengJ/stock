import { isValidLimit } from '@/modules/source/limit/limit-quality';
/* eslint-disable no-await-in-loop, no-restricted-syntax -- 数据采集按批次串行，遵守同花顺接口限频。 */
import { BadRequestException, Injectable } from '@nestjs/common';
import { Between, DataSource, EntityManager, LessThanOrEqual } from 'typeorm';
import * as dayjs from 'dayjs';
import {
  TusharePaginationError,
  TushareService,
} from '@/shared/tushare/tushare.service';
import { SyncWriteService } from '@/modules/daily-task/sync-write.service';
import { readSnapshot } from '@/modules/daily-task/sync-source.service';
import {
  normalizeDate,
  latestSyncDate,
  automaticSyncRetryBlocked,
  permanentSyncError,
  shanghaiDate,
} from '@/modules/daily-task/sync.utils';
import { TradeCalEntity } from '@/modules/source/trade-cal/trade-cal.entity';
import { DailyEntity } from '@/modules/source/daily/daily.entity';
import { LimitEntity } from '@/modules/source/limit/limit.entity';
import { SyncRunEntity } from '@/modules/daily-task/sync-run.entity';
import { BseMappingEntity } from './market.entity';
import { MarketSyncService } from './market-sync.service';
import {
  SectorEntity,
  SectorDailyEntity,
  SectorMembersEntity,
} from './sector.entity';
import { SectorQueryDto } from './sector.dto';
import { competitionRanks, primarySector, sectorReturn } from './sector.utils';
import { AsyncTtlCache } from '../async-ttl-cache';

type SectorLink = { code: string; name: string; type: 'I' | 'N'; asOf: string };
class MemberCoverageError extends Error {}

@Injectable()
export class SectorService {
  private readonly memberCache = new AsyncTtlCache(30000);

  private readonly boardCache = new AsyncTtlCache(30000);

  private readonly deferredMembers = new Set<string>();

  private readonly archivedMembers = new Set<string>();

  private memberDay = '';

  constructor(
    private db: DataSource,
    private source: TushareService,
    private writes: SyncWriteService,
    private sync: MarketSyncService,
  ) {}

  async enqueue(manager: EntityManager, end: string) {
    if (!this.db.hasMetadata(SectorEntity)) return;
    const start = dayjs(end).subtract(2, 'year').format('YYYY-MM-DD');
    const [failed] = await manager.query(
      "SELECT error,updated_at updatedAt,DATE_FORMAT(end_date,'%Y-%m-%d') endDate FROM t_admin_job WHERE mode='sector' AND actor_id IS NULL AND status='failed' ORDER BY id DESC LIMIT 1",
    );
    if (automaticSyncRetryBlocked(failed, end)) return;
    await manager.query(
      "INSERT INTO t_admin_job(actor_id,actor_name,start_date,end_date,status,active_key,mode,stage) VALUES(NULL,'同花顺板块同步',?,?,'queued','ths-sectors-two-years','sector','等待更新同花顺板块') ON DUPLICATE KEY UPDATE end_date=GREATEST(end_date,VALUES(end_date))",
      [start, end],
    );
  }

  private async catalog(manager: EntityManager, asOf: string) {
    const existing = await manager.findBy(SectorEntity, { active: true });
    const done = await manager.findOneBy(SyncRunEntity, {
      task: 'ths-catalog',
      tradeDate: asOf,
      status: 'success',
    });
    if (existing.length && done) return existing;
    await this.sync.stage(manager, 'ths-catalog', asOf, async () => {
      const rows = readSnapshot(
        await this.source.queryData(
          'ths_index',
          { exchange: 'A' },
          'ts_code,name,count,type',
          5000,
          15000,
        ),
        ['ts_code', 'name', 'type'],
      );
      const selected = rows.filter(
        (r) => primarySector(r as any) && Number(r.count) > 0,
      );
      if (
        !selected.some((r) => r.type === 'I') ||
        !selected.some((r) => r.type === 'N') ||
        new Set(selected.map((r) => r.tsCode)).size !== selected.length
      )
        throw new Error('同花顺分类目录不完整或重复');
      await manager.transaction(async (tx) => {
        await tx.update(SectorEntity, { active: true }, { active: false });
        await tx.upsert(
          SectorEntity,
          selected.map((r) => ({
            tsCode: r.tsCode,
            name: r.name,
            type: r.type,
            count: Number(r.count),
            active: true,
          })),
          ['tsCode'],
        );
      });
    });
    return manager.findBy(SectorEntity, { active: true });
  }

  private async daily(
    manager: EntityManager,
    date: string,
    sectors: SectorEntity[],
  ) {
    if (await this.writes.excluded(manager, date))
      throw new Error('该日受主动删除保护');
    await this.sync.stage(manager, 'ths-daily', date, async () => {
      const response = await this.source.queryData(
        'ths_daily',
        { trade_date: date.replace(/-/g, '') },
        'ts_code,trade_date,open,high,low,close,pre_close,pct_change,vol',
        3000,
        15000,
      );
      const rows = readSnapshot(response, [
        'ts_code',
        'trade_date',
        'open',
        'close',
        'high',
        'low',
      ]);
      if (
        ['pre_close', 'pct_change', 'vol'].some(
          (field) => !response.data?.fields.includes(field),
        )
      )
        throw new Error('同花顺板块日线缺少必需字段');
      const codes = new Set(sectors.map((s) => s.tsCode));
      // 新概念启动前返回基点占位：四价相同且昨收、涨幅、量全空。保留缺失，不伪造零涨幅。
      const selected = rows.filter(
        (r) =>
          codes.has(r.tsCode) &&
          !(
            r.preClose == null &&
            r.pctChange == null &&
            r.vol == null &&
            r.open === r.close &&
            r.open === r.high &&
            r.open === r.low
          ),
      );
      if (
        !selected.length ||
        new Set(selected.map((r) => r.tsCode)).size !== selected.length
      )
        throw new Error('同花顺板块日线为空或重复');
      const values = selected.map((r) => {
        if (r.tradeDate !== date.replace(/-/g, ''))
          throw new Error('同花顺板块日线日期不匹配');
        const data = Object.fromEntries(
          ['open', 'close', 'high', 'low', 'preClose', 'pctChange', 'vol'].map(
            (key) => [
              key,
              r[key] == null || r[key] === '' ? null : Number(r[key]),
            ],
          ),
        ) as SectorDailyEntity['data'];
        if (
          (['open', 'close', 'high', 'low', 'preClose'] as const).some(
            (key) => !Number.isFinite(data[key]) || data[key] <= 0,
          ) ||
          !Number.isFinite(data.pctChange) ||
          !Number.isFinite(data.vol) ||
          data.vol < 0 ||
          data.high < Math.max(data.open, data.close) ||
          data.low > Math.min(data.open, data.close)
        )
          throw new Error('同花顺板块日线数值异常');
        return { tradeDate: date, tsCode: r.tsCode, data };
      });
      await manager.transaction(async (tx) => {
        await tx.delete(SectorDailyEntity, { tradeDate: date });
        await tx.insert(SectorDailyEntity, values);
      });
    });
  }

  // ths_member 现在会返回多日快照。不指定日期会混入历史和下一交易日成分。
  private async memberRows(sector: SectorEntity, date: string) {
    const tradeDate = date.replace(/-/g, '');
    const response = await this.source.queryData(
      'ths_member',
      { ts_code: sector.tsCode, trade_date: tradeDate },
      'trade_date,ts_code,con_code,con_name',
      5000,
      15000,
    );
    const rows = readSnapshot(
      response,
      ['trade_date', 'ts_code', 'con_code', 'con_name'],
      true,
    );
    if (
      rows.some((r) => r.tradeDate !== tradeDate || r.tsCode !== sector.tsCode)
    )
      throw new MemberCoverageError('同花顺成分日期或板块不匹配');
    if (
      rows.some((r) => !/^\d{6}\.(SH|SZ|BJ|NQ)$/.test(r.conCode)) ||
      new Set(rows.map((r) => r.conCode)).size !== rows.length
    )
      throw new MemberCoverageError('同花顺成分代码异常或重复');
    return rows;
  }

  private normalizeMembers(
    rows: Record<string, any>[],
    mapping: Map<string, string>,
  ) {
    const map = new Map<string, { code: string; name: string }>();
    for (const r of rows) {
      // 同花顺少量 A 股概念含新三板成分；平台只统计沪深北 A 股。
      if (!r.conCode.endsWith('.NQ')) {
        const code = mapping.get(r.conCode) || r.conCode;
        map.set(code, { code, name: r.conName });
      }
    }
    return map;
  }

  // 目录家数会滞后于调样。最近三个已发布交易日都要用各自当日的名单核对，
  // 上一日调出的股票不能用今天的成分替代。
  private async confirmVolumes(
    manager: EntityManager,
    sector: SectorEntity,
    asOf: string,
    codes: string[],
    mapping: Map<string, string>,
  ) {
    if (sector.type !== 'N' || codes.length < 20) return false;
    const days: { date: string; volume: string }[] = await manager.query(
      `SELECT DATE_FORMAT(r.trade_date,'%Y-%m-%d') date, b.data->>'$.vol' volume
       FROM (SELECT trade_date FROM t_sync_run
             WHERE task='market' AND status='success'
               AND trade_date BETWEEN DATE_SUB(?, INTERVAL 7 DAY) AND ?
             ORDER BY trade_date DESC LIMIT 3) r
       JOIN t_sync_run s ON s.trade_date=r.trade_date AND s.task='ths-daily' AND s.status='success'
       JOIN t_source_ths_daily b ON b.trade_date=r.trade_date AND b.ts_code=?
       LEFT JOIN t_sync_day_policy p ON p.trade_date=r.trade_date
       WHERE p.trade_date IS NULL ORDER BY r.trade_date DESC`,
      [asOf, asOf, sector.tsCode],
    );
    if (days.length !== 3 || days[0].date !== asOf) return false;
    for (const { date, volume } of days) {
      const target = Number(volume);
      if (!Number.isFinite(target) || target <= 0) return false;
      let dailyCodes = codes;
      if (date !== asOf) {
        const rows = await this.memberRows(sector, date);
        const members = this.normalizeMembers(rows, mapping);
        if (members.size < 20 || members.size !== rows.length) return false;
        dailyCodes = [...members.keys()];
      }
      const [{ n, total }] = await manager.query(
        'SELECT COUNT(*) n, SUM(vol) total FROM t_source_daily WHERE trade_date=? AND ts_code IN (?)',
        [date, dailyCodes],
      );
      const delta = Number(total) - target;
      // 允许每只股票和指数各半手的舍入差，保留原有 2% 超额上限。
      if (
        Number(n) !== dailyCodes.length ||
        !Number.isFinite(delta) ||
        Number(total) <= 0 ||
        delta < -(dailyCodes.length + 1) / 2 ||
        delta > target * 0.02
      )
        return false;
    }
    return true;
  }

  private async members(
    manager: EntityManager,
    sector: SectorEntity,
    asOf: string,
  ) {
    const rows = await this.memberRows(sector, asOf);
    if (!rows.length) {
      if (await this.endedReportConcept(manager, sector, asOf)) return false;
      throw new MemberCoverageError('成分为空，保留已有快照');
    }
    const mapping = new Map(
      (await manager.find(BseMappingEntity)).map((r) => [r.oldCode, r.newCode]),
    );
    const map = this.normalizeMembers(rows, mapping);
    if (
      !map.size ||
      (rows.length < sector.count * 0.8 &&
        (rows.length !== map.size ||
          !(await this.confirmVolumes(
            manager,
            sector,
            asOf,
            [...map.keys()],
            mapping,
          ))))
    )
      throw new MemberCoverageError('成分覆盖不足，保留已有快照');
    await manager.upsert(
      SectorMembersEntity,
      { asOf, tsCode: sector.tsCode, members: [...map.values()] },
      ['asOf', 'tsCode'],
    );
    return true;
  }

  // 财报期概念结束后，目录仍可能保留旧家数。核对历史成分、至少 20 个后续
  // 已发布交易日和源端最后一根日线，不能因一次空响应就跳过活跃板块。
  private async endedReportConcept(
    manager: EntityManager,
    sector: SectorEntity,
    asOf: string,
  ) {
    if (
      sector.type !== 'N' ||
      !/^\d{4}(一季报|中报|三季报|年报)预增$/.test(sector.name)
    )
      return false;
    const [evidence] = await manager.query(
      `SELECT DATE_FORMAT(last_day.d,'%Y%m%d') lastDay, COUNT(*) sessions,
              DATE_FORMAT(MAX(r.trade_date),'%Y-%m-%d') latest
       FROM (SELECT MAX(trade_date) d FROM t_source_ths_daily WHERE ts_code=?) last_day
       JOIN t_sync_run r ON r.trade_date > last_day.d AND r.trade_date <= ?
         AND r.task='ths-daily' AND r.status='success'
       WHERE EXISTS (SELECT 1 FROM t_source_ths_members WHERE ts_code=? AND as_of<?)
       GROUP BY last_day.d`,
      [sector.tsCode, asOf, sector.tsCode, asOf],
    );
    if (
      !evidence ||
      Number(evidence.sessions) < 20 ||
      dayjs(asOf).diff(evidence.latest, 'day') > 7
    )
      return false;
    const history = readSnapshot(
      await this.source.queryData(
        'ths_daily',
        {
          ts_code: sector.tsCode,
          start_date: evidence.lastDay,
          end_date: asOf.replace(/-/g, ''),
        },
        'ts_code,trade_date,vol',
        3000,
        15000,
      ),
      ['ts_code', 'trade_date', 'vol'],
    );
    return (
      history.length === 1 &&
      history[0].tsCode === sector.tsCode &&
      history[0].tradeDate === evidence.lastDay &&
      Number(history[0].vol) > 0
    );
  }

  async batch(start: string, end: string) {
    normalizeDate(start);
    normalizeDate(end);
    return this.writes.withLock(
      async (manager) => {
        const cutoff = latestSyncDate();
        const session = await manager.findOne(TradeCalEntity, {
          where: {
            isOpen: 1,
            calDate: LessThanOrEqual(end < cutoff ? end : cutoff),
          },
          order: { calDate: 'DESC' },
        });
        if (!session) throw new Error('未找到可同步板块成分的交易日');
        const asOf = session.calDate;
        if (await this.writes.excluded(manager, asOf))
          throw new Error('板块成分日期受主动删除保护');
        const sectors = await this.catalog(manager, shanghaiDate());
        const pending: { date: string }[] = await manager.query(
          `SELECT DATE_FORMAT(r.trade_date,'%Y-%m-%d') date FROM t_sync_run r LEFT JOIN t_sync_run s ON s.task='ths-daily' AND s.trade_date=r.trade_date LEFT JOIN t_sync_day_policy p ON p.trade_date=r.trade_date WHERE r.task='market' AND r.status='success' AND r.trade_date BETWEEN ? AND ? AND (s.id IS NULL OR s.status<>'success' OR NOT EXISTS (SELECT 1 FROM t_source_ths_daily b WHERE b.trade_date=r.trade_date)) AND p.trade_date IS NULL ORDER BY IF(s.status='failed',s.updated_at,NULL), r.trade_date DESC`,
          [start, end],
        );
        const snapshots = new Set(
          (
            await manager.find(SectorMembersEntity, {
              where: { asOf },
              select: { tsCode: true },
            })
          ).map((s) => s.tsCode),
        );
        if (this.memberDay !== asOf) {
          this.memberDay = asOf;
          this.deferredMembers.clear();
          this.archivedMembers.clear();
        }
        const missing = sectors
          .filter(
            (s) =>
              !snapshots.has(s.tsCode) && !this.archivedMembers.has(s.tsCode),
          )
          .sort(
            (a, b) =>
              a.type.localeCompare(b.type) || a.tsCode.localeCompare(b.tsCode),
          );
        // 先处理尚未尝试的板块，再重试覆盖或分页异常的名单。配额等全局错误仍立即上报。
        const fresh = missing.filter(
          (s) => !this.deferredMembers.has(s.tsCode),
        );
        const due = fresh.concat(
          missing.filter((s) => this.deferredMembers.has(s.tsCode)),
        );
        const completed: string[] = [];
        const failures: string[] = [];
        // 最新日先发布。成分按源端交易日保存，休市日不生成重复快照。
        const fetchDay = async (date: string) => {
          try {
            await this.daily(manager, date, sectors);
            completed.push(date);
          } catch (e) {
            failures.push(`${date}: ${e.message}`);
          }
        };
        if (pending.length) await fetchDay(pending[0].date);
        if (!failures.some(permanentSyncError)) {
          for (const sector of due.slice(0, 12)) {
            await new Promise((resolve) => {
              setTimeout(resolve, 350);
            });
            try {
              if (await this.members(manager, sector, asOf))
                snapshots.add(sector.tsCode);
              else this.archivedMembers.add(sector.tsCode);
              this.deferredMembers.delete(sector.tsCode);
            } catch (e) {
              if (
                (e instanceof MemberCoverageError ||
                  e instanceof TusharePaginationError) &&
                fresh.length > 12
              ) {
                this.deferredMembers.add(sector.tsCode);
              } else {
                failures.push(`${sector.name}: ${e.message}`);
                if (permanentSyncError(e)) break;
              }
            }
          }
          for (const row of pending.slice(1, due.length ? 3 : 6)) {
            if (failures.some(permanentSyncError)) break;
            await fetchDay(row.date);
          }
        }
        const memberRemaining = sectors.filter(
          (s) =>
            !snapshots.has(s.tsCode) && !this.archivedMembers.has(s.tsCode),
        ).length;
        const daysRemaining = pending.length - completed.length;
        const active = sectors.length - this.archivedMembers.size;
        const stage = [
          `成分 ${active - memberRemaining}／${active} 个板块`,
          `日线待补 ${daysRemaining} 个交易日`,
        ];
        if (this.deferredMembers.size)
          stage.push(`${this.deferredMembers.size} 个板块待复核`);
        if (this.archivedMembers.size)
          stage.push(
            `保留历史成分：${sectors
              .filter((s) => this.archivedMembers.has(s.tsCode))
              .map((s) => s.name)
              .join('、')}`,
          );
        return {
          completed,
          failures,
          remaining: daysRemaining + memberRemaining,
          stage: stage.join('，').slice(0, 255),
          protectedDates: [] as string[],
          calendarReady: true,
        };
      },
      true,
      true,
    );
  }

  async links(codes?: string[], date?: string) {
    if (!this.db.hasMetadata(SectorMembersEntity) || codes?.length === 0)
      return new Map<string, SectorLink[]>();
    const day = date || shanghaiDate();
    const links = await this.memberCache.getOrCreate(`links:${day}`, () =>
      this.buildLinks(day),
    );
    return codes
      ? new Map(
          codes
            .filter((code) => links.has(code))
            .map((code) => [code, links.get(code)!]),
        )
      : new Map(links);
  }

  private async buildLinks(date: string) {
    const [sectors, mappingRows, snapshots] = await Promise.all([
      this.db.manager.find(SectorEntity, {
        where: { active: true },
        select: { tsCode: true, name: true, type: true },
      }),
      this.db.manager.find(BseMappingEntity, {
        select: { oldCode: true, newCode: true },
      }),
      Promise.all([
        this.snapshots(date, undefined, false, 'I'),
        this.snapshots(date, undefined, false, 'N'),
      ]).then((rows) => rows.flat()),
    ]);
    const result = new Map<string, SectorLink[]>();
    const catalog = new Map(
      sectors.filter(primarySector).map((s) => [s.tsCode, s]),
    );
    const mapping = new Map(mappingRows.map((r) => [r.oldCode, r.newCode]));
    const reverse = new Map<string, string[]>();
    mapping.forEach((current, old) =>
      reverse.set(current, [...(reverse.get(current) || []), old]),
    );
    snapshots.forEach((s) => {
      const sector = catalog.get(s.tsCode);
      if (!sector) return;
      const link: SectorLink = {
        code: sector.tsCode,
        name: sector.name,
        type: sector.type,
        asOf: s.asOf,
      };
      s.members.forEach((m) => {
        const aliases = [m.code, ...(reverse.get(m.code) || [])];
        aliases.forEach((code) => {
          result.set(code, [...(result.get(code) || []), link]);
        });
      });
    });
    return result;
  }

  /** A single profile needs matching board labels, not every board's member list. */
  async stockLinks(codes: string[], date: string): Promise<SectorLink[]> {
    if (!this.db.hasMetadata(SectorMembersEntity) || !codes.length) return [];
    return this.memberCache.getOrCreate(
      `stock:${date}:${codes.join(',')}`,
      () =>
        this.db
          .query(
            `SELECT c.ts_code code,c.name,c.type,DATE_FORMAT(s.as_of,'%Y-%m-%d') asOf
         FROM t_source_ths_members s
         JOIN (SELECT ts_code,COALESCE(MAX(CASE WHEN as_of<=? THEN as_of ELSE NULL END),MIN(as_of)) as_of FROM t_source_ths_members GROUP BY ts_code) chosen ON s.ts_code=chosen.ts_code AND s.as_of=chosen.as_of
         JOIN t_source_ths_sector c ON c.ts_code=s.ts_code AND c.active=1
         WHERE (${codes
           .map(
             () =>
               "JSON_SEARCH(s.members,'one',?,NULL,'$[*].code') IS NOT NULL",
           )
           .join(' OR ')})
         ORDER BY c.type,c.ts_code`,
            [date, ...codes],
          )
          .then((rows: SectorLink[]) =>
            rows.filter((row) =>
              primarySector({ tsCode: row.code, type: row.type }),
            ),
          ),
    );
  }

  async decorate<T extends { tsCode?: string; industry?: any }>(
    rows: T[],
    date?: string,
  ): Promise<(T & { industries: SectorLink[]; topics: SectorLink[] })[]> {
    const links = await this.links(
      rows.map((r) => r.tsCode!).filter(Boolean),
      date,
    );
    return rows.map((r) => {
      const classified = links.get(r.tsCode!) || [];
      const industries = classified.filter((s) => s.type === 'I');
      return {
        ...r,
        industry: industries.map((s) => s.name).join('／'),
        industries,
        topics: classified.filter((s) => s.type === 'N'),
      };
    });
  }

  async snapshots(
    date?: string,
    code?: string,
    names?: boolean,
    kind?: 'I' | 'N',
  ) {
    // 使用截至所选日期的最近快照；首次采集以前用最早的可用快照，显式标出成分日期。
    const day = date || shanghaiDate();
    return this.memberCache.getOrCreate(
      `${day}:${code || ''}:${names}:${kind || ''}`,
      async () => {
        const kinds = {
          I: "AND s.ts_code LIKE '881%'",
          N: "AND (s.ts_code LIKE '885%' OR s.ts_code LIKE '886%')",
        };
        let where = '';
        if (kind) where = kinds[kind];
        if (code) where = 'AND s.ts_code=?';
        const rows: {
          tsCode: string;
          asOf: string;
          members?: SectorMembersEntity['members'];
          codes?: string[];
        }[] = await this.db.query(
          `SELECT s.ts_code tsCode,DATE_FORMAT(s.as_of,'%Y-%m-%d') asOf,${
            names
              ? 's.members members'
              : "JSON_EXTRACT(s.members,'$[*].code') codes"
          } FROM t_source_ths_members s JOIN (SELECT ts_code,COALESCE(MAX(CASE WHEN as_of<=? THEN as_of ELSE NULL END),MIN(as_of)) as_of FROM t_source_ths_members GROUP BY ts_code) chosen ON s.ts_code=chosen.ts_code AND s.as_of=chosen.as_of WHERE 1=1 ${where}`,
          [day, ...(code ? [code] : [])],
        );
        return rows.map((row) => ({
          tsCode: row.tsCode,
          asOf: row.asOf,
          members: names
            ? row.members!
            : (row.codes || []).map((memberCode) => ({
                code: memberCode,
                name: '',
              })),
        }));
      },
    );
  }

  async codes(code: string, date?: string) {
    const [snapshot] = await this.snapshots(date, code);
    const codes = new Set(snapshot?.members.map((m) => m.code) || []);
    (await this.db.manager.find(BseMappingEntity)).forEach((r) => {
      if (codes.has(r.newCode)) codes.add(r.oldCode);
    });
    return codes;
  }

  async options() {
    const items = await this.db.manager.findBy(SectorEntity, { active: true });
    const [snapshot] = await this.db.query(
      "SELECT DATE_FORMAT(MAX(as_of),'%Y-%m-%d') asOf FROM t_source_ths_members",
    );
    return {
      items: items
        .filter(primarySector)
        .map((s) => ({ code: s.tsCode, name: s.name, type: s.type })),
      asOf: snapshot?.asOf || null,
    };
  }

  async board(q: SectorQueryDto) {
    return this.boardCache.getOrCreate(JSON.stringify(q), () =>
      this.calculateBoard(q),
    );
  }

  async signalCounts(date: string, hits: Map<string, string[]>) {
    const snapshots = await this.snapshots(date);
    return snapshots.map((snapshot) => {
      const codes = [...new Set(snapshot.members.map((r) => r.code))];
      const strategies = [
        ...new Set(codes.flatMap((code) => hits.get(code) || [])),
      ].map((key) => ({
        key,
        count: codes.filter((code) => hits.get(code)?.includes(key)).length,
      }));
      return {
        code: snapshot.tsCode,
        count: codes.filter((code) => hits.has(code)).length,
        strategies,
      };
    });
  }

  async candidateContext<T extends { tsCode: string }>(
    rows: T[],
    date: string,
  ) {
    if (!rows.length) return rows;
    const decorated = await this.decorate(rows, date);
    const boards = await Promise.all(
      (['I', 'N'] as const).map((kind) =>
        this.board({
          date,
          kind,
          period: 1,
          days: 20,
          scope: 'all',
        } as SectorQueryDto),
      ),
    ).catch(() => null);
    const metrics = new Map(
      (boards || []).flatMap((b) => b.items).map((s) => [s.code, s]),
    );
    return decorated.map((row) => ({
      ...row,
      sectorContextReady: !!boards,
      sectorPerformance: [...row.industries, ...row.topics].map((link) => ({
        ...link,
        day: metrics.get(link.code)?.day ?? null,
        five: metrics.get(link.code)?.five ?? null,
        twenty: metrics.get(link.code)?.twenty ?? null,
        maxHeight: metrics.get(link.code)?.maxHeight ?? null,
      })),
    }));
  }

  private async calculateBoard(q: SectorQueryDto) {
    if (!q.date) throw new BadRequestException('请选择交易日');
    normalizeDate(q.date);
    const { date } = q;
    const sectors = await this.db.manager.findBy(SectorEntity, {
      type: q.kind,
      active: true,
    });
    const calendar = await this.db.manager.find(TradeCalEntity, {
      where: { isOpen: 1, calDate: LessThanOrEqual(q.date) },
      order: { calDate: 'DESC' },
      take: Math.max(q.days === 730 ? 500 : q.days, 60) + 21,
    });
    const dates = calendar.map((r) => r.calDate).reverse();
    const first = dates[0] || q.date;
    // 排行和轮动只需要收盘及涨幅，避免把所有板块的完整 JSON 行情从数据库传回。
    const points: {
      tsCode: string;
      tradeDate: string;
      close: number;
      pctChange: number;
    }[] = await this.db.query(
      `SELECT ts_code tsCode,DATE_FORMAT(trade_date,'%Y-%m-%d') tradeDate,JSON_UNQUOTE(JSON_EXTRACT(data,'$.close')) close,JSON_UNQUOTE(JSON_EXTRACT(data,'$.pctChange')) pctChange FROM t_source_ths_daily WHERE trade_date BETWEEN ? AND ? AND ${
        q.kind === 'I'
          ? "ts_code LIKE '881%'"
          : "(ts_code LIKE '885%' OR ts_code LIKE '886%')"
      }`,
      [dates[Math.max(0, dates.length - 40)] || first, date],
    );
    const chartPoints = q.code
      ? await this.db.manager.find(SectorDailyEntity, {
          where: { tsCode: q.code, tradeDate: Between(first, q.date) },
          order: { tradeDate: 'ASC' },
        })
      : [];
    const byKey = new Map(
      points.map((p) => [
        `${p.tsCode}:${p.tradeDate}`,
        { close: Number(p.close), pctChange: Number(p.pctChange) },
      ]),
    );
    const at = (code: string, tradingDate: string) =>
      byKey.get(`${code}:${tradingDate}`);
    const returns = (code: string, tradingDate: string, period: number) =>
      period === 1
        ? at(code, tradingDate)?.pctChange ?? null
        : sectorReturn(
            at(code, tradingDate)?.close,
            at(code, dates[dates.indexOf(tradingDate) - period])?.close,
          );
    const [members, daily, limits, mapping] = await Promise.all([
      this.snapshots(q.date, undefined, false, q.kind),
      this.db.manager.find(DailyEntity, {
        where: { tradeDate: q.date },
        select: { tsCode: true, close: true, pctChg: true, amount: true },
      }),
      this.db.manager.findBy(LimitEntity, { tradeDate: q.date, limit: 'U' }),
      this.db.manager.find(BseMappingEntity),
    ]);
    const aliases = new Map(mapping.map((r) => [r.oldCode, r.newCode]));
    const canonical = (c: string) => aliases.get(c) || c;
    const stocks = new Map(
      daily
        .filter((r) => Number(r.amount) > 0)
        .map((r) => [canonical(r.tsCode), r]),
    );
    const published = !!(await this.db.manager.findOneBy(SyncRunEntity, {
      task: 'market',
      tradeDate: date,
      status: 'success',
    }));
    const stockDataReady = published && daily.length > 0;
    if (!stockDataReady) stocks.clear();
    const upCodes = new Set(
      stockDataReady ? limits.map((r) => canonical(r.tsCode)) : [],
    );
    const heights = new Map(
      limits
        .filter(isValidLimit)
        .map((r) => [canonical(r.tsCode), r.limitTimes || 0]),
    );
    const totalAmount = [...stocks.values()].reduce(
      (sum, r) => sum + Number(r.amount),
      0,
    );
    const membersByCode = new Map(members.map((s) => [s.tsCode, s]));
    const items = sectors.map((s) => {
      const snapshot = membersByCode.get(s.tsCode);
      const traded =
        snapshot?.members.map((m) => stocks.get(m.code)).filter(Boolean) || [];
      return {
        code: s.tsCode,
        name: s.name,
        type: s.type,
        asOf: snapshot?.asOf || null,
        price: at(s.tsCode, date) || null,
        day: returns(s.tsCode, date, 1),
        five: returns(s.tsCode, date, 5),
        twenty: returns(s.tsCode, date, 20),
        memberCount: snapshot?.members.length ?? null,
        traded: snapshot && stockDataReady ? traded.length : null,
        upRatio: traded.length
          ? (traded.filter((r) => Number(r!.pctChg) > 0).length /
              traded.length) *
            100
          : null,
        limitUp:
          snapshot && stockDataReady
            ? snapshot.members.filter((m) => upCodes.has(m.code)).length
            : null,
        amount:
          snapshot && stockDataReady
            ? traded.reduce((sum, r) => sum + Number(r!.amount), 0) / 100000
            : null,
        amountShare:
          snapshot && stockDataReady && totalAmount > 0
            ? (traded.reduce((sum, r) => sum + Number(r!.amount), 0) /
                totalAmount) *
              100
            : null,
        maxHeight:
          snapshot && stockDataReady
            ? Math.max(
                0,
                ...snapshot.members.map((m) => heights.get(m.code) || 0),
              )
            : null,
      };
    });
    const rankingDates = dates.slice(-20);
    const rotation = rankingDates.map((tradingDate) => {
      const values = sectors.map((s) => ({
        code: s.tsCode,
        value: returns(s.tsCode, tradingDate, q.period),
      }));
      const ranks = competitionRanks(values);
      return {
        date: tradingDate,
        total: ranks.size,
        values: values.map((r) => ({ ...r, rank: ranks.get(r.code) ?? null })),
      };
    });
    const detailSector = sectors.find((s) => s.tsCode === q.code);
    const snapshot = q.code
      ? (await this.snapshots(q.date, q.code, true))[0]
      : undefined;
    const detail = detailSector
      ? {
          code: detailSector.tsCode,
          name: detailSector.name,
          asOf: snapshot?.asOf || null,
          series: chartPoints.map((p) => ({
            date: p.tradeDate,
            ...p.data,
            pctChg: p.data.pctChange,
            amount: 0,
          })),
          members: snapshot
            ? await this.decorate(
                snapshot.members.map((m) => ({
                  tsCode: m.code,
                  name: m.name,
                  close: stocks.get(m.code)?.close ?? null,
                  pctChg: stocks.get(m.code)?.pctChg ?? null,
                  amount: stocks.get(m.code)?.amount ?? null,
                  limitUp: upCodes.has(m.code),
                })),
                q.date,
              )
            : [],
        }
      : null;
    const [job] = await this.db.query(
      "SELECT status,stage,error FROM t_admin_job WHERE mode='sector' ORDER BY id DESC LIMIT 1",
    );
    return {
      date: q.date,
      kind: q.kind,
      period: q.period,
      dates: dates.slice(-(q.days === 730 ? 500 : q.days)),
      items,
      rotation,
      detail,
      job: job || null,
    };
  }
}
