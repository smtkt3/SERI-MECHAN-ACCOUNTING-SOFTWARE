'use client';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';

import { useState } from 'react';
import type { PartyProfile, TicketMasterEntry } from '@erp/contracts';
import { useCompanyQuery } from '@/entities/company-session';
import { ticketPath } from './ticketing-data';

function DocumentFields({
  kind,
  value,
  disabled,
}: {
  kind: 'passport' | 'visa';
  disabled: boolean;
  value: PartyProfile['passport'];
}) {
  const [enabled, setEnabled] = useState(false);
  const title = kind === 'passport' ? 'Passport' : 'Visa';
  return (
    <fieldset className="master-profile" disabled={disabled}>
      <legend>{title}</legend>
      <label className="master-check">
        <input
          type="checkbox"
          name={kind + 'Consent'}
          checked={enabled}
          onChange={(event) => {
            setEnabled(event.target.checked);
          }}
        />
        {value ? 'Show and update ' + kind + ' details' : 'Save ' + kind + ' details'}
      </label>
      {enabled && (
        <div className="ticket-fields">
          <label>
            {title} number
            <input
              name={kind + 'Number'}
              maxLength={40}
              defaultValue={value?.number}
              autoComplete="off"
            />
          </label>
          <label>
            {title} issue date
            <DateInput name={kind + 'Issued'} type="date" defaultValue={value?.issued} />
          </label>
          <label>
            {title} expiry date
            <DateInput name={kind + 'Expires'} type="date" defaultValue={value?.expires} />
          </label>
        </div>
      )}
    </fieldset>
  );
}

