'use client';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from './api';
import { resolveReviewState, type ReviewState } from './reviewState';

/**
 * Review-mode state for the signed-in user (API: REVIEW_MODE_EMAILS). FAILS CLOSED: until the
 * server confirms a normal account (or if the request fails) the state is 'unknown' and the UI
 * must behave like the Meta review account (hide Competencia and the sample-data Analytics tabs).
 */
export function useReviewState(): ReviewState {
  const { data, isSuccess } = useQuery({
    queryKey: ['review-mode'],
    queryFn: () => apiFetch<{ reviewMode: boolean }>('/api/auth/review-mode'),
    staleTime: Infinity,
    retry: false,
  });
  return resolveReviewState(isSuccess, data);
}

/** True only when the server has confirmed this is the Meta review account (used for the English default). */
export function useReviewMode(): boolean {
  return useReviewState() === 'review';
}
