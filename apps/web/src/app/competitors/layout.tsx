'use client';
import type { ReactNode } from 'react';
import { useReviewMode } from '@/lib/useReviewMode';

/**
 * "Competencia" analyses accounts that are not the signed-in user's own. It is hidden for the
 * Meta App Review account (REVIEW_MODE_EMAILS); the feature is untouched for everyone else.
 */
export default function CompetitorsLayout({ children }: { children: ReactNode }) {
  const reviewMode = useReviewMode();
  if (reviewMode) {
    return <p className="text-sm text-gray-400 p-6">This section is not available for this account.</p>;
  }
  return <>{children}</>;
}
