import { startNdr } from './agent.js';
import { TMS } from './tms.js';

export function startPolling(key) {
  let running = false;
  const poll = async () => {
    if (running) return;
    running = true;
    try {
      for await (const ndr of new TMS(key).openNdrs()) {
        try {
          startNdr(ndr, key);
        } catch (e) {
          console.error('Unable to start NDR conversation:', e.message);
        }
      }
    } catch (e) {
      console.error('NDR polling failed:', e.message);
    } finally {
      running = false;
    }
  };
  void poll();
  const timer = setInterval(poll, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
