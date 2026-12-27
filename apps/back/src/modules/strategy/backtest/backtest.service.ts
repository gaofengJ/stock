/* eslint-disable no-await-in-loop, no-restricted-syntax -- Single-worker queue and bounded dividend replay. */
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { TushareService, ITushareData } from '@/shared/tushare/tushare.service';
import { requireProfile } from '../optimized-rules';
import { BacktestDto, Replay } from './backtest.dto';
import { BacktestDataService } from './data.service';
import { EngineService } from './engine.service';

export interface Job {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  message: string;
  percent: number;
  result?: object;
}
interface Entry {
  job: Job;
  key: string;
  expires: number;
}
const fields =
  'ts_code,div_proc,record_date,ex_date,pay_date,div_listdate,cash_div_tax,stk_div';
const compact = (date: string) => date.replace(/-/g, '');

export function resolveAction(
  data: ITushareData,
  code: string,
  date: string,
  previous: string,
): [number, number, number] {
  const events = data.items
    .map((row) =>
      Object.fromEntries(data.fields.map((field, i) => [field, row[i]])),
    )
    .filter(
      (row) =>
        row.ts_code === code &&
        row.div_proc === '实施' &&
        row.ex_date === compact(date),
    );
  const event = events[0];
  const cash = Number(event?.cash_div_tax ?? 0);
  const shares = Number(event?.stk_div ?? 0);
  if (
    events.length !== 1 ||
    event.record_date !== compact(previous) ||
    !Number.isFinite(cash + shares) ||
    cash < 0 ||
    shares < 0 ||
    !(cash + shares > 0) ||
    (cash > 0 && event.pay_date !== event.ex_date) ||
    (shares > 0 && event.div_listdate !== event.ex_date)
  ) {
    throw new ConflictException(
      `${date} ${code} 的除权息信息不完整或到账日期不受支持，无法准确核算，请重试或更换区间`,
    );
  }
  return [cash, shares, Number(event.record_date)];
}

// One outcome per signal. Orders use the preceding close's positions, before exits.
export function traceSignals(
  input: Replay,
  breakdown: Record<string, string[]>[],
  frame: {
    daily: { positions: Record<string, number> }[];
    trades: { side: string; date: string; code: string }[];
    skips: { side: string; date: string; code: string; reason: string }[];
  },
) {
  const outcomes = new Map<string, string>();
  for (const row of frame.skips) {
    if (row.side === 'B') outcomes.set(row.date + row.code, row.reason);
  }
  for (const row of frame.trades) {
    if (row.side === 'B') outcomes.set(row.date + row.code, '买入成交');
  }
  return input.days.map((date, i) => {
    const entry = input.days[i + 1];
    const held = frame.daily[i].positions;
    const groups = { ...breakdown[i] };
    let slots = input.options.positions - Object.keys(held).length;
    for (const code of input.top[i]) {
      let reason: string;
      if (!entry) reason = '区间结束';
      else if (held[code]) reason = '已持有';
      else if (slots === 0) reason = '仓位已满';
      else {
        slots -= 1;
        reason = outcomes.get(entry + code) || '未取得成交记录';
      }
      (groups[reason] ??= []).push(code);
    }
    return { date, entry, groups };
  });
}

@Injectable()
export class BacktestService {
  private readonly logger = new Logger(BacktestService.name);

  private jobs = new Map<string, Entry>();

  private tail: Promise<void> = Promise.resolve();

  private dividends = new Map<
    string,
    { expires: number; data: ITushareData }
  >();

  constructor(
    private market: BacktestDataService,
    private engine: EngineService,
    private source: TushareService,
  ) {}

