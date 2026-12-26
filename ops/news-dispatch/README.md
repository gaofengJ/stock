# 服务器触发境外资讯采集

生产服务器的 `stock-news-dispatch.timer` 每 5 分钟调用 GitHub `workflow_dispatch`，继续使用标准境外 runner 采集新浪财经和彭博市场。GitHub 自带定时任务也以 5 分钟为目标，错开 2 分钟触发；服务器重启后 systemd 自动恢复调度。

## 专用凭据与部署

在 GitHub 创建 fine-grained token，资源所有者选择 `gaofengJ`，仅选择 `stock` 仓库，Repository permissions 的 Actions 设置为 Read and write。按设定的有效期提前轮换。使用受信任的运维通道在现有生产环境文件中轮换 `NEWS_DISPATCH_TOKEN`，保留切换时间等其他配置，不要提交到代码、聊天或日志。

旧工作流 `news-scheduler.yml` 已停用。生产环境更换凭据时先用 `dispatch.py --check-token` 校验，再启动 `stock-news-dispatch.service` 并检查真实投递。凭据保存在服务器 root 可读的 `/etc/stock-news-dispatch.env`，不会进入后端容器、浏览器或 Docker 镜像。调度程序使用独立系统账号 `stock-news-dispatch`，只写自己的状态目录。

```bash
systemctl list-timers stock-news-dispatch.timer --no-pager
journalctl -u stock-news-dispatch.service --since '30 minutes ago' --no-pager
python3 -B /opt/stock-news/scheduler/dispatch.py --inspect
```

也可以运行工作流的 `inspect` 操作，输出计时器和非敏感状态；`disable` 仅停用服务器计时器，GitHub 自带定时任务继续保留。

## 重试、防重复与告警

调度前检查现有任务，运行或排队中的同一采集任务不会再次触发。systemd oneshot、本地文件锁和 GitHub concurrency 共同防止并行采集。重复手动调用在 4 分钟内被合并；正常每 5 分钟的新轮次不受影响。

只读 API 请求遇到暂时性网络/限流错误时重试。触发 POST 若超时，可能已经启动任务，因此先保存唯一触发标记，后续通过运行记录核实；10 分钟内不盲目重发。下一轮计时器会重试确定失败的请求。认证失效返回明确的 HTTP 状态，轮换 Secret 后重新运行 `deploy`。

检查每个来源快照的真实 `generated_at`，超过 15 分钟输出 `NEWS_ALERT` 到 systemd journal，同时网站来源状态显示“更新延迟”；超过 24 小时仍按原逻辑暂停展示该来源。状态文件 `/opt/stock-news/scheduler/state/status.json` 记录最近触发结果、运行 ID、来源更新年龄和错误，不记录凭据。不发送外部邮件或聊天消息。

采集结果先交付服务器，译文稍后补充；翻译失败仍可阅读原文。传输或源站故障、GitHub 执行器排队仍可能影响更新时间，5 分钟是本机触发频率，不是源站更新或端到端完成的保证。

## 测试

```bash
python3 -m unittest discover -s ops/news-dispatch -p 'test_*.py'
bash -n ops/news-dispatch/install.sh
```

程序兼容生产服务器 Python 3.5，仅使用标准库，不新增数据库、常驻容器或公网接口。

### API 失败恢复

GET 的网络、响应不完整和 JSON 解析失败最多尝试三次，间隔 2、4 秒；权限错误和超大响应不重试。POST 仍只发送一次，不确定结果通过原有 dispatch ID 核对。GET 失败不会清除之前的待确认记录。

`NEWS_API_ERROR` 只记录请求方法、阶段、尝试次数、错误分类、耗时、响应长度和经过格式校验的 GitHub Request ID，不记录凭据、响应正文或原始异常消息。部署验收应观察至少三个自然定时周期，检查每个 dispatch ID 对应的 GitHub run、采集结果和两路资讯的 `generated_at`，并确认重复执行时跳过活动任务或近期触发。
