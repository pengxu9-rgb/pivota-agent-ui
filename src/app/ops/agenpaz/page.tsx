import { notFound } from 'next/navigation';
import { showAgenPazTrial } from '@/lib/agenpazTrial/display';
import AgenPazTrial from './AgenPazTrial';
import SavedCardTrial from './SavedCardTrial';

export const metadata = {
  title: 'AgenPaz trial · Pivota Shopping Agent',
  robots: { index: false, follow: false },
};

export default function AgenPazTrialPage() {
  if (!showAgenPazTrial()) notFound();
  if (process.env.PSA_SAVED_CARD_TRIAL === '1') {
    if (process.env.PSA_TRIAL_ENABLED !== '1') notFound();
    return <SavedCardTrial />;
  }
  return <AgenPazTrial />;
}
