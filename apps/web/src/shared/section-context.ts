'use client';
import { createContext } from 'react';
import type { SectionAccess } from '@erp/contracts';
export const SectionContext = createContext<SectionAccess | undefined>(undefined);
