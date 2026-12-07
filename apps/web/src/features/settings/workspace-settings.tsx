'use client';
import { permissionKey } from '@/entities/company-queries';
import { RefundPostingSettings } from './refund-posting-settings';
import { ClientDemoSetting } from './client-demo-setting';
import { StaffSettings } from './staff-settings';
import { RefundRuleSettings } from './refund-rule-settings';
import WorkspaceLink from '@/shared/workspace-link';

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
import { portalSettingsPath, useCompanyPortalSettings } from '@/entities/company-portal-settings';
import { BspEvidencePanel } from '@/features/finance-review/bsp-evidence';
import dynamic from 'next/dynamic';
const Authenticator = dynamic(() =>
  import('@/features/auth/authenticator').then((module) => module.Authenticator),
);
import { ApiError, erp } from '@/shared/api';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';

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

export function WorkspaceSettings({ base }: { base: string }) {
  const { company, profile, caps, generation, scope } = useCompany();
  const query = useQueryClient();
  const settings = useCompanyPortalSettings();
  const has = (permission: string) => caps.permissions.includes(permission);
  const staffAdmin =
    has('identity.user.read') &&
    has('identity.user.invite') &&
    caps.roles.some((role) =>
      ['company_admin', 'tenant_admin', 'platform_super_admin'].includes(role),
    );
  const canEdit = has('platform.company.update');
  const canReadSabre = has('travel.ticketing.read');
  const financeRuleReview = has('accounting.configuration.read') &&
    (has('accounting.refund_policy.approve') || has('accounting.configuration.approve') || has('accounting.posting_config.manage'));
  const canReadRefundRules = financeRuleReview || (canReadSabre && has('travel.ticketing.cost'));
  const sabre = useCompanyQuery<SabreConfigurationStatus>(
    'travel/ticketing/sabre/configuration',
    {},
    canReadSabre,
  );
  const [draft, setDraft] = useState<{ environment: MyInvoisEnvironment; version: number }>();
  const [saving, setSaving] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  const active = settings.data?.myInvoisEnvironment;
  const selected = draft?.environment ?? active;
  const portal = active && myInvois[active];

  async function save() {
    if (!draft || !canEdit || draft.environment === active || saving) return;
    if (caps.mfaLevel !== 'aal2') {
      setStepUp(true);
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
        setStepUp(true);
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
    <div className="stack workspace-settings">
      <PageHeading title="Settings" subtitle={company.legalName} />
      <nav className="settings-sections" aria-label="Settings sections">
        {has('accounting.configuration.read') && (
          <a href="#refund-posting-policy">Refund posting policy</a>
        )}
        {staffAdmin && <a href="#staff">Staff</a>}
        <a href="#sign-in">Account and sign-in</a>
        <a href="#client-demo">Client walkthrough</a>
        <a href="#myinvois">MyInvois</a>
        {canReadRefundRules && <a href="#refund-rules">Refund rules</a>}
        <a href="#bsplink">BSPlink</a>
        <a href="#sabre">Sabre</a>
      </nav>
      <div id="sign-in">
        <Panel title="Account and sign-in">
          <div className="panel-body stack">
            <div>
              <strong>{profile.displayName}</strong>
              <br />
              {profile.email}
            </div>
            <div className="actions">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setStepUp(true);
                }}
              >
                Set up or verify authenticator
              </Button>
              {has('identity.role.read') && has('identity.invitation.read') && (
                <WorkspaceLink href={base + '/user-access/register'}>
                  Invite and manage users
                </WorkspaceLink>
              )}
            </div>
          </div>
        </Panel>
      </div>
      <ClientDemoSetting />
      {staffAdmin && <StaffSettings key={company.id} />}
      <div id="myinvois">
        <Panel title="MyInvois">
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
                  {saved ? 'Environment saved. ' : ''}Active environment:{' '}
                  <strong>{portal.name}</strong>
                </p>
                <div className="actions">
                  <PortalLink
                    href={portal.portal}
                  >{`Sign in to MyInvois ${portal.name}`}</PortalLink>
                  <PortalLink href="https://sdk.myinvois.hasil.gov.my/">
                    API documentation
                  </PortalLink>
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
      <div id="bsplink">
        <BspEvidencePanel settings />
        <Panel title="BSPlink">
          <div className="panel-body stack">
            <p>
              Agency billing files are downloaded from IATA and imported into the reconciliation
              workspace.
            </p>
            <div className="actions">
              <PortalLink href="https://portal.iata.org/">Sign in to BSPlink via IATA</PortalLink>
              {canReadSabre && has('travel.ticketing.cost') && (
                <WorkspaceLink href={base + '/airline-review'}>Import billing files</WorkspaceLink>
              )}
            </div>
          </div>
        </Panel>
      </div>
      {has('accounting.configuration.read') && (
        <RefundPostingSettings key={'posting-' + company.id} onStepUp={() => { setStepUp(true); }} />
      )}
      {canReadRefundRules && (
        <RefundRuleSettings
          key={company.id}
          financeReview={financeRuleReview}
          onStepUp={() => {
            setStepUp(true);
          }}
        />
      )}
      <div id="sabre">
        <Panel title="Sabre">
          <div className="panel-body stack">
            {canReadSabre && sabre.isPending && <Notice title="Loading Sabre configuration" />}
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
              {canReadSabre && (
                <WorkspaceLink href={base + '/ticketing/sabre'}>Open Sabre Imports</WorkspaceLink>
              )}
            </div>
          </div>
        </Panel>
      </div>
      {has('accounting.configuration.read') && (
        <Panel title="Accounting">
          <div className="panel-body">
            <WorkspaceLink href={base + '/report-settings'}>
              Accounts, exchange rates and reporting defaults
            </WorkspaceLink>
          </div>
        </Panel>
      )}
      {stepUp && (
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
