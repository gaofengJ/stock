const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),ts=require('typescript');
const root=path.join(__dirname,'../src/app/strategy');
function load(name){const out={};const compiled=ts.transpileModule(fs.readFileSync(path.join(root,name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;new Function('exports','require',compiled)(out,id=>id.startsWith('./')?load(id.slice(2)):require(id));return out;}
const {readStrategyOptions,writeStrategyOptions,validStrategyDate}=load('strategy-state');
const {trendDefaults}=load('strategy-options');
const {readStrategyTurnover,turnoverQueryKey}=load('strategy-state');
const {chartPriceView}=load('chart-prices');

test('默认价位取每日实际开高低收，指标和突破位使用同一展示口径，策略数据不被改写',()=>{
 const quote={open:55,close:57.37,high:59.2,low:54,vol:100,preClose:54,pctChg:6.24,amount:1000,turnoverRateTotal:2};
 const data={date:'2026-10-20',basis:'后复权',series:[{date:'2026-10-20',open:85,close:88.6590945945946,high:91.30,low:83,vol:100,quote}],evidence:{breakoutPrice:83.75,breakoutDate:'2026-10-19'}};
 const before=JSON.stringify(data),view=chartPriceView(data,'raw');
 assert.equal(view.basis,'不复权');
 assert.deepEqual([view.series[0].open,view.series[0].close,view.series[0].high,view.series[0].low],[55,57.37,59.2,54]);
 assert.equal(view.evidence.breakoutPrice,Math.round(data.evidence.breakoutPrice*57.37/data.series[0].close*100)/100);
 assert.equal(view.series[0].quote,quote);assert.equal(JSON.stringify(data),before);
 assert.equal(chartPriceView(data,'strategy'),data);
});
test('行情缺失和停牌保留空档，缺少信号日复权锚点不绘制错误突破价',()=>{
 const make=(date,quote)=>({date,open:90,close:90,high:90,low:90,vol:100,quote});
 const rows=[make('A',null),make('B',{open:1,close:1,high:1,low:1,vol:0}),make('C',{open:1,close:NaN,high:1,low:1,vol:100})];
 const view=chartPriceView({date:'missing',basis:'后复权',series:rows,evidence:{breakoutPrice:80}},'raw');
 assert.ok(view.series.every(p=>p.close===null&&p.vol===null));assert.equal(view.evidence.breakoutPrice,undefined);
});

test('换手率按策略独立保存，切换及刷新不会混用门槛',()=>{const query=new URLSearchParams();query.set(turnoverQueryKey('gapThreeUp'),'8');assert.equal(readStrategyTurnover(query,'gapThreeUp'),8);assert.equal(readStrategyTurnover(query,'gapTwoUp'),5);query.set(turnoverQueryKey('gapTwoUp'),'10');const refreshed=new URLSearchParams(query.toString());assert.equal(readStrategyTurnover(refreshed,'gapThreeUp'),8);assert.equal(readStrategyTurnover(refreshed,'gapTwoUp'),10);refreshed.set(turnoverQueryKey('gapThreeUp'),'5');assert.equal(readStrategyTurnover(refreshed,'gapTwoUp'),10);});
test('换手率允许零门槛及两位小数，无效共享参数回到默认5%',()=>{for(const raw of ['NaN','-1','1001','5.001',''])assert.equal(readStrategyTurnover(new URLSearchParams({turnover_gapThreeUp:raw}),'gapThreeUp'),5);assert.equal(readStrategyTurnover(new URLSearchParams('turnover_gapThreeUp=0'),'gapThreeUp'),0);assert.equal(readStrategyTurnover(new URLSearchParams('turnover_gapThreeUp=5.01'),'gapThreeUp'),5.01);});
test('应用参数写入链接后完整恢复，包括false及零容差',()=>{const expected={...trendDefaults,breakoutDays:60,volumeDays:10,volumeMultiple:2.2,fiveMaMode:'current',aboveMa5:true,bullish:false,pullbackBelow:0};const query=new URLSearchParams(writeStrategyOptions(expected));assert.deepEqual(readStrategyOptions(query),expected);});
test('无效共享链接不制造异常参数或真假反转',()=>{const query=new URLSearchParams('breakoutDays=NaN&volumeDays=2.5&volumeMultiple=99&fiveMaMode=bad&aboveMa5=false&bullish=yes&expandingVolume=false&contractionRatio=-1');assert.deepEqual(readStrategyOptions(query),trendDefaults);assert(Object.values(writeStrategyOptions()).every(v=>v===undefined));});
test('日期校验拒绝自动进位和格式错误',()=>{assert.equal(validStrategyDate('2026-02-30'),undefined);assert.equal(validStrategyDate('2026-9-30'),undefined);assert.equal(validStrategyDate('2026-09-30'),'2026-09-30');});

test('只有三个策略提供优化版本，旧链接、未知版本和其他策略使用原版',()=>{
 const {selectedProfile,optimizedProfile}=load('optimized');
 for(const [key,holding,rank,exit] of [['volumeBreakout',3,'lowChange',true],['shadowWrap',5,'lowChange',true],['breakoutPullback',3,'volumeMultiple',false]]){
   const preset=selectedProfile(key,'optimized');
   assert.equal(preset.holding,holding);
   assert.equal(preset.rank,rank);
   assert.equal(Boolean(preset.exit),exit);
   for(const value of [undefined,null,'original','other']) assert.equal(selectedProfile(key,value),undefined);
 }
 for(const key of ['fiveMaUp','gapThreeUp','gapTwoUp','gapThreeHighTurnover','threeDaysHighVol','continuousGap','constructor']){
   assert.equal(optimizedProfile(key),undefined);
   assert.equal(selectedProfile(key,'optimized'),undefined);
 }
});
const {chartSequence,tradingStats,parameterText,parameterChanges}=load('backtest-analysis');
test('成交图按代码和信号日导航，保留首个位置及不同信号日',()=>{
 const a={tsCode:'A',date:'2026-11-30'}, b={tsCode:'B',date:a.date}, c={...a,date:'2026-12-05'};
 const rows=[a,a,b,c,b];
 assert.deepEqual(chartSequence(rows),[a,b,c]);
 assert.equal(rows.length,5);
});
test('收盘仓位含空仓日，盈利因子与连续亏损只统计平仓',()=>{
 const daily=[{assets:100,cash:100},{assets:100,cash:20}];
 const trades=[-3,null,-2,10,-1].map(pnl=>({side:pnl==null?'B':'S',pnl}));
 const r=tradingStats({daily,trades});
 assert.equal(r.maxStreak,2);assert.equal(r.profitFactor,10/6);assert.equal(r.exposure,40);
 assert.equal(tradingStats({daily,trades:[]}).profitFactor,null);
});
test('回测设置比较保留单侧参数并按字段解释枚举',()=>{
 assert.deepEqual(parameterChanges({holding:5,entry:'open'},{holding:5,sector:'I'}),['entry','sector']);
 assert.equal(parameterText('rank','volumeMultiple'),'量比从高到低');
 assert.equal(parameterText('bullish',false),'否');
 assert.equal(parameterText('minAmount',0),'0');
});
test('同策略同版本可套用交易设置，保留当前选股范围和日期',()=>{
 const {savedSettings}=load('backtest-analysis');
 const defaults={capital:100000,holding:5,entry:'open',rank:'amount'};
 const options={...defaults,holding:3,date:'2026-12-25',strategyType:'fiveMaUp',sector:'I'};
 assert.deepEqual(savedSettings(options,'fiveMaUp',false,defaults),{...defaults,holding:3});
 assert.equal(savedSettings(options,'fiveMaUp',true,defaults),undefined);
 assert.equal(savedSettings(options,'volumeBreakout',false,defaults),undefined);
 assert.equal(savedSettings({...options,capital:null},'fiveMaUp',false,defaults),undefined);
});

const {rollingStats,validationParams}=load('backtest-validation');
test('后续验证从最后一个交易日之后开始，移除快捷天数并保留原参数',()=>{
 const options={days:60,date:'2026-02-01',sector:'881123.TI',slippage:0.1,variant:'optimized',strategyType:'fiveMaUp',holding:3};
 const base={options,daily:[{date:'2026-01-30'}]};
 const costs={commission:0.05,slippage:0.2};
 const next=validationParams(base,'forward','2026-02-28',costs);
 assert.deepEqual(next,{date:'2026-02-28',startDate:'2026-01-31',sector:options.sector,slippage:0.1,variant:'optimized',strategyType:'fiveMaUp',holding:3});
 assert.deepEqual(validationParams(base,'cost','2026-02-28',costs),{...options,...costs});
 assert.equal(options.days,60);
 assert.equal(options.slippage,0.1);
});
test('滚动区间按实际相邻收盘计算，基准缺失时不展示跑赢比例',()=>{
 const daily=[100,110,90,121].map((assets,i)=>({assets,date:String(i)}));
 const stats=rollingStats({daily,benchmark:[100,100,85,120]},2);
 assert.equal(stats.count,2);
 assert.equal(stats.positive,50);
 assert.equal(stats.outperform,50);
 assert.equal(stats.worst.from,'0');
 assert.equal(stats.worst.to,'2');
 assert.ok(Math.abs(stats.worst.gain+10)<1e-8);
 assert.equal(rollingStats({daily,benchmark:null},2).outperform,null);
 assert.equal(rollingStats({daily,benchmark:[100,100]},2).outperform,null);
 assert.equal(rollingStats({daily},4),undefined);
});

const {attribution,drawdownPeriod}=load('attribution');
test('盈亏归因按股票合并多次成交，费用和权息不重复计算，未分类行业单列',()=>{
 const daily=[{date:'01',drawdown:0},{date:'02',drawdown:-2},{date:'03',drawdown:-1},{date:'04',drawdown:0},{date:'05',assets:1030,positions:{A:10,B:3},drawdown:-1}];
 const base={daily,names:{A:'甲',B:'乙'},options:{capital:1000},
 trades:[
  {code:'A',date:'01',side:'B',fee:1,signal:'00'},
  {code:'A',date:'02',side:'S',fee:1,pnl:25,signal:'00'},
  {code:'A',date:'03',side:'B',fee:1,signal:'02'},
  {code:'B',date:'04',side:'B',fee:1,signal:'03'},
 ],
 openPositions:{A:{marketValue:515,pnl:10},B:{marketValue:103,pnl:-5}},
 industries:{A:{name:'银行',code:'881001.TI'},B:null}};
 const {rows,top,averageDays}=attribution(base,'stock');
 assert.equal(averageDays,2);
 assert.equal(top.key,'A');
 assert.equal(top.weight,50);
 assert.equal(rows[0].realized,25);
 assert.equal(rows[0].net,35);
 assert.equal(rows[0].fee,3);
 assert.equal(rows[0].signal,'02');
 assert.equal(rows[1].contribution,-0.5);
 assert.equal(attribution(base,'industry').rows[1].name,'未分类');
 assert.equal(attribution({...base,openPositions:undefined},'stock').rows[0].net,null);
 assert.deepEqual(drawdownPeriod(daily),{current:1,longest:2});
});
test('行业合计按金额和期末市值汇总，持仓未平不计算持有日数',()=>{
 const industry={name:'银行',code:'881001.TI'};
 const report={daily:[{date:'01',assets:1000,positions:{A:1,B:2}}],names:{},options:{capital:1000},
  trades:['A','B'].map(code=>({code,side:'B',date:'01',fee:2})),
  openPositions:{A:{marketValue:200,pnl:3},B:{marketValue:300,pnl:-3}},industries:{A:industry,B:industry}};
 const {rows,averageDays}=attribution(report,'industry');
 assert.equal(averageDays,null);
 assert.equal(rows.length,1);
 assert.equal(rows[0].weight,50);
 assert.equal(rows[0].net,0);
});
