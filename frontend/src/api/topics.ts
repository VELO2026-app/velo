// =============================================================================
// VELO Frontend -- Topic API (FE-382, BE-314)
// =============================================================================
//
// A topic is what a client comes to a consultation with (anxiety, burnout,
// relationships). The list is the instance's own and the admin keeps it; a
// master holds topics by id. An instance with no topics has none to ask for.
//
// GET   /api/v1/topics              -- the shown topics, in the admin's order,
//                                      to any signed-in person (FE-383)
// GET   /api/v1/admin/topics        -- every topic, the hidden ones too
// POST  /api/v1/admin/topics        -- add a topic
// PATCH /api/v1/admin/topics/{id}   -- name, order, shown / hidden (no delete)
//
// A master's own topics are a field of the profile (PATCH
// /api/v1/admin/masters/{id}/profile, api/admin.ts). The types are the
// backend's own (generated.ts).
// =============================================================================

import { api } from '@/api/client'
import type {
  AdminTopic,
  AdminTopicList,
  CreateTopicRequest,
  TopicListResponse,
  UpdateTopicRequest,
} from '@/api/generated'
import { path } from '@/api/path'

export type { AdminTopic, AdminTopicList, CreateTopicRequest, UpdateTopicRequest }

/** The shown topics, in the admin's order. */
export function getTopics(): Promise<TopicListResponse> {
  return api.get<TopicListResponse>('/api/v1/topics')
}

/** The whole list, hidden topics included, in its order. */
export function getAdminTopics(): Promise<AdminTopicList> {
  return api.get<AdminTopicList>('/api/v1/admin/topics')
}

/** Add a topic, shown at once. A name taken whatever its case is a 409 `topic_label_taken`. */
export function createTopic(body: CreateTopicRequest): Promise<AdminTopic> {
  return api.post<AdminTopic>('/api/v1/admin/topics', body)
}

/** Rename, reorder, hide or show again; only the fields sent change. */
export function updateTopic(id: string, body: UpdateTopicRequest): Promise<AdminTopic> {
  return api.patch<AdminTopic>(path`/api/v1/admin/topics/${id}`, body)
}
