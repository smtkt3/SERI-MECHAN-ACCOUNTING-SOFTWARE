'use client';
import { useCompany } from '@/entities/company-session';
import seriMechanLogo from '../reports/seri-mechan-travel.jpg';
import { ReceiptPaper, type PrintProps } from './receipt-paper';
import './receipt-a5.css';

export function SaleReceiptA5(props: PrintProps) {
  const { company } = useCompany();
  return <ReceiptPaper {...props} company={company} fallbackLogo={seriMechanLogo.src} />;
}
