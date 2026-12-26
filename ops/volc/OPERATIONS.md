# mufengtongxue 运维入口

## 当前生产方式（2026-10-23）

- 正式入口为 `https://stock.mufengtongxue.com`，备案与域名 HTTPS 已启用。IP 保留服务器检查、API 兼容和本机草稿恢复入口；普通网页跳转正式域名。技术博客继续使用 `blog.mufengtongxue.com`。
- 管理员使用 `stock-admin` 的独立 Ed25519 密钥登录并通过 sudo 管理。root 远程登录、SSH 密码登录和键盘交互认证已关闭。CI 的 `stock-deploy` 仍只有受限命令，无 shell、sudo 或 Docker 权限。
- 管理员私钥在操作机的 SSH 目录，绝不进入仓库或 CI。安装与验证工具为 `harden_ssh.py`。先验证第二个独立密钥会话再执行 restrict；云控制台保留恢复途径。
- 生产应用必须同时加载 `compose.app.yaml` 和 `compose.production.yaml`。基础文件关闭采集，生产覆盖文件开启正常定时任务，启动时不触发历史全量导入。
- master 完整 CI 成功后，`volc-registry.yml` 使用同一批测试镜像发布并排队；root worker 检查当前 master SHA、CI、镜像摘要、schema 与本地备份，然后切换应用。失败自动回到上一套镜像；不会回滚业务数据库。
- 运维脚本由 `/opt/stock/ops/current` 指向的提交版本管理。发布和备份共用 `/run/lock/stock-maintenance.lock`。服务器配置变更另存原件与提交摘要，不能把代码合并等同于服务器配置已更新。
- 本地备份只保留两份成功快照，启动至少保留 6 GiB，运行中至少 4 GiB。不要直接 prune Docker 镜像；按 `image_retention.py` 的版本与回滚保护规则处理。
- 用户已明确跳过持续异机备份，不安装 Mac 任务、不新增云存储。健康检查保留 `recurringOffhostVerified=false` 并使用 deferred 策略；本地备份和恢复验证仍保留。
- 健康摘要增加交易日数据、启用新闻源及健康调度器时效。日线在北京时间 22:00 后要求当天已开市交易日的数据；新闻源 30 分钟无成功采集、健康调度器 30 分钟无成功检查均报异常。

### 新闻队列迁移与回退

`NewsIndexQueue1792756800000` 只新增 `t_news_index_queue`，并为未分类近 30 日新闻及近 3 日新闻补入一次性任务。新建、修订与入队在同一事务；分类成功后才确认出队。规则失败保留任务，重复执行可恢复。

必须先通过 MySQL 8.4 集成测试，确认近期本地备份，然后在维护锁下执行此项增量迁移并核验外键、历史记录及待处理数量。旧应用可以继续运行而忽略队列，先迁移再切换新版。应用回退时保留新增队列表及迁移历史，不删新闻，不恢复旧数据库。重新发布旧代码会被迁移列表检查阻止，应按明确的兼容回退操作处理。

### 本地开发与验证

使用仓库 `.nvmrc` 的 Node 24.21.0 和 `packageManager` 的 pnpm 9.15.9，安装源仅用 HTTPS。运行 `pnpm install --frozen-lockfile`，然后分别执行前后端 lint、build 与后端测试。MySQL 集成测试需要独立本地数据库；GitHub CI 提供 MySQL 8.4。CI 另跑静态导出的浏览器回归，覆盖登录原路返回、移动布局、图表延迟加载、请求失败恢复及复盘跳转。

## 历史迁移记录（以下描述按记录日期理解）


当前为隔离迁移演练。生产启用前，以迁移执行记录中的验证结果为准。

## 位置和管理方式

