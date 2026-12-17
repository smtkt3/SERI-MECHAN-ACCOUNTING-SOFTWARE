'use client';
import { useState } from 'react';
import { PageHeading } from '@/shared/ui';
import { Button } from '@erp/ui/button';
import { Editor } from '../editor';
import { Catalogue } from '../catalogue';
import { WorkingCopies, useDrafts } from '../preview-store';
import { taxForms } from '../forms';
import { menu } from '../menu';
import { taxGroup } from '../routes';
import { useCompany } from '@/entities/company-session';
import { allowsSection } from '@erp/contracts';
import { Notice } from '@/shared/ui';
import './sheets.css';

const pages = menu.filter((item) => item.group === taxGroup);
function Sheets({ today }: { today: string }) {
  const [id, setId] = useState('tax-profile');
  const { company } = useCompany();
  const { drafts, change } = useDrafts(company.id);
  const page = pages.find((item) => item.id === id);
  const sheet = taxForms[id];
  if (!page || !sheet) return null;
  const draft = drafts.find((d) => d.view === id);
  return (
    <section className="bd-vat stack">
      <PageHeading
        title="Bangladesh Tax & VAT"
        subtitle={company.legalName + ' · BDT · Worksheets stay in this tab until you leave.'}
      />
      <nav aria-label="Tax worksheets">
        {pages.map((item) => (
          <Button
            key={item.id}
            variant={item.id === id ? 'primary' : 'outline'}
            aria-pressed={item.id === id}
            onClick={() => {
              setId(item.id);
            }}
          >
            {item.title}
          </Button>
        ))}
      </nav>
      <h2>{page.title}</h2>
      <Editor
        key={id}
        page={page}
        sheet={sheet}
        today={today}
        company={company.legalName}
        drafts={drafts}
        initial={draft}
        save={(d) => {
          change(d.id, d);
        }}
      />
    </section>
  );
}
export function VatSheets({ today, generation }: { today: string; generation: string }) {
  const workspace = useCompany();
  if (
    generation !== workspace.generation ||
    !workspace.caps.permissions.includes('platform.company.read') ||
    !allowsSection(workspace.caps.sectionAccess, '/settings#myinvois')
  )
    return <Notice title="Access restricted" tone="error" />;
  return (
    <WorkingCopies>
      <Catalogue items={pages}>
        <Sheets today={today} />
      </Catalogue>
    </WorkingCopies>
  );
}
