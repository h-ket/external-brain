import type { Metadata } from 'next';
import AgendaPage from '@/components/AgendaPage';

export const metadata: Metadata = {
  title: '安排 · 外置大脑',
  description: '查看接下来七天的日程与到期待办。',
};

export default function Page() {
  return <AgendaPage />;
}
