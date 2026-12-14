'use client';

import { useEffect } from 'react';
import { attachFormValidation } from './form-validation';
import { ChoiceSearch } from './choice-search';

export function FormValidation() {
  useEffect(attachFormValidation, []);
  return <ChoiceSearch />;
}
