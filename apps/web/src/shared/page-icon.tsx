'use client';

import { createContext, useContext } from 'react';
import type { LucideIcon } from 'lucide-react';

// Fallback for pages without a dedicated illustration. The shell already knows the
// permitted section and its icon, so there is no separate catalogue of routes.
export const PageIcon = createContext<LucideIcon | null>(null);

export function SectionIcon() {
  const Icon = useContext(PageIcon);
  return Icon ? <Icon className="section-mark" size={20} aria-hidden="true" /> : null;
}
