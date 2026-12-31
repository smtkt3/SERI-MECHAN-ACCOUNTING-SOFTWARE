import { transactionInfo, type TransactionInput } from '@erp/contracts';
import styles from './transaction-badge.module.css';

/** The text carries the full meaning even in grayscale prints and forced colors. */
export function TransactionBadge({ kind }: { kind: TransactionInput }) {
  const { label, tone } = transactionInfo(kind);
  return (
    <span className={styles.badge} data-tone={tone}>
      {label}
    </span>
  );
}
