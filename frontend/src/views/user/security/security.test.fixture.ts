// =============================================================================
// VELO Frontend -- fixtures for the security screen's tests (FE-281)
// =============================================================================
// An account as GET /users/me answers it, with the ways in a test sets.
// Test-only: imported by *.test.ts, never by the app.
// =============================================================================

import type { UserResponse } from '@/api/types'

/**
 * A signed-in account. By default: a Telegram account with no address and no
 * password -- the person this screen starts from.
 */
export function accountUser(overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: 'user_1',
    telegram_id: 4242,
    email: null,
    has_password: false,
    role: 'user',
    first_name: 'Anna',
    last_name: null,
    avatar_url: null,
    timezone: 'Europe/Berlin',
    language: 'ru',
    is_active: true,
    balance_cents: 0,
    created_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
    onboarding_completed: true,
    master_onboarding_completed: false,
    phone: null,
    bio: null,
    birth_date: null,
    request_topic_ids: [],
    request_text: null,
    role_switch: null,
    ...overrides,
  }
}
