import { Permit } from '@/modules/auth/permissions';
import { Controller, Get, Query, Param, Header } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiResult } from '@/decorators/api-result.decorator';
import { QueryTimeout } from '@/decorators/query-timeout.decorator';
import { Throttle } from '@nestjs/throttler';
import { readThrottleTracker } from '@/modules/auth/read-throttle-tracker';
import { BacktestDto } from './backtest/backtest.dto';
import { BacktestService } from './backtest/backtest.service';

import { CandidateFinancialService } from './candidate-financial.service';
import { CandidateRiskService } from './candidate-risk.service';
import { ResearchService } from './research.service';
import { StrategyService } from './strategy.service';
import { TabItem } from './strategy.entity';
import { StrategyListQueryDto, StrategyChartQueryDto } from './strategy.dto';
import { DailyEntity } from '../source/daily/daily.entity';
import { InsightService } from './insight.service';
import {
  CandidateDetailsDto,
  CandidateFinancialDto,
  CandidateRiskDto,
  InsightDateDto,
  PopularityDto,
} from './insight.dto';

@ApiTags('策略选股')
@Controller('strategy')
export class StrategyController {
  constructor(
    private readonly strategyService: StrategyService,
    private insights: InsightService,
    private financials: CandidateFinancialService,
    private backtests: BacktestService,
    private risks: CandidateRiskService,
    private research: ResearchService,
  ) {}

  @Permit('strategy:read')
  @Get('/research')
  @Header('Cache-Control', 'private, max-age=300')
  researchReport() {
    return this.research.report();
  }

  @Permit('strategy:read')
  @Get('/comparison')
  comparison(@Query() q: InsightDateDto) {
    return this.insights.comparison(q.date);
  }

  @Permit('strategy:read')
  @Get('/candidate-comparison')
  compareCandidates(@Query() q: CandidateDetailsDto) {
    return this.insights.comparison(q.date, q.codes);
  }

  @Permit('strategy:read')
  @Get('/candidate-labels')
  candidateLabels(@Query() q: CandidateDetailsDto) {
    return this.strategyService.labels(q.date, q.codes);
  }

  @Permit('strategy:read')
  @Get('/candidate-financials')
  candidateFinancials(@Query() q: CandidateFinancialDto) {
    return this.financials.list(q.date, q.codes);
  }

  @Permit('strategy:read')
  @Get('/candidate-risks')
  @Throttle({
    default: { limit: 30, ttl: 10000, getTracker: readThrottleTracker },
  })
  candidateRisks(@Query() q: CandidateRiskDto) {
    return this.risks.list(q.date, q.codes, q.detail === 'true');
  }

  @Permit('strategy:read')
  @Get('/candidate-context')
  candidateContext(@Query() q: CandidateDetailsDto) {
    return this.strategyService.context(q.date, q.codes);
  }

  @Permit('strategy:read')
  @Get('/backtest')
  @Header('Cache-Control', 'private, no-store')
  @Throttle({
    default: { limit: 10, ttl: 60000, getTracker: readThrottleTracker },
  })
  @ApiOperation({ summary: '按策略与区间发起只读模拟回测' })
  backtest(@Query() q: BacktestDto) {
    return this.backtests.start(q);
  }

  @Permit('strategy:read')
  @Get('/backtest/:id')
  @Header('Cache-Control', 'private, no-store')
  @Throttle({
    default: { limit: 30, ttl: 10000, getTracker: readThrottleTracker },
  })
  backtestResult(@Param('id') id: string) {
    return this.backtests.read(id);
  }

  @Permit('strategy:read')
  @Get('/popularity')
  popularity(@Query() q: PopularityDto) {
    return this.insights.popularity(q.date, true, q.code, q.latest === 'true');
  }

  @Permit('strategy:read')
  @Get('/tabs-list')
  @ApiOperation({ summary: '策略名称列表' })
  @ApiResult({ type: [TabItem] })
  tabsList() {
    const ret = this.strategyService.navList();
    return ret;
  }

  @Permit('strategy:read')
  @Get('/list')
  @Throttle({
    default: { limit: 15, ttl: 10000, getTracker: readThrottleTracker },
  })
  @QueryTimeout(60000)
  @ApiOperation({ summary: '策略选股结果列表' })
  @ApiResult({ type: [DailyEntity] })
  list(@Query() dto: StrategyListQueryDto) {
    if (dto.variant === 'optimized' && dto.includeTiming)
      return this.strategyService.optimizedSelection(dto);
    const ret = this.strategyService.list(dto);
    return ret;
  }

  @Permit('strategy:read', 'basic:stock', 'review:read')
  @Get('/chart')
  // Continuous stock navigation and prefetch are normal authenticated reads.
  @Throttle({
    default: { limit: 60, ttl: 10000, getTracker: readThrottleTracker },
  })
  @QueryTimeout(60000)
  @ApiOperation({ summary: '选股信号对应的个股日K与成交量' })
  chart(@Query() dto: StrategyChartQueryDto) {
    return this.strategyService.chart(dto);
  }
}
