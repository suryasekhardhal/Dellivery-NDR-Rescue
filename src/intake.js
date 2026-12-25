import { startNdr } from './agent.js';
import { TMS } from './tms.js';
import { logError } from './safety.js';

export function startPolling(key) {
  let running = false;
  const poll = async () => {
    if (running) return;
    running = true;
    try {
      for await (const ndr of new TMS(key).openNdrs()) {
        try {
          await startNdr(ndr, key);
        } catch (e) {
          logError('Unable to start NDR conversation', e);
        }
      }
    } catch (e) {
      logError('NDR polling failed', e);
    } finally {
      running = false;
    }
  };
  void poll();
  const timer = setInterval(poll, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
