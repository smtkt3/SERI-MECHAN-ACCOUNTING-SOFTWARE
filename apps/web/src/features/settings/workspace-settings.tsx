'use client';
import { ExceptionPolicyPanel } from '../workspace/exception-policy';
import { IntegrationDirectory } from './integration-directory';
import { SoundSettings } from './sound-settings';
import { ReceiptPricingSettings } from './receipt-pricing-settings';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  myInvoisEnvironmentSchema,
  type MyInvoisEnvironment,
  type SabreConfigurationStatus,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { ExternalLink } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { permissionKey } from '@/entities/company-queries';
import { portalSettingsPath, useCompanyPortalSettings } from '@/entities/company-portal-settings';
import { settingsAccess } from '@/features/workspace/permissions';
import { UsagePanel } from './usage-panel';
import { companyRecords, isBangladesh } from '@/shared/edition';
import { ApiError, erp } from '@/shared/api';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { SettingsDirectory, settingInfo, type SettingLink } from './settings-directory';

const Authenticator = dynamic(() =>
  import('@/features/auth/authenticator').then((module) => module.Authenticator),
);
const Branding = dynamic(() => import('./branding').then((m) => m.Branding));
const BspEvidencePanel = dynamic(() =>
  import('@/features/finance-review/bsp-evidence').then((module) => module.BspEvidencePanel),
);
const PaymentApprovalRules = dynamic(() =>
  import('@/features/finance-review/payment-approvals').then(
    (module) => module.PaymentApprovalRules,
  ),
);
const AccountSecurity = dynamic(() => import('./account-security').then((m) => m.AccountSecurity));
const StaffSettings = dynamic(() =>
  import('./staff-settings').then((module) => module.StaffSettings),
);
const ClientDemoSetting = dynamic(() =>
  import('./client-demo-setting').then((module) => module.ClientDemoSetting),
);
const RefundRuleSettings = dynamic(() =>
  import('./refund-rule-settings').then((module) => module.RefundRuleSettings),
);
const RefundPostingSettings = dynamic(() =>
  import('./refund-posting-settings').then((module) => module.RefundPostingSettings),
);
const WorkspaceAuthenticatorSettings = dynamic(() =>
  import('./workspace-authenticator-settings').then(
    (module) => module.WorkspaceAuthenticatorSettings,
  ),
);

const myInvois = {
  sandbox: {
    name: 'Sandbox',
    portal: 'https://preprod.myinvois.hasil.gov.my/',
    apiHost: 'preprod-api.myinvois.hasil.gov.my',
  },
  production: {
    name: 'Production',
    portal: 'https://myinvois.hasil.gov.my/',
    apiHost: 'api.myinvois.hasil.gov.my',
  },
} as const;

function PortalLink({ href, children }: { href: string; children: string }) {
  return (
    <a className="text-link actions" href={href} target="_blank" rel="noreferrer">
      {children}
      <ExternalLink size={14} aria-hidden="true" />
    </a>
  );
}

