import { it, expect } from 'vitest';
import {
  changeChat,
  groups,
  titleOf,
  normalizeTitle,
  type Chat,
} from '../../shared/conversation-library';
const data: Chat[] = [
  '2026-12-22T16:05Z',
  '2026-12-22T15:43Z',
  '2026-12-16T16:03Z',
  '2026-12-14T11:00Z',
].map((updated, i) => ({
  id: String(i),
  updated,
  title: 'Question ' + String(i),
  pinned: false,
  archived: false,
  turns: [{ question: 'আজকের বিক্রি', answer: i === 2 ? 'Cash customer sales' : 'Sales' }],
}));
const clock = new Date('2026-12-22T16:12Z');
it('35 groups by date in each business timezone at midnight', () => {
  expect(groups(data, 'Asia/Kuala_Lumpur', '', false, clock).map((g) => g.group)).toEqual([
    'Today',
    'Yesterday',
    'Previous 7 days',
    'Older',
  ]);
  expect(groups(data, 'Asia/Dhaka', '', false, clock)[0]?.rows.map((r) => r.id)).toEqual([
    '0',
    '1',
  ]);
});
it('35 searches questions, replies and titles and keeps archived conversations separate', () => {
  const updated = changeChat(changeChat(data, '2', 'pin'), '0', 'archive');
  expect(groups(updated, 'Asia/Dhaka', 'ＣASH   customer')[0]?.group).toBe('Pinned');
  expect(groups(updated, 'Asia/Dhaka', 'বিক্রি', true)[0]?.rows.map((r) => r.id)).toEqual(['0']);
  expect(groups(updated, 'Asia/Dhaka', 'question 0')).toEqual([]);
  expect(groups(changeChat(updated, '0', 'archive'), 'Asia/Dhaka', 'question 0')).toHaveLength(1);
  expect(changeChat(updated, '2', 'delete').some((c) => c.id === '2')).toBe(false);
  expect(data[2]?.pinned).toBe(false);
});
it('35 titles omit sensitive labels, rename does not reorder or mutate a conversation', () => {
  expect(titleOf({ question: 'PIN 900012', answer: 'secret' })).toEqual('Private conversation');
  expect(titleOf({ question: 'How many?', answer: 'Receipts', report: 'Tickets today' })).toBe(
    'Tickets today',
  );
  const row = changeChat(data, '0', { title: '  Route\n  analysis ' })[0];
  expect(row).toEqual({ ...data[0], title: 'Route analysis' });
  expect(normalizeTitle('🛫'.repeat(90))).toBe('🛫'.repeat(72));
  expect(changeChat(data, '0', { title: ' ' })).toEqual(data);
});
