import type { ServerMsg } from './protocol';

export type NotifyMsg = Extract<ServerMsg, { type: 'notify' }>;
export type NotifyInput = Omit<NotifyMsg, 'type'>;

export class Notifier {
  private readonly listeners = new Set<(msg: NotifyMsg) => void>();

  constructor(private readonly broadcast: (msg: ServerMsg) => void = () => {}) {}

  onNotify(fn: (msg: NotifyMsg) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(input: NotifyInput): NotifyMsg {
    const msg: NotifyMsg = { type: 'notify', ...input };
    this.broadcast(msg);
    for (const fn of this.listeners) {
      try {
        fn(msg);
      } catch {
        /* listener error should not break callers */
      }
    }
    return msg;
  }
}