function MyInvoisSettings({ onVerify }: { onVerify: () => void }) {
  const { caps, generation, scope } = useCompany();
  const canEdit = caps.permissions.includes('platform.company.update');
  const settings = useCompanyPortalSettings();
  const [draft, setDraft] = useState<{ environment: MyInvoisEnvironment; version: number }>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  const active = settings.data?.myInvoisEnvironment;
  const selected = draft?.environment ?? active;
  const portal = active && myInvois[active];

  async function save() {
    if (!draft || !canEdit || draft.environment === active || saving) return;
    if (!workspaceAssuranceSatisfied(caps)) {
      onVerify();
      return;
    }
    setSaving(true);
    setSaved(false);
    setError(undefined);
    try {
      await erp(
        generation,
        portalSettingsPath,
        scope,
        {},
        {
          method: 'PATCH',
          body: { version: draft.version, myInvoisEnvironment: draft.environment },
        },
      );
      await settings.refetch();
      setDraft(undefined);
      setSaved(true);
    } catch (issue) {
      if (issue instanceof ApiError && issue.code === 'MFA_ASSURANCE_REQUIRED') {
        onVerify();
      } else {
        setError(issue);
        if (issue instanceof ApiError && issue.status === 409) {
          setDraft(undefined);
          await settings.refetch();
        }
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div id="myinvois">
      <Panel title="Portal environment">
        <div className="panel-body stack">
          {settings.isPending && <Notice title="Loading portal settings" />}
          {settings.error && <Failure error={settings.error} />}
          {portal && (
            <>
              <form
                className="finance-review-filters"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <label>
                  MyInvois environment
                  <select
                    aria-label="MyInvois environment"
                    value={selected}
                    disabled={!canEdit || saving}
                    onChange={(event) => {
                      if (!settings.data) return;
                      setDraft({
                        environment: myInvoisEnvironmentSchema.parse(event.target.value),
                        version: draft?.version ?? settings.data.version,
                      });
                      setSaved(false);
                      setError(undefined);
                    }}
                  >
                    <option value="sandbox">Sandbox</option>
                    <option value="production">Production</option>
                  </select>
                </label>
                {canEdit && (
                  <Button type="submit" disabled={saving || selected === active}>
                    Save environment
                  </Button>
                )}
              </form>
              <p role="status">
                {saved ? 'Environment saved. ' : ''}Active environment{' '}
                <strong>{portal.name}</strong>
              </p>
              <div className="actions">
                <PortalLink href={portal.portal}>{`Sign in to MyInvois ${portal.name}`}</PortalLink>
                <PortalLink href="https://sdk.myinvois.hasil.gov.my/">API documentation</PortalLink>
              </div>
              <p className="muted">
                Tax Invoice uses this environment for portal evidence. Direct API connection is
                pending. API host <code>{portal.apiHost}</code>
              </p>
            </>
          )}
          {Boolean(error) && <Failure error={error} />}
        </div>
      </Panel>
    </div>
  );
}

function SabreSettings() {
  const { caps, generation } = useCompany();
  const externalFeeds = !isBangladesh || !companyRecords(generation);
  const canReadSabre = externalFeeds && caps.permissions.includes('travel.ticketing.read');
  const sabre = useCompanyQuery<SabreConfigurationStatus>(
    'travel/ticketing/sabre/configuration',
    {},
    canReadSabre,
  );

  return (
    <div id="sabre">
      <Panel title="Connection status">
        <div className="panel-body stack">
          {canReadSabre && sabre.isPending && <Notice title="Loading Sabre configuration" />}
          {!externalFeeds && <p>No connection available for this company and account.</p>}
          {sabre.error && <Failure error={sabre.error} />}
          {sabre.data && (
            <p>
              {sabre.data.environment === 'CERT'
                ? 'Configured for Certification (CERT)'
                : sabre.data.environment === 'PROD'
                  ? 'Configured for Production (PROD)'
                  : 'No connection available for this company and account.'}
            </p>
          )}
          <p className="muted">
            The application deployment sets the Sabre environment and its credentials.
          </p>
          <div className="actions">
            <PortalLink href="https://central.sabre.com/marketplace">
              Sign in to Sabre Central
            </PortalLink>
          </div>
        </div>
      </Panel>
    </div>
  );
}

function AccountSettings({ base, onVerify }: { base: string; onVerify: () => void }) {
  const { caps, profile } = useCompany();
  const has = (permission: string) => caps.permissions.includes(permission);
  return (
    <div id="sign-in" className="stack">
      <Panel title="Your account">
        <div className="panel-body stack">
          <div>
            <strong>{profile.displayName}</strong>
            <br />
            {profile.email}
          </div>
          <div className="actions">
            {caps.authenticator?.mode !== 'off' && (
              <Button type="button" variant="outline" onClick={onVerify}>
                Set up or verify authenticator
              </Button>
            )}
            {has('identity.role.read') && has('identity.invitation.read') && (
              <WorkspaceLink href={base + '/user-access/register'}>
                Invite and manage users
              </WorkspaceLink>
            )}
          </div>
        </div>
        {caps.authenticator && (
          <div className="panel-body">
            <WorkspaceAuthenticatorSettings
              key={caps.authenticator.version}
              policy={caps.authenticator}
              onVerify={onVerify}
            />
          </div>
        )}
      </Panel>
      <AccountSecurity />
    </div>
  );
}

function SettingsPanel({
  base,
  path,
  onVerify,
}: {
  base: string;
  path: string;
  onVerify: () => void;
}) {
  const { caps } = useCompany();
  switch (path) {
    case '/settings/action-centre':
      return <ExceptionPolicyPanel />;
    case '/settings/receipt-pricing':
      return <ReceiptPricingSettings onVerify={onVerify} />;
    case '/settings/branding':
      return <Branding onVerify={onVerify} />;
    case '/settings/sounds':
      return <SoundSettings />;
    case '/settings/sign-in':
      return <AccountSettings base={base} onVerify={onVerify} />;
    case '/settings/client-demo':
      return <ClientDemoSetting />;
    case '/settings/approval-rules':
      return <PaymentApprovalRules />;
    case '/settings/staff':
      return <StaffSettings />;
    case '/settings/myinvois':
      return <MyInvoisSettings onVerify={onVerify} />;
    case '/settings/bsplink':
      return (
        <div id="bsplink" className="stack">
          <Panel title="IATA portal">
            <div className="panel-body actions">
              <PortalLink href="https://portal.iata.org/">Sign in to BSPlink via IATA</PortalLink>
              <span className="muted">Agency billing and settlement records</span>
            </div>
          </Panel>
          <BspEvidencePanel settings />
        </div>
      );
    case '/settings/refund-posting-policy':
      return <RefundPostingSettings onStepUp={onVerify} />;
    case '/settings/refund-rules':
      return (
        <RefundRuleSettings
          financeReview={settingsAccess(caps.permissions, caps.roles).financeRuleReview}
          onStepUp={onVerify}
        />
      );
    case '/settings/sabre':
      return <SabreSettings />;
    default:
      return <Notice title="Settings page unavailable" />;
  }
}

export function WorkspaceSettings({
  base,
  page,
  items,
}: {
  base: string;
  page: SettingLink;
  items: readonly SettingLink[];
}) {
  const { company, profile, caps, generation, scope } = useCompany();
  const query = useQueryClient();
  const [stepUp, setStepUp] = useState(false);
  const [, Icon] = settingInfo(page.path);
  return (
    <div className="stack workspace-settings">
      {page.path === '/settings' ? (
        <>
          <SettingsDirectory base={base} company={company.legalName} items={items} />
          {caps.permissions.includes('platform.company.update') &&
            !caps.branchView?.id &&
            caps.sectionAccess?.branchIds === undefined &&
            caps.sectionAccess?.scope !== 'branch' && <UsagePanel key={company.id} />}
        </>
      ) : (
        <>
          <PageHeading
            title={page.title}
            subtitle={company.legalName}
            icon={<Icon aria-hidden="true" />}
          />
          {page.path === '/settings/integrations' ? (
            <IntegrationDirectory base={base} items={items} bd={isBangladesh} />
          ) : (
            <SettingsPanel
              base={base}
              path={page.path}
              onVerify={() => {
                setStepUp(true);
              }}
            />
          )}
        </>
      )}
      {stepUp && caps.authenticator?.mode !== 'off' && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setStepUp(false);
          }}
          onVerified={async () => {
            await query.invalidateQueries({
              queryKey: permissionKey(generation, profile.id, scope),
              exact: true,
            });
          }}
        />
      )}
    </div>
  );
}
