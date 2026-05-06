import { useEffect, useState } from 'react'
import { collabApi } from '../api/client'
import { addListener, removeListener } from '../api/websocket'

export function useCollabPresence(tripId: number | string): Set<number> {
  const [online, setOnline] = useState<Set<number>>(new Set())

  useEffect(() => {
    let cancelled = false
    collabApi.getPresence(tripId)
      .then(({ online: ids }) => { if (!cancelled) setOnline(new Set(ids)) })
      .catch(() => { /* silent: degrade to empty set */ })

    const onMsg = (msg: Record<string, unknown>) => {
      if (msg.type !== 'presence:update') return
      if (Number(msg.tripId) !== Number(tripId)) return
      const ids = msg.online as number[] | undefined
      if (Array.isArray(ids)) setOnline(new Set(ids))
    }
    addListener(onMsg)
    return () => { cancelled = true; removeListener(onMsg) }
  }, [tripId])

  return online
}