| 内容 | 新机位置/入口 |
| --- | --- |
| 容器管理 | Docker Compose；无需Docker管理面板 |
| 发布定义与固定镜像清单 | `/opt/stock/deploy`，`release.env`不含密码 |
| 后端运行配置 | `/etc/stock/runtime.env`，仅root与容器运行用户可读 |
| 数据库 | 独立Compose项目；数据固定在`/srv/stock/mysql` |
| 新闻feed | `/srv/stock/news`，后端只读挂载 |
| 后端可查询日志 | `/srv/stock/logs`；保留旧日志快照，并按大小轮转新日志 |
| 本地数据库备份 | `/srv/stock/backups/daily`；最近两份成功快照 |
| 迁移恢复材料 | `/srv/stock/backups/rehearsal-20261014`；原SQL、校验报告及8.0冷备 |
| IP入口与TLS | 宿主机Nginx；`stock-certbot-renew.timer`每4小时检查 |

数据放在宿主机目录，不随应用容器重建消失。MySQL和独立博客各用自己的Compose项目，应用发布只更新指定服务。

## 查看运行状态

```bash
cd /opt/stock/deploy
docker compose --env-file release.env -f compose.app.yaml ps
docker compose --env-file release.env -f compose.database.yaml ps
docker compose --env-file release.env -f compose.blog.yaml ps
docker compose --env-file release.env -f compose.app.yaml logs --tail 100 back
systemctl status stock-certbot-renew.timer
journalctl -u stock-certbot-renew.service --since today
df -h /
```

数据库维护通过容器内客户端读取受限配置文件；公网3306不开放。数据库账号不再和旧机共用，应用账号仅有stock库的数据读写权限。

## 演练与正式运行

演练固定关闭定时采集、任务恢复、新闻采集和Tushare请求。备份及测试库刷新systemd单元还要求`/etc/stock/production.enabled`存在；迁移过程中不创建该标记、不启用这些定时器。最终一致性同步及旧端停写之后，才能在明确切换步骤中开启新端任务。

IP入口的维护标记是`/srv/stock/state/maintenance`。数据和业务验收前保持该标记；应用就绪检查成功只代表进程可响应，不能代替业务验证。

## 发版与回退

GitHub先测试和构建，再部署同一份已核验镜像。当前大文件使用本机SSH中转；GitHub runner直接SSH传大镜像的速度实测不够好，手动试验入口不等于正式CD已完成。

用户已确认继续使用现有阿里云ACR镜像仓库进行分发，应用和数据库仍运行在火山ECS。GitHub构建并测试镜像，推送候选标签到现有仓库，新机拉取并按摘要核验后部署；不新增火山CR月租。镜像仓库仅用于发版，业务请求和数据库访问不经过阿里云。

`volc-registry.yml`恢复为迁移分支专用的手动入口，仍只发布已通过CI的同一批候选镜像，不改变旧生产标签或旧服务。当前候选镜像已发布并核验，无需重复推送。正式CD触发、受限发布凭据与回退演练尚待完成，不能把候选发布成功当作生产CD完成。新机已加载的固定镜像不依赖仓库持续在线。

异机备份优先评估火山TOS，域名与DNS按备案和切换计划迁入火山；这些尚未完成，不能当作当前已启用能力。

发布清单分别记录应用commit、镜像ID和运维定义版本。Docker29导入旧格式镜像归档时，manifest ID可能变化；必须验证归档SHA256及config.digest后，记录服务器实际固定ID。

MySQL引擎升级和数据库DDL不属于普通应用发版。备份及后续发布/迁移统一使用`/run/lock/stock-maintenance.lock`互斥。MySQL升级前保留字节对比通过的8.0冷备压缩包，原始5.7 SQL同时保留在新机和操作机。

冷备回退仅适用于尚未接收新业务写入的演练，或已经明确恢复点的恢复操作。开始接收新写入后，直接恢复旧冷备会丢失之后的数据；应先保全最新状态并制定同步方案。

## 备份与待收尾事项

`backup_database.py`使用single-transaction生成stock一致性备份，校验gzip和SHA256后才登记成功、轮转较旧快照；空间不足时保留已有备份并报错。恢复验证另行执行，不能只凭压缩包校验宣称可恢复。

