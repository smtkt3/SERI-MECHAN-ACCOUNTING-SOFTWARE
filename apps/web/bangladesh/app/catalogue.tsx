'use client';
import { createContext, useContext, type ReactNode } from 'react';
import type { Item } from './routes';
// Deliver only the translated navigation model to the browser, not the contract library.
const MenuContext = createContext<Item[]>([]);
export function Catalogue({ items, children }: { items: Item[]; children: ReactNode }) {
  return <MenuContext.Provider value={items}>{children}</MenuContext.Provider>;
}
export function useMenu() {
  return useContext(MenuContext);
}
