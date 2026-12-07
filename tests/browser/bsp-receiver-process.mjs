import { BspWorkerService } from '../../apps/worker/dist/bsp-worker.service.js';

// Run one ordinary compiled receiver cycle in its own process. Killing this process drops
// its SSH connection and renewal timer without graceful release.
class OneCycle extends BspWorkerService {
  async tick() {
    await super.tick();
    this.onModuleDestroy();
    process.send?.({ finished: true }, () => process.disconnect());
  }
}
new OneCycle({ WORKER_MODE: 'active', NODE_ENV: 'test' }).onModuleInit();
