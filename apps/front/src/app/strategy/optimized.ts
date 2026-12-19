export interface OptimizedProfile {
  name: string;
  holding: number;
  rank: 'lowChange' | 'volumeMultiple';
  priority: string;
  filter: string;
  gate: string;
  exit?: string;
}

const profiles = new Map<string, OptimizedProfile>([
  ['volumeBreakout', {
    name: '放量突破 B',
    holding: 3,
    rank: 'lowChange',
    priority: '涨幅从低到高',
    filter: '不限制换手率',
    gate: '上证指数站上10日线，市场宽度至少45%，市场情绪通过',
    exit: '亏损达1.5个波动单位止损，盈利达2个单位后回吐1个单位止盈。',
  }],
  ['shadowWrap', {
    name: '上影反包',
    holding: 5,
    rank: 'lowChange',
    priority: '涨幅从低到高',
    filter: '反包日涨幅低于8%，不限换手率',
    gate: '市场宽度至少55%',
    exit: '亏损达0.75个波动单位止损，盈利达1个单位后回吐0.5个单位止盈。',
  }],
  ['breakoutPullback', {
    name: '缩量回踩',
    holding: 3,
    rank: 'volumeMultiple',
    priority: '当日成交量与前5日均量之比从高到低',
    filter: '回踩日涨幅至少5%且未涨停',
    gate: '市场宽度至少55%',
  }],
]);

export const optimizedProfile = (strategy: string) => profiles.get(strategy);

export function selectedProfile(strategy: string, variant: string | null) {
  return variant === 'optimized' ? optimizedProfile(strategy) : undefined;
}

export interface Timing {
  passed: boolean;
  width: number;
  reasons: string[];
  votes?: number;
  premium?: number | null;
  index?: number;
  ma10?: number;
}