  start(q: BacktestDto) {
    if (q.variant === 'optimized') {
      const profile = requireProfile(q.strategyType);
      if (q.rank !== profile.rank)
        throw new BadRequestException('优化版使用策略预设排序');
      if (profile.exit && (q.takeProfit || q.stopLoss))
        throw new BadRequestException('该优化版已使用动态止盈止损');
    } else if (q.rank === 'lowChange' || q.rank === 'volumeMultiple')
      throw new BadRequestException('原版不支持该排序');
    const key = JSON.stringify(q);
    const active = [...this.jobs.values()].filter(
      (e) => !Number.isFinite(e.expires),
    );
    const current = active.find((e) => e.key === key);
    if (current) return current.job;
    if (active.length >= 3)
      throw new HttpException(
        '回测队列繁忙，请稍后再试',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    for (const [id, e] of this.jobs)
      if (
        e.expires <= Date.now() ||
        (this.jobs.size >= 8 && Number.isFinite(e.expires))
      )
        this.jobs.delete(id);
    const job: Job = {
      id: randomUUID(),
      status: 'queued',
      message: '等待回测',
      percent: 0,
    };
    const entry = { job, key, expires: Infinity };
    this.jobs.set(job.id, entry);
    this.tail = this.tail.then(async () => {
      try {
        job.status = 'running';
        job.result = await this.compute(q, (message, percent) =>
          Object.assign(job, { message, percent }),
        );
        Object.assign(job, {
          status: 'done',
          message: '回测完成',
          percent: 100,
        });
      } catch (e) {
        job.status = 'failed';
        job.message =
          e instanceof HttpException
            ? e.message
            : '回测无法完成，请检查行情完整性或稍后重试';
        this.logger.warn(
          e instanceof Error ? e.message.slice(0, 240) : '回测执行异常',
        );
      } finally {
        entry.expires = Date.now() + 600000;
        setTimeout(() => this.jobs.delete(job.id), 600000).unref();
      }
    });
    return job;
  }

  read(id: string) {
    const item = this.jobs.get(id);
    if (!item || item.expires <= Date.now())
      throw new NotFoundException('回测任务已过期，请重新运行');
    return item.job;
  }

  private async addActions(input: Replay, missing: [string, string][]) {
    const actions = { ...input.actions };
    for (const [date, code] of missing) {
      const idx = input.days.indexOf(date);
      if (idx < 1 || !input.codes.includes(code) || input.actions[date]?.[code])
        throw new ConflictException('持仓权息信息冲突');
      let cached = this.dividends.get(code);
      if (!cached || cached.expires <= Date.now()) {
        try {
          const data = await this.source.queryLiveData(
            'dividend',
            { ts_code: code },
            fields,
            6000,
            Date.now() + 12000,
          );
          cached = { expires: Date.now() + 3600000, data };
        } catch {
          throw new ConflictException(
            `${code} 分红送转数据暂不可用，请稍后重试`,
          );
        }
      }
      const action = resolveAction(
        cached.data,
        code,
        date,
        input.days[idx - 1],
      );
      if (this.dividends.size >= 500)
        this.dividends.delete(this.dividends.keys().next().value!);
      this.dividends.set(code, cached);
      actions[date] = { ...actions[date], [code]: action };
    }
    return Object.fromEntries(
      Object.keys(actions)
        .sort()
        .map((date) => [date, actions[date]]),
    );
  }

  private async compute(
    q: BacktestDto,
    progress: (message: string, percent: number) => void,
  ) {
    const {
      input,
      names,
      benchmark,
      benchmarks,
      signalCount,
      breakdown,
      dataVersion,
    } = await this.market.load(q, progress);
    // Replaying a dividend can change subsequent share sizing and thus later holdings.
    for (let i = 0; i < 8; i += 1) {
      progress(i ? '正在核对权息和资金变化' : '正在运行 RQAlpha', 86 + i);
      const frame = await this.engine.run(input);
      if (!('missing' in frame)) {
        // RQAlpha can carry a stale mark through a missing bar. Only explicit
        // suspension bars may do that. Verify overnight holdings even on exit days.
        for (const [index, day] of input.days.entries()) {
          const current = frame.daily[index];
          if (current?.date !== day || !current.positions)
            throw new ConflictException(`${day} 缺少持仓快照，无法可靠估值`);
          const prior = frame.daily[index - 1]?.positions || {};
          for (const code of Object.keys({ ...prior, ...current.positions })) {
            if (!input.prices[day][code])
              throw new ConflictException(
                `${day} 缺少 ${code} 日线，无法可靠估值`,
              );
          }
        }
        return {
          ...frame,
          options: q,
          names,
          benchmark,
          benchmarks,
          industries: frame.trades.length
            ? await this.market.industryLabels(
                input.days.at(-1)!,
                new Set(frame.trades.map((t) => t.code)),
              )
            : {},
          signalCount,
          dataVersion,
          rulesVersion: '2026-12-27.1',
          generatedAt: new Date().toISOString(),
          signals: traceSignals(input, breakdown, frame),
        };
      }
      progress(`正在核实 ${frame.missing.length} 条持仓权息记录`, 87 + i);
      input.actions = await this.addActions(input, frame.missing);
    }
    throw new ConflictException('权息复核未完成，请缩短回测区间');
  }
}
