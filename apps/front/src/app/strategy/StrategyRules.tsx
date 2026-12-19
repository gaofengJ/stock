'use client';

import { InteractionButton } from '@/components/Interaction';

import { Drawer, Tag } from 'antd';
import { useState } from 'react';
import type { OptimizedProfile } from './optimized';
import { isTrendStrategy, trendDefaults, TrendOptions } from './TrendParameters';

const rules: Record<string, { summary: string; detail: string }> = {
  gapThreeUp: { summary: '向上缺口 + 连续三天收阳', detail: '从跳空日起连续三天收阳。后续低点始终高于跳空前一天最高价，允许部分回补，触及缺口下沿则排除。' },
  gapTwoUp: { summary: '向上缺口 + 连续两天收阳', detail: '从跳空日起连续两天收阳。后续低点始终高于跳空前一天最高价，允许部分回补，触及缺口下沿则排除。' },
  gapThreeHighTurnover: { summary: '向上缺口 + 连续三天高换手', detail: '从跳空日起三天自由流通换手率均超过当前筛选门槛；跳空当天成交额高于前一天。后续低点始终高于跳空前一天最高价，不要求收阳。' },
  threeDaysHighVol: { summary: '连续三天收阳', detail: '连续三个交易日收盘价均高于当日开盘价。不限制量比，不要求形成缺口。' },
  continuousGap: { summary: '连续两次完整向上缺口', detail: '连续两天最低价均高于前一天最高价，不要求收阳。' },
  shadowWrap: { summary: '向上缺口 + 上影反包', detail: '跳空日上影长度大于昨收价的3%；次日收阳且收盘突破跳空日最高价，低点仍高于跳空前一天最高价。' },
};

export default function StrategyRules({
  strategy, profile, options = trendDefaults, minTurnoverRateF = 5,
}: { strategy: string; profile?: OptimizedProfile; options?: TrendOptions; minTurnoverRateF?: number }) {
  const [open, setOpen] = useState(false);
  const trend = isTrendStrategy(strategy);
  const requiresTurnover = !profile && (!trend || strategy === 'volumeBreakout');
  const newRules: typeof rules = {
    volumeBreakout: { summary: `收盘突破前${options.breakoutDays}日高点 + 成交量 ≥ ${options.volumeMultiple}倍均量`, detail: `收盘高于此前${options.breakoutDays}个交易日最高价，成交量至少为此前${options.volumeDays}日均量的${options.volumeMultiple}倍。两项基准均不包含当日。` },
    breakoutPullback: { summary: '放量突破 + 缩量回踩 + 当日收阳回升', detail: `近${options.pullbackDays}个交易日内，最近一次满足放量突破条件的日期作为突破日。至少间隔一个回踩日；当日最低价位于突破位下方${options.pullbackBelow}%至上方${options.pullbackAbove}%之间，突破后收盘均未跌破下方容差。当日收阳、收盘高于昨日及突破位；中间回踩日均量不超过突破日成交量的${Math.round(options.contractionRatio * 100)}%。` },
    fiveMaUp: { summary: `MA5 > MA10 > MA20 > MA60 > MA120，五线均向上${options.fiveMaMode === 'new' ? '，当日新形成' : ''}`, detail: `五条均线按短到长依次排列，且每条均高于上一交易日。${options.fiveMaMode === 'new' ? '只选昨日未满足、今日满足的股票。' : '选择今日满足的股票，展示已持续天数。'}${options.aboveMa5 ? '要求收盘高于MA5。' : ''}${options.bullish ? '要求当日收阳。' : ''}${options.expandingVolume ? `要求当日成交量不低于前${options.volumeDays}日均量的${options.volumeMultiple}倍。` : ''}` },
  };
  const rule = newRules[strategy] || rules[strategy];
  if (!rule) return null;
  return (
    <div className="strategy-rules mb-16">
      <div className="strategy-rules-summary">
        <span className="strategy-rules-label">筛选条件</span>
        <strong>{rule.summary}</strong>
        <div className="strategy-rules-common">
          {profile && <Tag color="blue">{profile.filter}</Tag>}
          <Tag>成交额 &gt; 5000万</Tag>
          {requiresTurnover && <Tag>{`${trend ? '当日' : '每天'}自由流通换手率 > ${minTurnoverRateF}%`}</Tag>}
          <Tag>排除一字涨停</Tag>
          <Tag>{trend ? '当日收盘在上半区' : '末日收盘在上半区'}</Tag>
        </div>
        {profile && <span className="strategy-caption">{`${profile.gate}。按${profile.priority}排序。`}</span>}
      </div>
      <InteractionButton intent="preview" className="strategy-rules-trigger" onClick={() => setOpen(true)}>查看规则</InteractionButton>
      <Drawer title="策略规则" open={open} onClose={() => setOpen(false)} width={480}>
        <div className="strategy-rules-detail">
          <h3>形态条件</h3>
          <p>{rule.detail}</p>
          <h3>成交与价格要求</h3>
          <p>{trend ? '共同条件检查信号日，回踩策略的突破日也需满足。' : '每个形态日成交额均大于5000万元，且排除一字涨停。收盘位置只检查最后一天。'}</p>
          <p>信号日收盘不低于当天最高价与最低价的中点。</p>
          {requiresTurnover && <p>{trend ? `突破当天自由流通换手率必须严格大于${minTurnoverRateF}%；高点及均量参考日不参与该门槛。` : `每个形态日的自由流通换手率都必须严格大于${minTurnoverRateF}%，不要求逐日增加，也不与跳空前的参照日比较。`}</p>}
          {profile && (
            <>
              <p>{profile.filter}</p>
              <h3>优化版择时与排序</h3>
              <p>{`${profile.gate}。市场宽度指有完整10日价格的有效股票中，收盘站上自身10日线的比例。`}</p>
              {strategy === 'volumeBreakout' && (
                <p>昨日涨停股今日涨幅中位数为正时，情绪通过。否则须同时满足涨停数不低于前20日中位数、跌停数不高于前20日中位数、炸板率不高于35%、最高连板至少4板。</p>
              )}
              <p>{`按${profile.priority}排序，同分按代码升序。回测默认优先选择前5只，已有持仓不重复买入。`}</p>
              <h3>默认交易规则</h3>
              <p>{`下一交易日开盘买，买入当天计为第1日，计划第${profile.holding}日收盘卖出。停牌或跌停时顺延。`}</p>
              {profile.exit && (
                <>
                  <p>{profile.exit}</p>
                  <p>一个波动单位为信号日及此前共10日的平均振幅，限制在2%至6%之间，历史不足按4%计算。按收盘盈利峰值计算回吐，启动后盈利归零也会触发卖出，下一可卖日开盘执行。</p>
                </>
              )}
            </>
          )}
          <h3>排除条件</h3>
          <p>排除ST、退市整理及上市初期股票；缺价或历史不足时不参与。</p>
          <h3>计算口径</h3>
          {trend ? (
            <p>
              跨日价格和均线采用后复权行情。
              {profile ? '优化版使用固定的形态参数。' : '回测与历史标记使用策略标准参数。'}
            </p>
          ) : (
            <>
              <p>不要求收盘逐日上涨或成交量逐日增加。跨日价格基准发生变化时不参与。</p>
              <p>{strategy === 'threeDaysHighVol' ? '形态日为连续三个交易日。' : '形态日从首次跳空日开始，不含跳空前的基准日。'}</p>
            </>
          )}
        </div>
      </Drawer>
    </div>
  );
}
