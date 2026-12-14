import { SectionAccessInterceptor } from './authorization/section-access.interceptor';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { RuntimeMetrics } from './runtime-metrics';
import { SupabaseAuthConfigService } from './auth/supabase-auth-config.service';
import { JwtAuthenticationGuard } from './authentication/jwt-authentication.guard';
import { SupabaseJwtVerifierService } from './authentication/supabase-jwt-verifier.service';
import { AuthorizationPolicyService } from './authorization/authorization-policy.service';
import { MfaAssuranceGuard } from './authorization/mfa-assurance.guard';
import { WorkspaceAuthenticatorService } from './authorization/workspace-authenticator.service';
import { PermissionGuard } from './authorization/permission.guard';
import { DatabaseLifecycleService } from './database/database-lifecycle.service';
import { RedisLifecycleService } from './redis/redis-lifecycle.service';
import { SecurityAuditWriterService } from './security/security-audit-writer.service';
import { SupabaseStorageConfigService } from './storage/supabase-storage-config.service';
import { TelemetryLifecycleService } from './telemetry/telemetry-lifecycle.service';
import { ScopeResolutionGuard } from './tenancy/scope-resolution.guard';
import { TenantScopeResolutionService } from './tenancy/tenant-scope-resolution.service';
import { VerifiedWorkspaceContextInterceptor } from './tenancy/verified-workspace-context.interceptor';

@Global()
@Module({
  providers: [
    RuntimeMetrics,
    DatabaseLifecycleService,
    RedisLifecycleService,
    SupabaseAuthConfigService,
    SupabaseStorageConfigService,
    TelemetryLifecycleService,
    SecurityAuditWriterService,
    SupabaseJwtVerifierService,
    TenantScopeResolutionService,
    AuthorizationPolicyService,
    WorkspaceAuthenticatorService,
    // Ordered Global Deny-By-Default Security Pipeline (Phase 03 Sections 9, 13, 17, 24)
    { provide: APP_GUARD, useClass: JwtAuthenticationGuard },
    { provide: APP_GUARD, useClass: ScopeResolutionGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_GUARD, useClass: MfaAssuranceGuard },
    { provide: APP_INTERCEPTOR, useClass: VerifiedWorkspaceContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: SectionAccessInterceptor },
  ],
  exports: [
    RuntimeMetrics,
    DatabaseLifecycleService,
    RedisLifecycleService,
    SupabaseAuthConfigService,
    SupabaseStorageConfigService,
    TelemetryLifecycleService,
    SecurityAuditWriterService,
    SupabaseJwtVerifierService,
    TenantScopeResolutionService,
    AuthorizationPolicyService,
    WorkspaceAuthenticatorService,
  ],
})
export class CoreModule {}
