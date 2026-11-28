import { Injectable } from '@nestjs/common';
import {
  MAX_SIGNED_URL_TTL_SECONDS,
  type DependencyCheckResult,
  type DocumentStorageConfigContract,
} from '@erp/contracts';
import { ApiConfigService } from '../../config/api-config.service';

/**
 * Phase 01 Supabase Private Document Storage configuration foundation (ADR-019, MED-01).
 * Honestly reports 'configured' (not 'up') when only static env values are present.
 */
@Injectable()
export class SupabaseStorageConfigService {
  private readonly contract: DocumentStorageConfigContract;

  constructor(config: ApiConfigService) {
    const supabaseUrl = config.supabaseUrl;
    this.contract = {
      supabaseUrl,
      privateBucketName: config.supabaseStorageBucket,
      maxSignedUrlTtlSeconds: MAX_SIGNED_URL_TTL_SECONDS,
      isConfigured: Boolean(supabaseUrl && config.supabaseStorageBucket),
    };
  }

  getContract(): DocumentStorageConfigContract {
    return this.contract;
  }

  getReadinessStatus(): DependencyCheckResult {
    if (!this.contract.isConfigured) {
      return {
        status: 'unconfigured',
        required: false,
        detail: 'Supabase private storage bucket configuration pending SUPABASE_URL.',
      };
    }

    return {
      status: 'configured',
      required: false,
      detail: 'Private storage bucket configured; live bucket verification activates in Phase 03.',
    };
  }
}
