import { Type, Expose, Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { optimizedProfile, DynamicExit } from '../optimized-rules';
import { StrategyFiltersDto } from '../strategy.dto';
import { EStrategyType } from '../strategy.enum';

export class BacktestDto extends StrategyFiltersDto {
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) date: string;

  @IsOptional() @IsIn(['original', 'optimized']) variant?:
    | 'original'
    | 'optimized';

  @IsEnum(EStrategyType) strategyType: EStrategyType;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate?: string;

  @IsOptional() @IsIn([20, 60, 250]) @Type(() => Number) days?: number;

  @IsOptional() @Matches(/^88[156]\d{3}\.TI$/) sector?: string;

  @Type(() => Number) @IsInt() @Min(1000) @Max(100000000) capital = 100000;

  @Type(() => Number) @IsInt() @Min(1) @Max(20) positions = 5;

  @Expose()
  @Transform(({ obj, value }) =>
    obj.variant === 'optimized' && obj.holding === undefined
      ? optimizedProfile(obj.strategyType)?.holding ?? 5
      : value ?? 5,
  )
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(60)
  holding = 5;

  @Expose()
  @Transform(({ obj, value }) =>
    obj.variant === 'optimized' && obj.rank === undefined
      ? optimizedProfile(obj.strategyType)?.rank ?? 'amount'
      : value ?? 'amount',
  )
  @IsIn(['amount', 'turnover', 'change', 'lowChange', 'volumeMultiple'])
  rank: 'amount' | 'turnover' | 'lowChange' | 'volumeMultiple' | 'change' =
    'amount';

  @IsIn(['open', 'close']) entry = 'open';

  @IsIn(['skip', 'reduce']) cashMode = 'skip';

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000000)
  minAmount = 0;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000)
  takeProfit = 0;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  stopLoss = 0;

  // Rates are percentages on both sides of the HTTP boundary.
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(0)
  @Max(5)
  commission = 0.025;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000)
  minimum = 5;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(0)
  @Max(5)
  stamp = 0.05;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(0)
  @Max(5)
  transfer = 0.001;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(0)
  @Max(10)
  slippage = 0.1;
}
export type Actions = Record<string, Record<string, [number, number, number]>>;
export interface Replay {
  days: string[];
  previous: string;
  options: BacktestDto;
  codes: string[];
  prices: Record<string, Record<string, number[]>>;
  top: string[][];
  actions: Actions;
  dynamicExit?: DynamicExit;
  volatilityBps?: Record<string, Record<string, number>>;
}
