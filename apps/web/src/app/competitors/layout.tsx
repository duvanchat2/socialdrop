'use client';
import type { ReactNode } from 'react';
import { useReviewState } from '@/lib/useReviewMode';

/**
 * "Competencia" analyses accounts that are not the signed-in user's own. It fails closed: nothing
 * is rendered until the server confirms this is a normal account, and the Meta App Review account
 * (REVIEW_MODE_EMAILS) only sees an "unavailable" notice. The feature is untouched for everyone else.
 */
export default function CompetitorsLayout({ children }: { children: ReactNode }) {
  const state = useReviewState();
  if (state === 'unknown') return null;
  if (state === 'review') {
    return <p className="text-sm text-gray-400 p-6">This section is not available for this account.</p>;
  }
  return <>{children}</>;
}
