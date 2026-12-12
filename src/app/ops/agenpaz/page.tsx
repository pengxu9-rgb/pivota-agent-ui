import { notFound } from 'next/navigation';
import { showAgenPazTrial } from '@/lib/agenpazTrial/display';
import AgenPazTrial from './AgenPazTrial';

export const metadata = {
  title: 'AgenPaz trial · Pivota Shopping Agent',
  robots: { index: false, follow: false },
};

export default function AgenPazTrialPage() {
  if (!showAgenPazTrial()) notFound();
  return <AgenPazTrial />;
}
