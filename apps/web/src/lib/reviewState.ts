/**
 * Fail-closed review-mode state.
 *  - 'normal'  : the server answered and this is NOT the Meta review account → full UI.
 *  - 'review'  : the server answered and this IS the review account → restricted UI.
 *  - 'unknown' : still loading, or the request failed → treated like 'review' (restricted),
 *                so the review account can never see hidden sections, even for a moment.
 */
export type ReviewState = 'unknown' | 'review' | 'normal';

export function resolveReviewState(isSuccess: boolean, data: { reviewMode?: boolean } | undefined): ReviewState {
  if (!isSuccess || !data) return 'unknown';
  return data.reviewMode === true ? 'review' : 'normal';
}

/** Full (unrestricted) UI is only allowed once the server has confirmed this is a normal account. */
export const isFullAccess = (state: ReviewState): boolean => state === 'normal';

/** Sections the Meta review account (and any not-yet-confirmed session) must not see. */
export const HIDDEN_IN_REVIEW: readonly string[] = ['/competitors', '/inbox', '/flows', '/sequences', '/youtube', '/debug'];

/** True when `href` may be shown for this review state. */
export const canSee = (href: string, state: ReviewState): boolean =>
  isFullAccess(state) || !HIDDEN_IN_REVIEW.includes(href);
