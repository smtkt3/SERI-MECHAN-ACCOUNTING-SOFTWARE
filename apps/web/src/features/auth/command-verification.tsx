'use client';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { refreshAuthorization } from '@/entities/company-queries';
import { useCompany } from '@/entities/company-session';
import { ApiError } from '@/shared/api';
import { Authenticator } from './authenticator';
import { commandAssured } from './command-assurance';

// Verification only refreshes permissions. The user must confirm the command again.
export function useCommandVerification() {
  const workspace = useCompany();
  const query = useQueryClient();
  const [open, setOpen] = useState(false);
  const assured = (protectedAction = false) => commandAssured(workspace, protectedAction);
  return {
    assured,
    authorize(protectedAction = false) {
      if (assured(protectedAction)) return true;
      setOpen(true);
      return false;
    },
    promptFor(error: unknown) {
      if (!(error instanceof ApiError) || error.code !== 'MFA_ASSURANCE_REQUIRED') return false;
      setOpen(true);
      return true;
    },
    dialog: open
      ? createPortal(
          <Authenticator
            generation={workspace.generation}
            onClose={() => {
              setOpen(false);
            }}
            onVerified={() => refreshAuthorization(query, workspace, workspace.scope)}
          />,
          document.body,
        )
      : null,
  };
}