生产备份修复时使用 `backup_database.py --keep-all` 保留现有快照。备份遇到维护锁会等待最多10分钟；服务失败后15分钟重试，仍使用同一个维护锁，不绕过发布或备份互斥。

`verify_live_backup.py /srv/stock/backups/daily/<快照目录>` 可在生产运行期间验证新备份。它核验压缩包SHA256，在使用相同MySQL镜像、无网络且没有生产目录挂载的独立容器中完整恢复，核对备份中的表集合，逐表执行CHECK TABLE、COUNT和CHECKSUM。报告中的行数及校验和属于恢复快照，不代表与仍在写入的生产库逐行比较。成功后仅移除本次创建的验证容器及其数据，保留恢复报告；失败时停止验证容器并保留诊断材料。旧的 `verify_backup_restore.py` 仍仅用于隔离停写演练，不可解除保护后直接用于生产。

自动异机备份、告警接收渠道、正式CD发布/回退演练及域名接入备案尚需收尾。本地备份和binlog都位于同一块40G磁盘，不能代替异机备份。临时迁移SSH授权在迁移完成后移除。

## 本次演练验收与调度准备（2026-10-14）

生产快照53张表、10,854,411行已在8.0恢复，并升级至8.4.11；逐表行数、CHECKSUM及列定义一致，28条迁移历史保持不变。升级前冷备已与停止状态的数据目录逐字节比较。原始SQL完成SHA256/gzip校验，不能把这份04:19的演练快照当作切换时的最新生产数据。

应用23项API检查已通过，包括注册/登录/退出、权限、股票/行情/新闻、后台日志、文章鉴权、笔记冲突及图片往返。HTTPS IP浏览器完成首页、非空行情、登录、刷新保持会话及退出；验收用临时账号和维护通行入口已清理，普通公网请求恢复503。手机视口验收仍待完成。

备份、测试库刷新和新闻dispatch的systemd单元已安装但未启用。测试库另有`/opt/stock-test/PAUSED`保护；新闻dispatch还要求`/etc/stock/news-delivery-ready`，只有GitHub采集投递目标验证为新机后才可创建。新机dispatch使用`--feeds /srv/stock/news`；独立服务用户通过目录/文件ACL仅读取feed，不加入后端凭据所在组。后续原子替换feed时需保留此读取ACL。旧服务与任务保持运行。

### Backup failure detection

`stock-backup-health.timer` checks every 15 minutes after cutover; keep it disabled
while `/etc/stock/production.enabled` is absent. It checks the latest completed
archive's metadata and size, a 36-hour freshness limit, abandoned partial dumps,
the backup service result, the enabled backup timer, and a 6 GiB backup-start free-space reserve.
The check does not rehash 1+ GiB every 15 minutes; backup creation/restore validation
provides that proof. A failure returns nonzero, appears in the systemd journal, and
writes a private `/srv/stock/state/backup-health.json` for the migration monitor.
`backup_health.py --audit` evaluates the same conditions without changing status.
This is local failure detection; an enduring external notification destination and
recurring off-host backup still need to be configured before final acceptance.

The rehearsal application CI runs for application/runtime/topology changes. Python
operations-only changes use `volc-ops.yml`, so they do not rebuild unchanged images.
Manual ACR publication must still identify a successful full application CI run and
its exact SHA; an operations check is not sufficient evidence to publish an image.

### News cutover candidate

`volc-news.yml` preserves Sina/Bloomberg collection, original delivery before CPU
translation, the Argos model/cache, and a separate translated delivery. Its default
is validation only. Production publish requires both master and the server-owned
`/etc/stock-news-delivery.enabled` flag. No root password, uploaded executable,
arbitrary SSH command or database credential is given to the runner.

`stock-news-wakeup.timer` checks the two delivered files every minute. The local
root-owned controller validates each changed file and resets only that source's
`next_attempt`/failure counter through the existing app DB permissions. It requires
both cutover flags and `NEWS_SYNC_ENABLED=true`; unchanged files are ignored and
failed DB updates remain pending for retry. A translated file with the same source
generation time but changed content wakes the source again. The reader and SSH
receiver use the same file lock. New services/timers remain disabled in rehearsal.

