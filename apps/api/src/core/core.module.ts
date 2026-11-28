import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { SupabaseAuthConfigService } from './auth/supabase-auth-config.service';
import { JwtAuthenticationGuard } from './authentication/jwt-authentication.guard';
import { SupabaseJwtVerifierService } from './authentication/supabase-jwt-verifier.service';
import { AuthorizationPolicyService } from './authorization/authorization-policy.service';
import { MfaAssuranceGuard } from './authorization/mfa-assurance.guard';
import { PermissionGuard } from './authorization/permission.guard';
import { DatabaseLifecycleService } from './database/database-lifecycle.service';
import { RedisLifecycleService } from './redis/redis-lifecycle.service';
import { SecurityAuditWriterService } from './security/security-audit-writer.service';
import { SupabaseStorageConfigService } from './storage/supabase-storage-config.service';
import { TelemetryLifecycleService } from './telemetry/telemetry-lifecycle.service';
import { ScopeResolutionGuard } from './tenancy/scope-resolution.guard';
import { TenantScopeResolutionService } from './tenancy/tenant-scope-resolution.service';

@Global()
@Module({
  providers: [
    DatabaseLifecycleService,
    RedisLifecycleService,
    SupabaseAuthConfigService,
    SupabaseStorageConfigService,
    TelemetryLifecycleService,
    SecurityAuditWriterService,
    SupabaseJwtVerifierService,
    TenantScopeResolutionService,
    AuthorizationPolicyService,
    // Ordered Global Deny-By-Default Security Pipeline (Phase 03 Sections 9, 13, 17, 24)
    { provide: APP_GUARD, useClass: JwtAuthenticationGuard },
    { provide: APP_GUARD, useClass: ScopeResolutionGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_GUARD, useClass: MfaAssuranceGuard },
  ],
  exports: [
    DatabaseLifecycleService,
    RedisLifecycleService,
    SupabaseAuthConfigService,
    SupabaseStorageConfigService,
    TelemetryLifecycleService,
    SecurityAuditWriterService,
    SupabaseJwtVerifierService,
    TenantScopeResolutionService,
    AuthorizationPolicyService,
  ],
})
export class CoreModule {}
