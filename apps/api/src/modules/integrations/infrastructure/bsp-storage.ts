import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { BSP_MAX_BYTES } from '@erp/contracts';
import { ApiConfigService } from '../../../config/api-config.service';
export const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
@Injectable()
export class BspStorage {
  constructor(private readonly env: ApiConfigService) {}
  private async request(path: string, method: string, body?: Buffer) {
    const origin = this.env.supabaseUrl,
      token = this.env.supabaseServiceRoleKey;
    if (!origin || !token)
      throw new ServiceUnavailableException('Private evidence storage is unavailable');
    return fetch(origin.replace(/\/$/, '') + '/storage/v1/' + path, {
      method,
      headers: {
        apikey: token,
        authorization: 'Bearer ' + token,
        ...(body ? { 'content-type': 'application/octet-stream', 'x-upsert': 'false' } : {}),
      },
      body: body ? new Uint8Array(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
  }
  private async object(key: string) {
    const bucket = encodeURIComponent(this.env.supabaseStorageBucket);
    const response = await this.request('bucket/' + bucket, 'GET');
    if (!response.ok || ((await response.json()) as { public?: boolean }).public !== false)
      throw new ServiceUnavailableException('Private bucket verification failed');
    return 'object/' + bucket + '/bsp/' + key;
  }
  async get(key: string, digest: string) {
    const res = await this.request(await this.object(key), 'GET');
    if (!res.ok || !res.body) throw new ServiceUnavailableException('Private evidence unavailable');
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const item of res.body as unknown as AsyncIterable<Uint8Array>) {
      length += item.byteLength;
      if (length > BSP_MAX_BYTES) throw new ServiceUnavailableException('Invalid evidence size');
      chunks.push(Buffer.from(item));
    }
    const bytes = Buffer.concat(chunks);
    if (sha(bytes) !== digest) throw new ServiceUnavailableException('Evidence checksum mismatch');
    return bytes;
  }
  async put(key: string, digest: string, bytes: Buffer) {
    const path = await this.object(key);
    try {
      await this.request(path, 'POST', bytes);
    } catch {
      /* A lost response can follow a committed immutable upload. */
    }
    await this.get(key, digest);
  }
}