At the approved cutover, replace the legacy `bloomberg-news.yml` delivery steps with
this verified candidate, keeping its existing workflow filename because the server
dispatcher targets that filename. Retain its hourly fallback schedule only after
old server dispatch has stopped. Do not add a second scheduled collector. Retire
this validation candidate's migration-branch push trigger after integration. The
existing production workflow remains unchanged until this handover is approved.

### Production news transport

The production `bloomberg-news.yml` signs each feed command (mode, source and
SHA-256 of the body) with the existing restricted upload key. It sends the feed
to the stock domain over HTTPS and falls back to restricted SSH after transient
transport failures. Signature or feed rejection and receipt mismatches fail
the affected delivery. The workflow still checks both original feeds separately.

Before activating this workflow, install `news_http_receiver.py` and
`feed_receiver.py` in `/usr/local/lib/stock-news/` as root-owned files. Put the
existing upload key's public part in `/etc/stock-news-http-signers` with principal
`stock-news-ci`, restricted to namespace `stock-news-delivery-v1`. Install and
enable `stock-news-http.service`. Apply the news location and rate zone from
`nginx.domain.conf`; run `nginx -t` before reloading Nginx. The receiver binds
loopback and runs as the same restricted user as the SSH receiver. Both paths
use the same publish flag, lock, validation and atomic file replacement.

Run `volc-news-check.yml` to exercise signed HTTPS and SSH in validate mode.
For production, check the transport and checksummed receipts in the next
server-dispatched run, then check the corresponding wakeup in
`journalctl -u stock-news-wakeup.service`. To roll back the host, restore the
previous Nginx config, reload it after `nginx -t`, and stop the HTTP receiver.
The active workflow will use restricted SSH while the HTTPS upstream is down,
so roll back the workflow before removing the proxy location.

### Explicit writer handover

The base `compose.app.yaml` always disables every writer. Production requires the
additional `-f compose.production.yaml`; it enables normal scheduled collection,
news, admin jobs and Tushare, while keeping `SYNC_ON_STARTUP=false` to prevent a
restart from launching an unsolicited bulk import. Validate resolved topology with
`check_stack.py --env-file release.env --production`. Validation does not start any
container or grant cutover authorization. Merely creating `production.enabled`
does not enable application writers; merely adding the override does not enable
systemd timers. The approved cutover must handle both explicitly, after old writers
are stopped and final data checks pass. This override has not been applied yet.


## 受限正式发布候选（切换前禁用）

`volc-registry.yml`从完整CI成功run取回同批测试镜像，推到既有ACR并生成固定摘要清单；默认仅通过SSH校验请求，不部署。`queue_release=true`只允许master，并要求服务器同时存在`/etc/stock/production.enabled`和`/srv/stock/state/cd.enabled`。切换前不要创建标记或启用`stock-release.timer`；默认分支旧CI还需单独替换，不能直接合并触发旧机发布。

现有stock-deploy密钥由root持有的分派器限定为镜像/新闻/发布数据入口，没有shell或Docker权限。发布请求大小上限16KiB，只允许固定ACR两个仓库的SHA256摘要；最多两项待处理。临时仓库认证仅在`/run/stock-cd`内存文件系统，持久化记录和状态响应不包含凭据。重启丢失待处理请求时应人工核对状态，不自动补发。

root worker复核GitHub完整CI的commit、分支、仓库及成功状态，检查近期备份和恢复证明，拉取并核对镜像ID；候选迁移列表与现库历史必须相同。仅更新back/front、关闭入口后检查健康，失败恢复previous.env及应用版本；失败回退仍异常时保留维护模式。此入口不执行DDL、不恢复数据库。已有版本重复提交返回already-current，不重启服务。代码中的业务变更仍需要正常review；摘要与image-id来源依赖受保护的GitHub CI上传凭据。

