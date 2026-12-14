'use client';
import { allowsSection } from '@erp/contracts';

import { workspaceAssuranceSatisfied } from '@/entities/workspace';
import { permissionKey } from '@/entities/company-queries';
import { settingsAccess } from '@/features/workspace/permissions';
import { RefundPostingSettings } from './refund-posting-settings';
import { WorkspaceAuthenticatorSettings } from './workspace-authenticator-settings';
import { ClientDemoSetting } from './client-demo-setting';
import { StaffSettings } from './staff-settings';
import { RefundRuleSettings } from './refund-rule-settings';
import WorkspaceLink from '@/shared/workspace-link';

import { useEffect, useRef, useState } from 'react';
import { useUrlFragment } from '@/shared/use-url-fragment';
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
  const root = useRef<HTMLDivElement>(null);
  const fragment = useUrlFragment();

  useEffect(() => {
    const container = root.current;
    if (!fragment || !container) return;
    const panel = Array.from(container.children).find((item) => item.id === fragment.slice(1));
    if (!panel) return;

    // Staff and policy tables can finish loading above the selected section.
    // Keep its heading in view until the user starts navigating the page.
    const align = () => {
      panel.scrollIntoView({ block: 'start' });
    };
    const frame = requestAnimationFrame(align);
    const observer = new ResizeObserver(() => {
      const top = panel.getBoundingClientRect().top;
      if (top < 0 || top >= window.innerHeight - 48) align();
    });
    observer.observe(container);
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    function stop() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const event of events) window.removeEventListener(event, stop, true);
    }
    for (const event of events) {
      window.addEventListener(event, stop, { capture: true, passive: true });
    }
    return stop;
  }, [fragment]);
  const query = useQueryClient();
  const show = (section: string) => allowsSection(caps.sectionAccess, '/settings#' + section);
  const settings = useCompanyPortalSettings(show('myinvois'));
  const has = (permission: string) => caps.permissions.includes(permission);
  const { staffAdmin, financeRuleReview, canReadRefundRules } = settingsAccess(
    caps.permissions,
    caps.roles,
  );
  const canEdit = has('platform.company.update');
  const canReadSabre = has('travel.ticketing.read') && show('sabre');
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
    if (!workspaceAssuranceSatisfied(caps)) {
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
    <div className="stack workspace-settings" ref={root}>
      <div id="settings-overview">
        <PageHeading title="Settings" subtitle={company.legalName} />
      </div>
      {show('sign-in') && (
        <div id="sign-in">
          <Panel title="Account and sign-in">
            <div className="panel-body stack">
              <div>
                <strong>{profile.displayName}</strong>
                <br />
                {profile.email}
              </div>
              <div className="actions">
                {caps.authenticator?.mode !== 'off' && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setStepUp(true);
                    }}
                  >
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
                  onVerify={() => {
                    setStepUp(true);
                  }}
                />
              </div>
            )}
          </Panel>
        </div>
      )}
      {show('client-demo') && <ClientDemoSetting />}
      {staffAdmin && show('staff') && <StaffSettings key={'staff-' + company.id} />}
      {show('myinvois') && (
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
      )}
      {show('bsplink') && (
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
                  <WorkspaceLink href={base + '/airline-review'}>
                    Import billing files
                  </WorkspaceLink>
                )}
              </div>
            </div>
          </Panel>
        </div>
      )}
      {show('refund-posting-policy') && has('accounting.configuration.read') && (
        <RefundPostingSettings
          key={'posting-' + company.id}
          onStepUp={() => {
            setStepUp(true);
          }}
        />
      )}
      {show('refund-rules') && canReadRefundRules && (
        <RefundRuleSettings
          key={company.id}
          financeReview={financeRuleReview}
          onStepUp={() => {
            setStepUp(true);
          }}
        />
      )}
      {show('sabre') && (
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
