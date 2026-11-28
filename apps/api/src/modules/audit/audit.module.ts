import { Module } from '@nestjs/common';
import { SecurityAuditQueryService } from './application/security-audit-query.service';
import { SECURITY_AUDIT_REPOSITORY } from './application/security-audit-repository.port';
import { PrismaSecurityAuditRepository } from './infrastructure/prisma-security-audit.repository';
import { SecurityAuditController } from './presentation/security-audit.controller';

@Module({
  controllers: [SecurityAuditController],
  providers: [
    SecurityAuditQueryService,
    {
      provide: SECURITY_AUDIT_REPOSITORY,
      useClass: PrismaSecurityAuditRepository,
    },
  ],
  exports: [SecurityAuditQueryService],
})
export class AuditModule {}
