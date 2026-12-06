'use client';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from './api';

/**
 * True when the signed-in user is the Meta App Review account (API: REVIEW_MODE_EMAILS).
 * Defaults to false while loading or if the request fails, so normal users never lose features.
 */
export function useReviewMode(): boolean {
  const { data } = useQuery({
    queryKey: ['review-mode'],
    queryFn: () => apiFetch<{ reviewMode: boolean }>('/api/auth/review-mode'),
    staleTime: Infinity,
    retry: false,
  });
  return data?.reviewMode === true;
}
