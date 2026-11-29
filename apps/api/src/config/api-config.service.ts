import { Injectable } from '@nestjs/common';
import { type AppEnvConfig, type TrustProxySetting } from '@erp/config';

export const APP_ENV_CONFIG_TOKEN = Symbol('APP_ENV_CONFIG_TOKEN');

@Injectable()
export class ApiConfigService {
  constructor(private readonly env: AppEnvConfig) {}

  get raw(): AppEnvConfig {
    return this.env;
  }

  get nodeEnv(): AppEnvConfig['NODE_ENV'] {
    return this.env.NODE_ENV;
  }

  get isProduction(): boolean {
    return this.env.NODE_ENV === 'production';
  }

  get isHardenedEnv(): boolean {
    return this.env.NODE_ENV === 'staging' || this.env.NODE_ENV === 'production';
  }

  get port(): number {
    return this.env.PORT;
  }

  get host(): string {
    return this.env.HOST;
  }

  get databaseUrl(): string | undefined {
    return this.env.DATABASE_URL;
  }

  get databaseSslRootCertPath(): string | undefined {
    return this.env.DATABASE_SSL_ROOT_CERT_PATH;
  }

  get databasePoolMax(): number {
    return this.env.DATABASE_POOL_MAX;
  }

  get databaseConnectTimeoutMs(): number {
    return this.env.DATABASE_CONNECT_TIMEOUT_MS;
  }

  get databaseStatementTimeoutMs(): number {
    return this.env.DATABASE_STATEMENT_TIMEOUT_MS;
  }

  get databaseQueryTimeoutMs(): number {
    return this.env.DATABASE_QUERY_TIMEOUT_MS;
  }

  get databaseHealthTimeoutMs(): number {
    return this.env.DATABASE_HEALTH_TIMEOUT_MS;
  }

  get redisUrl(): string | undefined {
    return this.env.REDIS_URL;
  }

  get supabaseProjectRef(): string | undefined {
    return this.env.SUPABASE_PROJECT_REF;
  }

  get supabaseUrl(): string | undefined {
    return this.env.SUPABASE_URL;
  }

  get supabaseServiceRoleKey(): string | undefined {
    return this.env.SUPABASE_SERVICE_ROLE_KEY;
  }

  get supabaseAuthIssuer(): string | undefined {
    return this.env.SUPABASE_AUTH_ISSUER;
  }

  get supabaseAuthAudience(): string {
    return this.env.SUPABASE_AUTH_AUDIENCE;
  }

  get supabaseAuthJwksUrl(): string | undefined {
    return this.env.SUPABASE_AUTH_JWKS_URL;
  }

  get supabaseAuthJwksTimeoutMs(): number {
    return this.env.SUPABASE_AUTH_JWKS_TIMEOUT_MS;
  }

  get supabaseAuthClockToleranceSec(): number {
    return this.env.SUPABASE_AUTH_CLOCK_TOLERANCE_SEC;
  }

  get mfaEnforcementMode(): 'enforced' | 'advisory' {
    return this.env.MFA_ENFORCEMENT_MODE;
  }

  get invitationDeliveryMode(): 'local_capture' | 'supabase_admin' {
    return this.env.INVITATION_DELIVERY_MODE;
  }

  get invitationExpiryHours(): number {
    return this.env.INVITATION_EXPIRY_HOURS;
  }

  get supabaseStorageBucket(): string {
    return this.env.SUPABASE_STORAGE_BUCKET;
  }

  get corsAllowedOrigins(): readonly string[] {
    return this.env.CORS_ALLOWED_ORIGINS;
  }

  get swaggerEnabled(): boolean {
    return this.env.SWAGGER_ENABLED;
  }

  get trustProxy(): TrustProxySetting {
    return this.env.TRUST_PROXY;
  }

  get rateLimitMax(): number {
    return this.env.RATE_LIMIT_MAX;
  }

  get rateLimitWindowMs(): number {
    return this.env.RATE_LIMIT_WINDOW_MS;
  }

  get httpConnectionTimeoutMs(): number {
    return this.env.HTTP_CONNECTION_TIMEOUT_MS;
  }

  get httpRequestTimeoutMs(): number {
    return this.env.HTTP_REQUEST_TIMEOUT_MS;
  }

  get httpKeepAliveTimeoutMs(): number {
    return this.env.HTTP_KEEP_ALIVE_TIMEOUT_MS;
  }

  get otelServiceName(): string {
    return this.env.OTEL_SERVICE_NAME;
  }

  get otelEndpoint(): string | undefined {
    return this.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  }
}