2026-10-14用户明确本次暂不配置长期异机备份，后续需要时另接个人电脑。保留本地备份和已验证的迁移副本，不安装个人电脑定时任务，不新增云存储费用。候选外部健康检查显式使用`--offhost-policy deferred`，持续异机缺失作为warning，原证明仍false；本地备份、业务健康和报告时效仍是必需检查。下文较早的长期异机前置要求以本次决定为准。

最终停写还必须覆盖旧机`/etc/cron.d/stock-test-refresh`的每5分钟任务。获准窗口内保存原PAUSED状态，创建`/opt/stock-test/PAUSED`，等待`flock -w 300 /var/lock/stock-test-refresh.lock true`成功，才停止后端和冻结数据库。最终export要求PAUSED存在，并在整个导出期间同时持有发布锁和测试刷新锁；已有刷新未退出时拒绝导出。操作员不要在外层持有同一个发布锁再启动export，以免自锁。回旧服务时只按原状态恢复PAUSED，新机stock_test继续保持独立及PAUSED。

`release_worker.py --rehearsal /run/stock-cd/request.json`默认只预检，要求新机维护且无生产标记；`--apply`才会尝试隔离新机应用更新。正式队列只能由root预装的systemd服务处理，不运行上传脚本。worker与备份、同步共用维护锁；状态位于`/srv/stock/deploy-status`，发布前后清单位于`/opt/stock/deploy/releases/cd-*`。单次请求失败应检查回退结果，不自动重复提交。


## 最终同步工具（需要用户先确认停写窗口）

- `final_export.py`仅适用于旧5.7主机，默认只读预检。显式`--export --window-id YYYYMMDDTHHMMSSZ`要求root持有600权限的`/root/stock-cutover-approved.json`，字段包含对应windowId、oldHost/newHost、stopWritesApproved=true和未来不超过两小时的expiresAtEpoch。授权文件只能在用户明确确认窗口后建立，文件本身不替代用户授权。
- 工具不自动停止服务或设置只读；导出前要求旧stock-back停止、旧新闻service/timer停止、无活跃InnoDB事务、read_only和super_read_only同时开启，以及至少8GiB空间。执行前应记录原开关/定时器/容器状态并检查没有进行中的旧发布或新闻工作流。持有旧发布锁，主库与测试库分别导出，精确计数、内容checksum、列、索引、外键、排序规则及迁移历史入清单，禁止跨库外键/存储对象未经评审直接迁移。
- `final_transfer.py`默认只显示计划。`--transfer`读取同窗口最终导出清单，复用已验证raw基线做rsync差分：旧机→Mac128KiB/s、Mac→新机2MiB/s。保留原本机基线和新的独立最终SQL；目标先验证原预置SHA，再仅将预置raw文件重命名到本窗口目录，避免额外占用4.45GB；in-place传输中间文件不可恢复数据库。仅两份SQL在本机和新机完整SHA通过后写transport-verification.json。
- `final_import.py --window-id ...`默认只检验最终清单/传输证明及SQL计数和SHA。`--apply`还要求新机同窗口root批准文件、维护状态、后端已停、无生产标记和至少4GiB余量。仅替换新机演练stock及stock_test，逐库核验内容/结构；不修改旧库、不启动后端、不启用采集、不改DNS。失败保留SQL及当前失败库供诊断，不自动覆盖重试；任何已存在导出/传输/导入目录都需按记录人工判断，不能换窗口名来绕过失败。
- 停写期间旧数据库必须持续只读。完成所有数据/应用验证前不开放新端；任何恢复旧写入的回滚都会使本次最终快照失效，之后必须使用新批准窗口重新导出。新机开始真实写入后禁止直接切回旧库。

### MySQL 5.7 到8.4的排序规则保全

实测发现仅设置collation-server=utf8mb4_general_ci不足以保留旧mysqldump建表默认值。5.7导出的DEFAULT CHARSET=utf8mb4在8.4会采用default_collation_for_utf8mb4=0900_ai_ci；原演练主库118列、测试库89列存在此差异。最终导入会话显式设为utf8mb4_general_ci，并核验每表/每列排序规则；不将general_ci与0900_ai_ci当作可忽略差异。

