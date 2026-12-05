import {DemoClient} from '../../src/demo.mjs';

// These tests control turn completion so a slow HTTP request cannot finish the demo turn.
export class OngoingDemoClient extends DemoClient {
 async call(method, params) {
  const result = await super.call(method, params);
  if (method === 'turn/start') {
   for (const timer of this.timers.get(result.turn.id)) clearTimeout(timer);
   this.timers.delete(result.turn.id);
  }
  return result;
 }
}
