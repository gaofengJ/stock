# 离线策略研究

在独立研究机使用后端同一套 Python 依赖，工作目录为 rqalpha-worker。在线 API 不接收脚本。所有输入、完整逐股结果和认证资料留在私有目录，网页只使用汇总结论。

## 准备一批数据

每个截止日建立独立目录。通过项目已有的环境变量配置只读数据库连接。用二进制管道保存 gzip 输出，Windows 旧版 PowerShell 请用 Python subprocess 的 stdout 文件参数。以下以 2026 年的单年核验为例。

```sh
node research/export.cjs metadata 2026-12-25 > "$DATA/metadata.gz"
node research/export.cjs 2026-01-01 2026-12-25 > "$DATA/2026.gz"
python -m research.supplement "$DATA" 2026-01-01
python -B -m research "$DATA" "$RESULT" --build 2026 --days 117 --warmup 121
```

按交易年分区，全年可拆为按日序排列的 gzip 流再二进制拼接。补数程序仅请求已有 Tushare 权限内的指数、名称、权息及缺失复权快照，使用运行环境的 TUSHARE_CONF_TOKEN。对长窗口从预热期所在年份第一天开始准备，--build 后列出全部年份。分区生成后只读，补数或源版本变动时使用新的数据目录。若已有冻结分区，省略 --build。使用 --days 250 或 500 运行不同周期并指向不同的输出目录。

## 核验

- manifest.json 记录日期、完整参数组、数据与规则版本。同一目录重跑仅执行未完成版本。不能跨批次复用。
- coverage.json 列出逐日股票身份、复权、限价和缺失。differences.json 双向核对原版九规则历史名单。未归因差异和影响交易的缺失必须先处理，不能把未知状态解释成符合条件。
- signals.json 是完整排序名单，unfiltered.json 保留三个优化版本在市场择时前的信号。9 个原版已使用统一成交额排序和 5 日持有，另生成 3 个优化版的 uniform 对照。
- 每个版本的 JSON 含候选前五、未成交、成交和每日资金。资金回放复用网站 RQAlpha 适配器。errors.json 单列未解决的权息或账户问题，部分成功时返回非零退出码。股价基准断点不可擅自按差价分红。
- 复权用于趋势，原始价用于形态和成交。行业分类、按需财务与减持信息不参与默认规则。缺少历史时点数据时不使用今天的资料回填。
- 在 rqalpha-worker 运行 `python -B -m unittest discover`。预热期至少 121 个交易日，信号日收盘后形成名单，次日才允许下单。

## 历史对照

```sh
python -B -m research "$DATA" "$OUT" --days 500 --corrected
python -B -m research.study "$DATA" "$OUT" 500
```

不带 --corrected 时保留网站口径。研究口径单独建目录，先核对五日原始行情的开盘、最高、最低、昨收，再用源日线订正异常收盘及成交。逐股按当日除权参考价链接上次成交的复权价。revisions.json 保存订正记录，differences.json 的差异仅与网站原口径对照。长区间与短区间各自连续回放，单次可设置 1553 日。

study.json 记录次日能否买入、未来多期、分块区间、同日同板同市值和成交额分位的未入选组对照、排名、仓位和净值。review.json 记录九种原版合并名单、36 组双向交集和排序。历史风险公告未进入合并结果。所有收益单位为百分数，增益单位为百分点。

中国重工在 2025-09-16 新股上市时按 0.1339 折股并用中国船舶报价，账本保留原信号码。零股按引擎四舍五入。送股未上市前整笔顺延。顺丰 2024-11-07 合并派付只计一次，宝丰能源 2024-07-24 按中小股东分红。未知的冲突仍需要核实。

## R1 研究顺序

先在不同目录完成 250、500、1553 日的校正批次和 250、500 日网站口径，每个目录均运行 study。网站口径目录命名为 series250 与 series500，校正目录使用 final250、final500 和 final1553。每次研究独立保存根目录，不跨输入摘要复用产物。然后在 rqalpha-worker 依次运行以下命令。

```sh
python -B -m research.baseline "$DATA" "$REPORT"
python -B -m research.trials "$DATA" "$DATA/final500"
python -B -m research.experiments "$DATA" "$DATA/final500"
python -B -m research.validate "$DATA" "$DATA/final500" "$REPORT"
python -B -m research.publish "$DATA" "$REPORT"
```

baseline 和 publish 是 R1 截止日专用报告模板。研究结论按实测撰写，不将该模板用于其他截止日。计算部分与文字分开。experiments 保存每版变体的增删位置，用相应版本的原名单异或 changes 数组还原，位置为窗口内从零起的交易日序号乘股票数量再加代码序号。校验阶段只读训练期确定的配置，资金对照从空仓起跑，标签跨段剔除。每次实验仅汇总 JSON 进入页面，不上传原始行情或逐笔台账。tests 使用 python -B -m unittest discover。