独立schema-only探针已验证53+33张表、433+330列按此方式与旧库列定义一致，无业务行导入，探针空库已删除。现有演练库未为此重复恢复，最终导入前仍不能宣称它与5.7源库排序规则一致。版本间只归一化整数显示宽度、DEFAULT_GENERATED展示标记及utf8→utf8mb3命名，其他默认值、可空性、排序规则差异均阻断。后续新迁移DDL须显式声明预期排序规则；本导入会话设置不改变全局数据库变量。

发布接收器以stock-deploy运行，不能遍历保存密码的/etc/stock。它仅检查/srv/stock/state/cd.enabled这个root控制的公开标记；root worker再次同时检查两个开关。不要通过放宽/etc/stock权限使CI账户可读运行凭据。停止生产发布时移除公开cd标记，保证新请求立即拒绝。


## 内容镜像与站外健康检查候选

应用发布可携带现有stock-blog仓库的文章固定摘要和测试image-id；字段缺一或任意其他仓库均拒绝。健康检查包含文章匿名403，失败恢复前一份完整release.env（含ARTICLE_IMAGE），不动数据库。完整CI的文章任务还验证有权限的内容访问、图片/搜索数据权限和后端故障拒绝访问。

stock-health-snapshot.service生成root:root/644的固定无凭据摘要，供受限SSH的`health status`读取；此账号仍无shell、Docker或备份读取权限。snapshot timer候选保持disabled。check_remote_health.py默认只验证隔离状态；--production要求正常入口、DB/backend healthy、有效本地备份和持续异机证明。当前recurringOffhostVerified固定false，等用户指定长期存储再接证明，不能手改true假装已完成。

volc-health.yml失败走GitHub现有工作流通知设置；没有配置新收件人或声称邮件已送达。执行旧机停写和默认分支接管前须核对上述状态。

## 发布镜像空间管理（2026-10-15）

`image_retention.py`只处理既有 ACR 的 stock-back/front/blog 应用镜像，不调用
`docker system prune`、不删除卷或 containerd 底层文件。它从成功生产发布的
`candidate.env`/`previous.env`核对当前版本和上一版本，保护两套完整镜像以及
所有运行/停止容器引用的镜像。回滚清单缺失、摘要未在本机、维护模式或排队发布
都会停止清理；与备份和发布共用 stock-maintenance.lock。

已被新版本取代且不再受保护的成功发布镜像可清除；未记录的候选镜像按本机首次
发现时间保留24小时用于排障。不要使用镜像 Created 判断年龄：可复现构建将其
设为 epoch 0。未知仓库、额外别名、无标签镜像及其他服务保持不变。

安装 root 管理的脚本及 stock-image-retention.service/timer 后，先运行
`python3 -B /opt/stock/deploy/image_retention.py`预览，再启用 timer（每15分钟）。
结果保存在 `/srv/stock/deploy-status/image-retention.json`；暂停可停用 timer。
回滚材料保留不等于数据库回滚：新库接收真实写入后，不得恢复旧库替代当前数据。

文章构建把 imgs 独立成稳定的 COPY --link 层；页面和搜索索引分层，构建副本统一
时间戳/权限，SOURCE_DATE_EPOCH=0，发布标签置于 COPY 之后。CI以三次无缓存构建
验证改版本号/改页面不会重建图片层，并逐文件核对最终镜像路径和 SHA256。
原始图片不压缩、不删除，鉴权规则不变。最初一次新分层发布仍需保留上一份旧格式
镜像；两代都采用新格式后才能充分共享图片层。图片本身更新仍可能产生新层，
本机制限制历史版本数量，不保证业务内容永不增长。

## 资讯 SSH 连接保护（2026-10-16）

