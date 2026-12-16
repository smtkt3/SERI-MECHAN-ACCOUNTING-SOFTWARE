import { DurableObject } from 'cloudflare:workers';
import { deny, handle } from './gateway.ts';
import { containerEnv } from './profile.mjs';

export default { fetch: handle };

// Only the worker has a binding to this object. Every request goes to the web port.
export class MalaysiaStaging extends DurableObject {
  ready;
  async fetch(request) {
    const container = this.ctx.container;
    const image = container?.images.base;
    if (!image?.endsWith('@sha256:' + this.env.RELEASE)) return deny(503);
    try {
      if (!container.running) this.ready = undefined;
      this.ready ??= this.boot(container, image).catch((error) => {
        this.ready = undefined;
        throw error;
      });
      await this.ready;
      const url = new URL(request.url);
      url.protocol = 'http:';
      url.host = 'container';
      const incoming = new Request(url, request);
      incoming.headers.delete('host');
      return await container.getTcpPort(3000).fetch(incoming);
    } catch {
      return deny(503);
    }
  }

  async boot(container, image) {
    if (!container.running) {
      container.start({
        image,
        instance: 'basic',
        enableInternet: true,
        env: containerEnv(this.env),
      });
    }
    await container.setInactivityTimeout(300_000);
    const port = container.getTcpPort(3000);
    const deadline = Date.now() + 35000;
    while (Date.now() < deadline && container.running) {
      try {
        const response = await port.fetch('http://container/sign-in', {
          redirect: 'manual',
          signal: AbortSignal.timeout(1500),
        });
        await response.body?.cancel();
        if (response.status === 200) return;
      } catch {
        // Only the startup probe may be retried.
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error('Staging application unavailable.');
  }
}
