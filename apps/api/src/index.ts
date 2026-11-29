import 'reflect-metadata';

export { createApiApplication, type CreateApiAppOptions } from './app.factory';
export { AppModule } from './app.module';
export { LocalInvitationEmailAdapter } from './modules/identity/infrastructure/local-invitation-email.adapter';
export { SupabaseAuthAdminAdapter } from './modules/identity/infrastructure/supabase-auth-admin.adapter';

export { JournalPostingService } from './modules/accounting';
