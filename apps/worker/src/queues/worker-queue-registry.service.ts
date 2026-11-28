import { Injectable } from '@nestjs/common';
import { ERP_QUEUE_NAMES, type WorkerQueueDefinition } from '@erp/contracts';

/**
 * Authoritative BullMQ queue catalogue for the independent worker process (ADR-017, ADR-018).
 * Phase 01 registers definitions & concurrency/retry policies; queue processors activate in Phase 02+.
 */
@Injectable()
export class WorkerQueueRegistryService {
  private readonly definitions: readonly WorkerQueueDefinition[] = [
    {
      name: ERP_QUEUE_NAMES.OUTBOX_DISPATCH,
      description: 'Relays committed PostgreSQL transactional outbox events to domain queues',
      defaultConcurrency: 4,
      maxAttempts: 10,
      backoffDelayMs: 2_000,
      usesWorkerThreads: false,
    },
    {
      name: ERP_QUEUE_NAMES.BSP_IMPORTS,
      description: 'Parses large IATA BSPlink billing files and executes 3-way reconciliation',
      defaultConcurrency: 2,
      maxAttempts: 5,
      backoffDelayMs: 5_000,
      usesWorkerThreads: true,
    },
    {
      name: ERP_QUEUE_NAMES.BANK_RECONCILIATION,
      description: 'Imports bank/gateway statements and runs set-based matching rules',
      defaultConcurrency: 2,
      maxAttempts: 5,
      backoffDelayMs: 5_000,
      usesWorkerThreads: true,
    },
    {
      name: ERP_QUEUE_NAMES.FINANCIAL_REPORTS,
      description: 'Generates asynchronous PDF, Excel, and Year-End Audit Pack exports',
      defaultConcurrency: 2,
      maxAttempts: 3,
      backoffDelayMs: 5_000,
      usesWorkerThreads: true,
    },
    {
      name: ERP_QUEUE_NAMES.EINVOICE_SUBMISSIONS,
      description: 'Submits rate-limited LHDN MyInvois payloads and polls validation states',
      defaultConcurrency: 2,
      maxAttempts: 8,
      backoffDelayMs: 10_000,
      usesWorkerThreads: false,
    },
    {
      name: ERP_QUEUE_NAMES.PAYROLL_RUNS,
      description: 'Processes batch statutory payroll calculations and payslip packages',
      defaultConcurrency: 1,
      maxAttempts: 3,
      backoffDelayMs: 5_000,
      usesWorkerThreads: true,
    },
    {
      name: ERP_QUEUE_NAMES.NOTIFICATIONS,
      description: 'Dispatches approval, BSP deadline, and compliance reminder alerts',
      defaultConcurrency: 5,
      maxAttempts: 5,
      backoffDelayMs: 3_000,
      usesWorkerThreads: false,
    },
  ];

  listQueues(): readonly WorkerQueueDefinition[] {
    return this.definitions;
  }
}