`upload_news.py`只对已识别的 SSH 连接超时/关闭/重置等传输故障退避重试，
最多4次、总预算90秒。主机指纹、凭据、内容校验或接收端拒绝不重试；
每次重放相同字节并核对来源、SHA256和发布模式回执。接收器原子替换且拒绝
旧时间戳覆盖新数据。工作流按来源报告实际采集和投递状态，原文失败仍使作业失败。

`ssh-protection/`为Ubuntu24.04主机配置：每来源最多5个未认证连接，
全局MaxStartups为30:30:60；不修改端口、密码/密钥认证、root登录或120秒等待时间。
Fail2Ban只累计ssh日志的实际Failed password，10分钟8次失败封该来源22端口15分钟，
不封HTTP，也不累计密钥失败或网络断开；禁用新安装包自带的宽泛sshd jail，
只启用stock-sshd-password。正常登录不触发封禁；同一公网IP连续输错密码达到
阈值仍会暂时受限。通过云控制台或保留的已登录会话可执行
`fail2ban-client set stock-sshd-password unbanip <IP>`恢复误操作来源。

部署顺序：
1. 保留已验证的管理员会话；安装发行版fail2ban时先runtime mask其service，
   避免未经验证的默认jail启用。安装不替换SSH，不创建管理员密钥。
2. 复制候选配置到隔离目录，运行`fail2ban-client -c <候选目录> -t`和
   `test_ssh_password_filter.py`，验证真实IPv4/IPv6失败、正常登录与伪造用户名边界。
3. 备份配置和`sshd -T`，设置10分钟自动回滚，失败应停止新fail2ban并移除本次新增文件。
   将连接限制放入`/etc/ssh/sshd_config.d/20-stock-connection-limits.conf`，
   filter和jail分别安装至`/etc/fail2ban/filter.d/`与`jail.d/`。
4. `sshd -t`和Fail2Ban配置校验通过，并确认`sshd -T`仅两项连接限制改变后，
   reload ssh（不restart），解除本次runtime mask并enable/start fail2ban。
5. 用独立的新密码连接及现有CI受限密钥验收，再检查真实GitHub采集、投递回执、
   服务器feed时间戳和应用消费状态。通过后取消自动回滚；不能仅凭原会话可用宣称成功。

服务回滚使用该次部署目录的rollback.sh；该脚本需保留原文件存在性，
仅恢复本次新增的SSH和Fail2Ban设置。工作流可回退对应代码提交；不回退资讯数据。

### Deployment and daily-backup disk policy (2026-10-20)

Application releases (with or without the article image) and daily backups require
6 GiB available before starting. Both reserve 4 GiB while writing. Each Docker
pull samples available space once per second and checks it again on completion;
on low space it terminates the pull client, escalating to kill after 10 seconds,
and refuses the release before any application switch. This is a sampled guard,
not a filesystem quota: writes between samples and daemon cancellation can lag.
`RELEASE_DISK` journal records include initial, minimum observed and final free
bytes, duration and outcome. Existing images/containers are never pruned by the
guard. Docker may retain incomplete cached layers; inspect them separately.

Daily backup streams directly into gzip; on low space the partial archive remains
for inspection, no completion metadata is written and existing backups are kept.
Only a newly validated backup permits normal retention rotation. Backup health
uses the same 6 GiB start threshold; restore/rehearsal and archive-upload limits
are separate and unchanged. The installed backup scripts are separate from the
versioned worker entry point and must be deployed together with this policy change.

## 新浪新闻延迟时的本机补采

主投递仍使用 `bloomberg-news.yml`。新浪补采沿用现有的 `sina_relay.py` 和
`feed_receiver.py`。生产、新闻就绪、投递三个开关都打开时，每小时第 04、09、14 分等
检查新浪快照的 `generated_at`。不足 4 分钟直接跳过。达到 4 分钟才请求公开滚动列表，
交付前再检查一次，使用原接收端的校验、文件锁和原子替换，随后由已有 wakeup 任务入库。
补采不使用 GitHub 凭据，不会更新彭博、译文或掩盖调度故障。切换到批次拉取模式前须停用此计时器。

