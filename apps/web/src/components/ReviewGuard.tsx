'use client';
import type { ReactNode } from 'react';
import { useReviewState } from '@/lib/useReviewMode';

/**
 * Route guard for sections hidden from the Meta App Review account. Fails closed: nothing renders
 * until the server confirms a normal account; the review account sees an "unavailable" notice.
 * The features are untouched for everyone else.
 */
export default function ReviewGuard({ children }: { children: ReactNode }) {
  const state = useReviewState();
  if (state === 'unknown') return null;
  if (state === 'review') {
    return <p className="text-sm text-gray-400 p-6">This section is not available for this account.</p>;
  }
  return <>{children}</>;
}