export function PartyProfileFields({ agent, value, disabled = false }: { agent: boolean; value: PartyProfile; disabled?: boolean }) {
  const [identity, setIdentity] = useState(false);
  const [sectorSearch, setSectorSearch] = useState('');
  const [sectorId, setSectorId] = useState(value.sectorId ?? '');
  const sectors = useCompanyQuery<TicketMasterEntry[]>(
    ticketPath + '/masters',
    { kind: 'sector', search: sectorSearch },
    !agent && !disabled,
  );
  return (
    <>
      <fieldset className="master-profile" disabled={disabled}>
        <legend>{agent ? 'Agent profile' : 'Customer profile'}</legend>
        <div className="ticket-fields">
          <label>
            Email
            <input
              name="profile-email"
              type="email"
              maxLength={200}
              defaultValue={value.email}
              autoComplete="off"
            />
          </label>
          <label>
            {agent ? 'Address' : 'Present address'}
            <textarea name="profile-address" maxLength={500} defaultValue={value.address} />
          </label>
          {agent ? (
            <>
              <label>
                Fax
                <input name="profile-fax" type="tel" maxLength={35} defaultValue={value.fax} />
              </label>
              <label>
                Website
                <input
                  name="profile-website"
                  type="url"
                  maxLength={200}
                  defaultValue={value.website}
                />
              </label>
              <label>
                Margin
                <DecimalInput name="profile-margin" defaultValue={value.margin} />
              </label>
              <label className="master-check">
                <input
                  name="profile-specialAgent"
                  type="checkbox"
                  defaultChecked={value.specialAgent}
                />{' '}
                Special agent
              </label>
            </>
          ) : (
            <>
              <label>
                Registration date
                <DateInput
                  name="profile-registrationDate"
                  type="date"
                  defaultValue={value.registrationDate}
                />
              </label>
              <label>
                Date of birth
                <DateInput name="profile-birthDate" type="date" defaultValue={value.birthDate} />
              </label>
              <label>
                Find sector
                <input
                  type="search"
                  maxLength={80}
                  value={sectorSearch}
                  onChange={(event) => {
                    setSectorSearch(event.target.value);
                  }}
                />
              </label>
              <label>
                Sector
                <select
                  name="profile-sectorId"
                  value={sectorId}
                  onChange={(event) => {
                    setSectorId(event.target.value);
                  }}
                >
                  <option value="">Choose sector</option>
                  {sectorId && !sectors.data?.some((option) => option.id === sectorId) && (
                    <option value={sectorId}>Selected sector</option>
                  )}
                  {sectors.data?.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.code} · {entry.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Relation
                <select name="profile-relation" defaultValue={value.relation ?? ''}>
                  <option value="">Choose relation</option>
                  <option value="father">Father</option>
                  <option value="spouse">Spouse</option>
                  <option value="guardian">Guardian</option>
                </select>
              </label>
              <label>
                Father, spouse or guardian
                <input
                  name="profile-relativeName"
                  maxLength={140}
                  defaultValue={value.relativeName}
                />
              </label>
              <label>
                Mother’s name
                <input name="profile-motherName" maxLength={140} defaultValue={value.motherName} />
              </label>
              <label>
                Gender
                <select name="profile-gender" defaultValue={value.gender ?? ''}>
                  <option value="">Choose gender</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="other">Other</option>
                  <option value="prefer_not_to_say">Prefer not to say</option>
                </select>
              </label>
              <label>
                Profession
                <input name="profile-profession" maxLength={100} defaultValue={value.profession} />
              </label>
              <label>
                Permanent address
                <textarea
                  name="profile-permanentAddress"
                  maxLength={500}
                  defaultValue={value.permanentAddress}
                />
              </label>
              <label>
                Note
                <textarea name="profile-note" maxLength={500} defaultValue={value.note} />
              </label>
              <label className="master-check">
                <input
                  type="checkbox"
                  name="nationalIdConsent"
                  checked={identity}
                  onChange={(event) => {
                    setIdentity(event.target.checked);
                  }}
                />
                {value.nationalId ? 'Show and update national ID' : 'Save national ID'}
              </label>
              {identity && (
                <label>
                  National ID
                  <input
                    name="profile-nationalId"
                    autoComplete="off"
                    maxLength={40}
                    defaultValue={value.nationalId}
                  />
                </label>
              )}
            </>
          )}
        </div>
      </fieldset>
      {!agent && (
        <div className="master-documents">
          <DocumentFields disabled={disabled} kind="passport" value={value.passport} />
          <DocumentFields disabled={disabled} kind="visa" value={value.visa} />
        </div>
      )}
    </>
  );
}

export function readProfile(data: FormData, previous: PartyProfile, agent: boolean) {
  const read = (name: string) => {
    const value = data.get(name);
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed === '' ? undefined : trimmed;
  };
  const common = ['email', 'address'];
  const keys = agent
    ? [...common, 'fax', 'website', 'margin']
    : [
        ...common,
        'registrationDate',
        'birthDate',
        'sectorId',
        'relation',
        'relativeName',
        'motherName',
        'gender',
        'profession',
        'permanentAddress',
        'note',
      ];
  const fields = Object.fromEntries(
    keys.flatMap((key) => {
      const value = read('profile-' + key);
      return value ? [[key, value]] : [];
    }),
  );
  if (agent) return { ...fields, ...(data.has('profile-specialAgent') && { specialAgent: true }) };
  const docs: Partial<Pick<PartyProfile, 'passport' | 'visa'>> = {};
  for (const kind of ['passport', 'visa'] as const) {
    if (!data.has(kind + 'Consent')) {
      docs[kind] = previous[kind];
      continue;
    }
    const number = read(kind + 'Number');
    const issued = read(kind + 'Issued');
    const expires = read(kind + 'Expires');
    if (number || issued || expires) docs[kind] = { number: number ?? '', issued, expires };
  }
  const nationalId = data.has('nationalIdConsent')
    ? read('profile-nationalId')
    : previous.nationalId;
  return {
    ...fields,
    ...(docs.passport && { passport: docs.passport }),
    ...(docs.visa && { visa: docs.visa }),
    ...(nationalId && { nationalId }),
  };
}
