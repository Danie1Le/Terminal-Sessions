import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { STOP_SIGNALS, quitOnStopSignal } from './stop-signals';

describe('quitting on a stop signal', () => {
  it.each(['SIGINT', 'SIGTERM'])('quits the app on %s, as Quit does', (signal) => {
    const proc = new EventEmitter();
    let quits = 0;
    quitOnStopSignal(proc, () => quits++);

    proc.emit(signal);

    expect(quits).toBe(1);
  });

  it('listens for exactly SIGINT and SIGTERM', () => {
    expect([...STOP_SIGNALS].sort()).toEqual(['SIGINT', 'SIGTERM']);
  });

  it('ignores other signals', () => {
    const proc = new EventEmitter();
    let quits = 0;
    quitOnStopSignal(proc, () => quits++);

    proc.emit('SIGHUP');

    expect(quits).toBe(0);
  });
});
