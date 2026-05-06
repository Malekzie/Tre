import { useCallback, useEffect, useState } from 'react'
import { collabApi } from '../api/client'
import { addListener, removeListener } from '../api/websocket'

export type CollabChannel = 'chat' | 'notes' | 'polls' | 'stash'
export interface UnreadCounts { chat: number; notes: number; polls: number; stash: number }

const ZERO: UnreadCounts = { chat: 0, notes: 0, polls: 0, stash: 0 }

const EVENT_TO_CHANNEL: Record<string, CollabChannel> = {
  'message:created': 'chat',
  'note:created': 'notes',
  'note:updated': 'notes',
  'poll:created': 'polls',
  'collab:stash:created': 'stash',
}

export function useCollabUnread(tripId: number | string) {
  const [counts, setCounts] = useState<UnreadCounts>(ZERO)

  useEffect(() => {
    let cancelled = false
    collabApi.getUnread(tripId)
      .then(c => { if (!cancelled) setCounts(c) })
      .catch(() => { /* silent */ })

    const onMsg = (msg: Record<string, unknown>) => {
      const ch = EVENT_TO_CHANNEL[String(msg.type)]
      if (!ch) return
      if (Number(msg.tripId) !== Number(tripId)) return
      setCounts(prev => ({ ...prev, [ch]: prev[ch] + 1 }))
    }
    addListener(onMsg)
    return () => { cancelled = true; removeListener(onMsg) }
  }, [tripId])

  const markChannelSeen = useCallback(async (channel: CollabChannel) => {
    setCounts(prev => ({ ...prev, [channel]: 0 }))
    try { await collabApi.markSeen(tripId, channel) } catch { /* silent */ }
  }, [tripId])

  return { counts, markChannelSeen }
}
