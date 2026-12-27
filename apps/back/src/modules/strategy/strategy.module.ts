import { Module } from '@nestjs/common';
import { BacktestService } from './backtest/backtest.service';
import { BacktestDataService } from './backtest/data.service';
import { EngineService } from './backtest/engine.service';

import { WorkbenchModule } from '../basic/workbench/workbench.module';
import { CandidateFinancialService } from './candidate-financial.service';
import { CandidateRiskService } from './candidate-risk.service';
import { ResearchService } from './research.service';
import { StrategyController } from './strategy.controller';
import { OptimizedStrategyService } from './optimized.service';
import { StrategyService } from './strategy.service';
import { StrategyCacheService } from './strategy-cache.service';
import { StrategyReadService } from './strategy-read.service';

const services = [
  StrategyService,
  StrategyCacheService,
  StrategyReadService,
  CandidateFinancialService,
  CandidateRiskService,
];

@Module({
  imports: [WorkbenchModule],
  controllers: [StrategyController],
  providers: [
    ...services,
    ResearchService,
    OptimizedStrategyService,
    BacktestService,
    BacktestDataService,
    EngineService,
  ],
  exports: [...services],
})
export class StrategyModule {}
