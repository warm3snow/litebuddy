import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface HelperClientOptions {
  binPath?: string;
  defaultTimeoutMs?: number;
}

export interface HelperCheck {
  accessibility: boolean;
  screenRecording: boolean;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class HelperClient {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private starting: Promise<void> | null = null;
  private readonly timeoutMs: number;

  constructor(private readonly opts: HelperClientOptions = {}) {
    this.timeoutMs = opts.defaultTimeoutMs ?? 15_000;
  }

  resolveBin(): string {
    if (this.opts.binPath) return this.opts.binPath;
    if (process.env.LITEBUDDY_HELPER) return process.env.LITEBUDDY_HELPER;
    const candidates = [
      join(import.meta.dir, '..', '..', '..', 'helper', 'bin', 'litebuddy-helper'),
      join(process.cwd(), 'helper', 'bin', 'litebuddy-helper'),
    ];
    for (const c of candidates) {
      if (existsSync(c)) return c;
    }
    return 'litebuddy-helper';
  }

  private async ensure(): Promise<void> {
    if (this.proc) return;
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null;
      });
    }
    await this.starting;
  }

  private async start(): Promise<void> {
    const bin = this.resolveBin();
    if (!existsSync(bin)) throw new Error(`Helper executable not found: ${bin} (run helper/build.sh first)`);
    const proc = Bun.spawn({
      cmd: [bin],
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
    });
    this.proc = proc;
    void (async () => {
      const stdout = proc.stdout as ReadableStream<Uint8Array>;
      const reader = stdout.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx: number;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line) continue;
            this.onLine(line);
          }
        }
      } catch {
        /* process closed */
      } finally {
        this.proc = null;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('Helper process exited'));
        }
        this.pending.clear();
      }
    })();
  }

  private onLine(line: string): void {
    let msg: { id?: number; ok?: boolean; result?: unknown; error?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof msg.id !== 'number') return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error || 'Helper call failed'));
  }

  async call(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
    try {
      await this.ensure();
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
    const proc = this.proc as unknown as { stdin?: { write(chunk: string): unknown; flush?(): unknown } } | null;
    const stdin = proc?.stdin;
    if (!stdin || typeof stdin.write !== 'function') throw new Error('Helper is not running');
    const id = ++this.seq;
    const limit = timeoutMs ?? this.timeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Helper call timed out: ${method}`));
      }, limit);
      this.pending.set(id, { resolve, reject, timer });
      try {
        stdin.write(JSON.stringify({ id, method, params }) + '\n');
        const flushed = stdin.flush?.();
        if (flushed && typeof (flushed as Promise<unknown>).catch === 'function') {
          (flushed as Promise<unknown>).catch(() => {});
        }
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  check(): HelperCheck {
    const bin = this.resolveBin();
    if (!existsSync(bin)) return { accessibility: false, screenRecording: false };
    try {
      const out = Bun.spawnSync({ cmd: [bin, '--check'], stdout: 'pipe', stderr: 'ignore', timeout: 5000 });
      const parsed = JSON.parse(out.stdout.toString()) as Partial<HelperCheck>;
      return { accessibility: parsed.accessibility === true, screenRecording: parsed.screenRecording === true };
    } catch {
      return { accessibility: false, screenRecording: false };
    }
  }

  close(): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Helper is closed'));
    }
    this.pending.clear();
    try {
      this.proc?.kill();
    } catch {
      /* ignore */
    }
    this.proc = null;
  }
}
