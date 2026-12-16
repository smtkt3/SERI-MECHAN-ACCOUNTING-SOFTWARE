import type { SectionAction } from '@erp/contracts';
import { isDirectory } from './edition';
export interface Item {
  id: string;
  title: string;
  group: string;
  actions: SectionAction[];
}
export const taxGroup = 'Tax & VAT';
export const live = (id: string) => isDirectory(id) || ['overview', 'tickets', 'due'].includes(id);
export function href(id: string, date?: string) {
  return '/?view=' + id + (date && live(id) && !isDirectory(id) ? '&date=' + date : '');
}
