export interface OwnedPostgresRelay {
  port: number;
  pause(): Promise<void>;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export function startOwnedPostgresRelay(containerId: string): Promise<OwnedPostgresRelay>;