在生产机从本目录安装或更新，先确认上述两个 Python 模块已经随接收端部署。

```sh
install -o root -g root -m 0644 news_sina_fallback.py /usr/local/lib/stock-news/
install -o root -g root -m 0644 stock-news-sina-fallback.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now stock-news-sina-fallback.timer
journalctl -u stock-news-sina-fallback.service -n 10 -o cat
```

停用时执行 `systemctl disable --now stock-news-sina-fallback.timer`。原调度及入库任务独立运行。

GitHub 自带的 `bloomberg-news.yml` 每小时第 02、07、12 分等请求运行，每 5 分钟一轮。
GitHub 可能延后或跳过计划，检查真实运行时间和两路快照，不以 cron 配置代替交付验收。

## Windows 新闻补采（可选，常规部署不启用）

在已有 `stock-production-admin` SSH 配置、可访问两个公开源的电脑上，用当前登录账号运行
`./Install-DesktopNewsFallback.ps1 -Pythonw <pythonw.exe 的完整路径>`。使用 Python 3.12，
无需第三方依赖。安装脚本复制固定版本的两个采集器和补采脚本到
`%LOCALAPPDATA%\StockNewsFallback`，不复制密钥。升级时先核对源文件和安装路径，
停止任务后仅替换对应脚本，再运行任务验收。

任务 `StockNewsFallback` 在登录时和每 3 分钟检查一次，没有截止日期，仅在当前用户登录期间运行。
它按服务器时间分别检查两路快照。超过 10 分钟或尚无快照才补采，状态不明时不写入。
只走原接收端和投递开关。正常投递恢复就自动跳过。使用本机现有网络设置，
任务运行期间如需补全 HTTPS 代理，只读取系统已启用且无凭据的本机回环代理。
彭博补采仅含原文。切换到批次拉取模式前须停用此任务。

用 `Get-ScheduledTaskInfo -TaskName StockNewsFallback` 查看退出码和下次运行时间。
`%LOCALAPPDATA%\StockNewsFallback\status.json` 只记录最近一次检查、成功交付时间、条数及错误类别，
时间为 UTC。退出码 0 表示两路均已确认新鲜、已完成交付或采集期间主调度已恢复。
在网站来源页另行核对入库时间。停用时执行 `Disable-ScheduledTask -TaskName StockNewsFallback`。

## 新闻批次归档、消费与回退

生产采集工作流 `bloomberg-news.yml` 分别保留新浪、彭博原文和彭博译文七天。只有
master 上的生产投递运行生成可消费的归档。`NEWS_BATCH_PULL_ENABLED=true`
关闭该工作流的直投，清除此变量即可恢复 HTTPS / SSH 投递，归档继续。

火山主机安装 `news_batch_pull.py`、`news_batch_import.cjs` 和 `news_batch_audit.py`
到 `/opt/stock/deploy/`，首次在目标库执行 `news_batch_receipt.sql`，再安装同目录的
`stock-news-batch-pull.service` 和 `.timer`。拉取进度和已下载的待处理文件保存在
`/srv/stock/state/news-batch-pull/`。MySQL 中 `t_news_batch_receipt` 与本批新闻同事务提交。
保留本地队列以便故障恢复。超过 15 分钟的积压会在服务日志产生 `NEWS_BATCH_ALERT`。
中断超过七天时应核查 GitHub 产物过期和本地缓存覆盖情况。

中断演练使用 `--shadow` 和单独的 `stock_news_batch_rehearsal` 库，该模式不发布快照。
暂停演练定时器期间保持 GitHub 采集，恢复后用 `news_batch_audit.py --shadow RUN_ID ...`
从 GitHub 重新下载指定完整轮次的归档，核对逐批回执、文章 ID 全集和重复行。
再用 `news_batch_pull.py --shadow --replay` 重放并复核。上述命令需要与调度服务相同的
GitHub 读取环境；生产核验省略 audit 的 `--shadow`。回退时先恢复直投并核验回执，
再停止拉取定时器，保留回执与队列。
