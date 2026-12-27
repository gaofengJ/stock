/* eslint-disable no-restricted-syntax, no-continue -- Stream private frames in order. */
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Replay } from './backtest.dto';

type Frame =
  | { missing: [string, string][] }
  | {
      engine: string;
      openPositions: Record<string, { marketValue: number; pnl: number }>;
      daily: { date: string; positions: Record<string, number> }[];
      trades: { date: string; code: string; side: string }[];
      summary: object;
      skips: { date: string; code: string; side: string; reason: string }[];
      actions: unknown[];
    };
type Pending = {
  resolve: (result: Frame) => void;
  reject: (e: Error) => void;
  timeout: NodeJS.Timeout;
};

// The engine uses process-global state. BacktestService serializes calls and never sends code.
@Injectable()
export class EngineService implements OnModuleDestroy {
  private readonly logger = new Logger(EngineService.name);

  private child?: ChildProcessWithoutNullStreams;

  private pending?: Pending;

  private idle?: NodeJS.Timeout;

  private reset(child: ChildProcessWithoutNullStreams) {
    if (this.child !== child) return;
    this.child = undefined;
    clearTimeout(this.idle);
    child.kill('SIGKILL');
    if (this.pending) {
      clearTimeout(this.pending.timeout);
      this.pending.reject(
        new ServiceUnavailableException(
          'RQAlpha 回测未完成，请检查引擎环境和行情后重试',
        ),
      );
      this.pending = undefined;
    }
  }

  private start() {
    const localPython = join(process.cwd(), '../../.tmp/rq-env/bin/python');
    const python =
      process.env.RQALPHA_PYTHON ||
      (process.env.NODE_ENV !== 'production' && existsSync(localPython)
        ? localPython
        : 'python3');
    const child = spawn(
      python,
      ['-u', join(process.cwd(), 'rqalpha-worker', 'worker.py')],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TZ: 'Asia/Shanghai',
          PYTHONNOUSERSITE: '1',
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONUTF8: '1',
          OPENBLAS_NUM_THREADS: '1',
          OMP_NUM_THREADS: '1',
          MKL_NUM_THREADS: '1',
          NUMEXPR_MAX_THREADS: '1',
          MPLBACKEND: 'Agg',
        },
      },
    );
    this.child = child;
    const fail = () => this.reset(child);
    child.once('error', fail);
    child.stdin.on('error', fail);
    child.once('exit', fail);
    this.readErrors(child).catch(fail);
    this.readFrames(child, fail).catch(fail);
    return child;
  }

  private async readErrors(child: ChildProcessWithoutNullStreams) {
    for await (const message of child.stderr)
      this.logger.warn(message.toString().slice(-600));
  }

  private async readFrames(
    child: ChildProcessWithoutNullStreams,
    fail: () => void,
  ) {
    let output = '';
    child.stdout.setEncoding('utf8');
    for await (const chunk of child.stdout) {
      if (this.child !== child) return;
      output += chunk;
      if (output.length > 12_000_000 || !this.pending) {
        fail();
        return;
      }
      if (!output.endsWith('\n')) continue;
      try {
        const frame = JSON.parse(output);
        output = '';
        if (
          !Array.isArray(frame.missing) &&
          (!frame.summary ||
            !Array.isArray(frame.daily) ||
            !Array.isArray(frame.trades))
        ) {
          fail();
          return;
        }
        clearTimeout(this.pending.timeout);
        this.pending.resolve(frame);
        this.pending = undefined;
        this.idle = setTimeout(fail, 600000);
        this.idle.unref();
      } catch {
        fail();
      }
    }
  }

  run(input: Replay) {
    if (this.pending)
      throw new ServiceUnavailableException('回测引擎忙，请稍后重试');
    const payload = JSON.stringify(input);
    clearTimeout(this.idle);
    const child = this.child || this.start();
    return new Promise<Frame>((resolve, reject) => {
      this.pending = {
        resolve,
        reject,
        timeout: setTimeout(() => this.reset(child), 90000),
      };
      child.stdin.write(`${payload}\n`);
    });
  }

  onModuleDestroy() {
    if (this.child) this.reset(this.child);
  }
}
