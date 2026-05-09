import { useState, useEffect, useCallback, useMemo } from 'react'
import ReactDOM from 'react-dom'
import { Bookmark, Plus, Trash2, X, ExternalLink, Archive, ArchiveRestore, MapPin, BedDouble, StickyNote, Check } from 'lucide-react'
import { collabApi } from '../../api/client'
import { addListener, removeListener } from '../../api/websocket'
import { useTranslation } from '../../i18n'
import { useCanDo } from '../../store/permissionsStore'
import { useTripStore } from '../../store/tripStore'
import { useToast } from '../shared/Toast'
import type { User } from '../../types'

const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif"
const ALLOWED_REACTIONS = ['👍', '👎', '🤔'] as const

interface StashAuthor { id: number; username: string; avatar: string | null; avatar_url: string | null }
interface StashReaction { emoji: string; users: { id: number; username: string; avatar: string | null }[]; count: number }
interface StashItem {
  id: number
  trip_id: number
  user_id: number
  url: string
  title: string | null
  description: string | null
  image_url: string | null
  site_name: string | null
  domain: string | null
  kind: string | null
  status: 'open' | 'promoted' | 'archived'
  promoted_to: string | null
  promoted_id: number | null
  created_at: string
  author: StashAuthor
  reactions: StashReaction[]
}

interface CollabStashProps {
  tripId: number
  currentUser: User
}

function formatRelative(ts: string): string {
  const d = new Date(ts.endsWith('Z') ? ts : ts + 'Z')
  const diff = Date.now() - d.getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${days}d ago`
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

interface DayLite { id: number; date: string; title: string | null; day_number?: number }

function StashCard({ item, currentUserId, canEdit, isInItinerary, placeName, days, t, onReact, onArchive, onUnarchive, onDelete, onPromote }: {
  item: StashItem
  currentUserId: number
  canEdit: boolean
  isInItinerary: boolean
  placeName: string | null
  days: DayLite[]
  t: (key: string) => string
  onReact: (emoji: string) => void
  onArchive: () => void
  onUnarchive: () => void
  onDelete: () => void
  onPromote: (kind: 'place' | 'lodging' | 'note', dayId?: number) => void
}) {
  const [promoteOpen, setPromoteOpen] = useState(false)
  const isPromoted = item.status === 'promoted'
  const isArchived = item.status === 'archived'
  const draggable = !isArchived && (item.status === 'open' || item.promoted_to === 'place')

  const handleDragStart = (e: React.DragEvent) => {
    ;(window as any).__dragData = {
      kind: 'stash',
      stashId: item.id,
      title: item.title || item.domain || 'Saved link',
      linkUrl: item.url,
      promotedPlaceId: item.promoted_id ?? null,
    }
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'
  }
  const handleDragEnd = () => { (window as any).__dragData = null }

  return (
    <div
      data-testid={`stash-card-${item.id}`}
      draggable={draggable}
      onDragStart={draggable ? handleDragStart : undefined}
      onDragEnd={draggable ? handleDragEnd : undefined}
      style={{
        position: 'relative',
        borderRadius: 12, overflow: 'hidden',
        border: '1px solid var(--border-faint)',
        background: isArchived ? 'var(--bg-secondary)' : 'var(--bg-card)',
        opacity: isArchived ? 0.6 : 1,
        display: 'flex', flexDirection: 'column', fontFamily: FONT,
        minWidth: 0,
        cursor: draggable ? 'grab' : 'default',
      }}>
      <a href={item.url} target="_blank" rel="noopener noreferrer"
        style={{ display: 'block', textDecoration: 'none', color: 'inherit' }}>
        {item.image_url && (
          <img src={item.image_url} alt="" style={{ width: '100%', height: 120, objectFit: 'cover', display: 'block' }}
            onError={e => (e.currentTarget.style.display = 'none')} />
        )}
        <div style={{ padding: '8px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 3 }}>
            <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: 0.3 }}>
              {item.site_name || item.domain || 'link'}
            </span>
            <ExternalLink size={9} color="var(--text-faint)" />
          </div>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.3, marginBottom: 3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {item.title || item.url}
          </div>
          {item.description && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
              {item.description}
            </div>
          )}
        </div>
      </a>

      {/* Reactions + author */}
      <div style={{ padding: '6px 8px 4px', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
        {ALLOWED_REACTIONS.map(emoji => {
          const r = item.reactions.find(x => x.emoji === emoji)
          const mine = !!r?.users.find(u => u.id === currentUserId)
          return (
            <button key={emoji} onClick={() => onReact(emoji)} disabled={!canEdit || isArchived || isPromoted}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 7px', borderRadius: 99,
                border: mine ? '1px solid var(--accent)' : '1px solid var(--border-faint)',
                background: mine ? 'var(--accent)10' : 'transparent',
                cursor: (canEdit && !isArchived && !isPromoted) ? 'pointer' : 'default',
                fontSize: 11, fontFamily: 'inherit',
              }}>
              <span>{emoji}</span>
              {r && r.count > 0 && <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-muted)' }}>{r.count}</span>}
            </button>
          )
        })}
        <span style={{ marginLeft: 'auto', fontSize: 9, color: 'var(--text-faint)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {item.author.username} · {formatRelative(item.created_at)}
        </span>
      </div>

      {/* Itinerary indicator — only for promoted-as-place items */}
      {isPromoted && item.promoted_to === 'place' && (
        <div style={{ padding: '0 8px 6px', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '2px 8px', borderRadius: 99,
            fontSize: 10, fontWeight: 600, letterSpacing: 0.2,
            background: isInItinerary ? 'rgba(16,185,129,0.15)' : 'var(--bg-secondary)',
            color: isInItinerary ? 'rgb(5,150,105)' : 'var(--text-muted)',
          }}>
            {isInItinerary
              ? `${t('collab.stash.addedToItinerary') || 'Added to itinerary'}${placeName ? ` · ${placeName}` : ''}`
              : (t('collab.stash.inPlacesDragHint') || 'In places')}
          </span>
          {canEdit && days.length > 0 && (
            <button
              onClick={() => setPromoteOpen(true)}
              title={isInItinerary ? 'Add to another day' : 'Add to a day'}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 7px', borderRadius: 99,
                border: '1px solid var(--border-faint)', background: 'transparent',
                cursor: 'pointer', fontSize: 10, fontWeight: 600, color: 'var(--text-secondary)',
                fontFamily: 'inherit',
              }}
              onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-secondary)'}
              onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
              <Plus size={10} strokeWidth={2.6} /> day
            </button>
          )}
        </div>
      )}

      {/* Promote — own row, right-aligned. Black pill, white text. */}
      {canEdit && !isPromoted && !isArchived && (
        <div style={{ padding: '0 8px 8px', display: 'flex', justifyContent: 'flex-end' }}>
          <button onClick={() => setPromoteOpen(true)} title="Promote"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 4,
              padding: '4px 12px', borderRadius: 99,
              border: 'none', cursor: 'pointer',
              background: '#111', color: '#fff',
              fontSize: 10, fontWeight: 700, fontFamily: 'inherit',
              letterSpacing: 0.3,
            }}>
            <Plus size={11} strokeWidth={2.6} /> Promote
          </button>
        </div>
      )}

      {/* Status badge — only over the hero image, where it doesn't fight the title */}
      {isPromoted && item.image_url && (
        <div style={{ position: 'absolute', top: 6, left: 6, padding: '2px 7px', borderRadius: 99, background: 'rgba(16,185,129,0.92)', color: '#fff', fontSize: 9, fontWeight: 700, letterSpacing: 0.3, textTransform: 'uppercase', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
          <Check size={9} strokeWidth={3} /> Promoted
        </div>
      )}
      {isArchived && item.image_url && (
        <div style={{ position: 'absolute', top: 6, left: 6, padding: '2px 7px', borderRadius: 99, background: 'rgba(0,0,0,0.55)', color: '#fff', fontSize: 9, fontWeight: 700, letterSpacing: 0.3, textTransform: 'uppercase' }}>
          Archived
        </div>
      )}

      {/* Top-right small actions: archive/restore + delete */}
      {canEdit && (
        <div style={{ position: 'absolute', top: 6, right: 6, display: 'flex', gap: 4 }}>
          {!isPromoted && (
            <button onClick={isArchived ? onUnarchive : onArchive} title={isArchived ? 'Restore' : 'Archive'}
              style={{ padding: 5, borderRadius: 99, border: 'none', cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--text-muted)', display: 'flex', boxShadow: '0 2px 6px rgba(0,0,0,0.15)' }}>
              {isArchived ? <ArchiveRestore size={11} /> : <Archive size={11} />}
            </button>
          )}
          <button onClick={onDelete} title="Delete"
            style={{ padding: 5, borderRadius: 99, border: 'none', cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--text-muted)', display: 'flex', boxShadow: '0 2px 6px rgba(0,0,0,0.15)' }}
            onMouseEnter={e => e.currentTarget.style.color = '#ef4444'}
            onMouseLeave={e => e.currentTarget.style.color = 'var(--text-muted)'}>
            <Trash2 size={11} />
          </button>
        </div>
      )}

      {promoteOpen && ReactDOM.createPortal(
        <>
          <div onClick={() => setPromoteOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 9998 }} />
          <div style={{
            position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
            zIndex: 9999, background: 'var(--bg-card)', borderRadius: 14,
            border: '1px solid var(--border-faint)', padding: 16, minWidth: 280,
            boxShadow: '0 20px 60px rgba(0,0,0,0.25)', fontFamily: FONT,
          }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>
              {isPromoted ? 'Add to a day' : 'Promote to…'}
            </div>
            {!isPromoted && (
              <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 12 }}>Suggested kind: {item.kind || 'place'}</div>
            )}
            {!isPromoted && ([
              { key: 'place', label: 'Place', icon: MapPin, hint: 'Add to place pool, unassigned' },
              { key: 'lodging', label: 'Lodging', icon: BedDouble, hint: 'Place tagged "Lodging"' },
              { key: 'note', label: 'Note', icon: StickyNote, hint: 'New collab note with this URL' },
            ] as const).map(opt => {
              const Icon = opt.icon
              const suggested = (item.kind === 'lodging' && opt.key === 'lodging') ||
                                (item.kind && ['place', 'restaurant', 'activity'].includes(item.kind) && opt.key === 'place')
              return (
                <button key={opt.key}
                  onClick={() => { setPromoteOpen(false); onPromote(opt.key) }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: 10, marginBottom: 4,
                    borderRadius: 10, border: '1px solid var(--border-faint)', background: 'transparent',
                    cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-secondary)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                  <Icon size={16} color="var(--text-muted)" />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{opt.label}</div>
                    <div style={{ fontSize: 10, color: 'var(--text-faint)' }}>{opt.hint}</div>
                  </div>
                  {suggested && <span style={{ fontSize: 8, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: 0.4 }}>suggested</span>}
                </button>
              )
            })}

            {days.length > 0 && (
              <>
                {!isPromoted && <div style={{ height: 1, background: 'var(--border-faint)', margin: '10px -2px 8px' }} />}
                {!isPromoted && (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6, fontWeight: 600 }}>
                    Or add directly to a day
                  </div>
                )}
                <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {days.map(day => {
                    const label = day.title || `Day ${day.day_number ?? day.id}`
                    const dateLabel = day.date ? new Date(day.date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : ''
                    return (
                      <button key={day.id}
                        onClick={() => { setPromoteOpen(false); onPromote('place', day.id) }}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '8px 10px',
                          borderRadius: 8, border: '1px solid var(--border-faint)', background: 'transparent',
                          cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
                        }}
                        onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-secondary)'}
                        onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                        <MapPin size={14} color="var(--accent)" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</div>
                          {dateLabel && <div style={{ fontSize: 10, color: 'var(--text-faint)' }}>{dateLabel}</div>}
                        </div>
                        <Plus size={12} color="var(--text-faint)" />
                      </button>
                    )
                  })}
                </div>
              </>
            )}

            <button onClick={() => setPromoteOpen(false)}
              style={{ width: '100%', marginTop: 10, padding: '8px 10px', borderRadius: 99, border: 'none', background: 'var(--bg-secondary)', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 11, fontWeight: 600, fontFamily: 'inherit' }}>
              Cancel
            </button>
          </div>
        </>,
        document.body
      )}
    </div>
  )
}

export default function CollabStash({ tripId, currentUser }: CollabStashProps) {
  const { t } = useTranslation()
  const can = useCanDo()
  const trip = useTripStore(s => s.trip)
  const places = useTripStore(s => s.places)
  const assignments = useTripStore(s => s.assignments)
  const days = useTripStore(s => s.days)
  const tripActions = useTripStore.getState()
  const canEdit = can('collab_edit', trip)
  const toast = useToast()

  const placesInItinerary = useMemo(() => {
    const set = new Set<number>()
    for (const dayId of Object.keys(assignments)) {
      for (const a of assignments[dayId] || []) {
        const placeId = (a as { place_id?: number; place?: { id?: number } }).place_id ?? a.place?.id
        if (placeId != null) set.add(placeId)
      }
    }
    return set
  }, [assignments])

  const placesById = useMemo(() => {
    const map = new Map<number, string>()
    for (const p of places) map.set(p.id, p.name)
    return map
  }, [places])

  const [items, setItems] = useState<StashItem[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'open' | 'promoted' | 'archived' | 'all'>('open')
  const [draftUrl, setDraftUrl] = useState('')
  const [adding, setAdding] = useState(false)
  const [highlightId, setHighlightId] = useState<number | null>(null)

  // External cue (e.g. clicking a stash pill in chat) — focus a specific item.
  useEffect(() => {
    const onFocus = (e: Event) => {
      const detail = (e as CustomEvent<{ stashId: number }>).detail
      if (!detail?.stashId) return
      setFilter('all')
      setHighlightId(detail.stashId)
      requestAnimationFrame(() => {
        const el = document.querySelector(`[data-stash-id="${detail.stashId}"]`)
        if (el) (el as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
      setTimeout(() => setHighlightId(null), 1800)
    }
    window.addEventListener('trek:stash-focus', onFocus)
    return () => window.removeEventListener('trek:stash-focus', onFocus)
  }, [])

  useEffect(() => {
    if (!tripId) return
    let cancelled = false
    setLoading(true)
    collabApi.getStash(tripId)
      .then(d => { if (!cancelled) setItems(d?.items || []) })
      .catch(() => { if (!cancelled) setItems([]) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [tripId])

  useEffect(() => {
    const handler = (msg: { type: string; item?: StashItem; stashId?: number }) => {
      if (msg.type === 'collab:stash:created' && msg.item) {
        setItems(prev => prev.some(i => i.id === msg.item!.id) ? prev : [msg.item!, ...prev])
      }
      if (msg.type === 'collab:stash:updated' && msg.item) {
        setItems(prev => prev.map(i => i.id === msg.item!.id ? msg.item! : i))
      }
      if (msg.type === 'collab:stash:deleted') {
        const id = msg.stashId
        if (id) setItems(prev => prev.filter(i => i.id !== id))
      }
    }
    addListener(handler)
    return () => removeListener(handler)
  }, [])

  const handleAdd = useCallback(async () => {
    const url = draftUrl.trim()
    if (!url) return
    try { new URL(url) } catch { toast.error('Invalid URL'); return }
    setAdding(true)
    try {
      await collabApi.createStashItem(tripId, url)
      setDraftUrl('')
      toast.success('Saved to stash')
    } catch {
      toast.error('Failed to save')
    } finally {
      setAdding(false)
    }
  }, [draftUrl, tripId, toast])

  const handleReact = useCallback(async (id: number, emoji: string) => {
    try { await collabApi.reactStash(tripId, id, emoji) } catch { /* swallowed */ }
  }, [tripId])

  const handleArchive = useCallback(async (id: number, archive: boolean) => {
    try { await collabApi.updateStashItem(tripId, id, { status: archive ? 'archived' : 'open' }) } catch { toast.error('Failed') }
  }, [tripId, toast])

  const handleDelete = useCallback(async (id: number) => {
    try { await collabApi.deleteStashItem(tripId, id); setItems(prev => prev.filter(i => i.id !== id)) } catch { toast.error('Failed') }
  }, [tripId, toast])

  const handlePromote = useCallback(async (id: number, kind: 'place' | 'lodging' | 'note', dayId?: number) => {
    try {
      const res = await collabApi.promoteStash(tripId, id, dayId ? { kind, dayId } : { kind })
      if (dayId) {
        const verb = res.reused
          ? (t('collab.stash.toast.assignedToDay') || 'Added to day')
          : (t('collab.stash.toast.newPlaceCreated') || 'Place created and added to day')
        toast.success(verb)
        tripActions.loadTrip(tripId).catch(() => { /* refresh is best-effort */ })
      } else {
        const labels = { place: 'place', lodging: 'lodging', note: 'note' }
        toast.success(`Promoted to ${labels[kind]}`)
      }
    } catch (err) {
      const e = err as { response?: { data?: { error?: string } } }
      toast.error(e?.response?.data?.error || 'Failed to promote')
    }
  }, [tripId, toast, t, tripActions])

  const filtered = items.filter(i => {
    if (filter === 'all') return true
    if (filter === 'open') return i.status === 'open'
    return i.status === filter
  })

  const counts = {
    open: items.filter(i => i.status === 'open').length,
    promoted: items.filter(i => i.status === 'promoted').length,
    archived: items.filter(i => i.status === 'archived').length,
  }

  if (loading) {
    return (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: FONT }}>
        <div style={{ width: 20, height: 20, border: '2px solid var(--border-primary)', borderTopColor: 'var(--text-primary)', borderRadius: '50%', animation: 'collab-stash-spin 0.7s linear infinite' }} />
        <style>{`@keyframes collab-stash-spin { to { transform: rotate(360deg) } }`}</style>
      </div>
    )
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', fontFamily: FONT }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', flexShrink: 0 }}>
        <h3 style={{ margin: 0, fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 7, letterSpacing: 0.3, textTransform: 'uppercase' }}>
          <Bookmark size={14} color="var(--text-faint)" />
          {t('collab.stash.title') || 'Stash'}
        </h3>
      </div>

      {/* URL input */}
      {canEdit && (
        <div style={{ display: 'flex', gap: 6, padding: '0 12px 8px' }}>
          <input
            value={draftUrl}
            onChange={e => setDraftUrl(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleAdd() }}
            placeholder="Paste a URL (hotel, place, anything…)"
            style={{
              flex: 1, border: '1px solid var(--border-primary)', borderRadius: 10,
              padding: '7px 10px', fontSize: 12, background: 'var(--bg-input)',
              color: 'var(--text-primary)', fontFamily: 'inherit', outline: 'none',
            }}
          />
          <button onClick={handleAdd} disabled={!draftUrl.trim() || adding}
            style={{
              borderRadius: 10, padding: '7px 14px',
              background: draftUrl.trim() && !adding ? 'var(--accent)' : 'var(--border-primary)',
              color: draftUrl.trim() && !adding ? 'var(--accent-text)' : 'var(--text-faint)',
              fontSize: 12, fontWeight: 600, fontFamily: 'inherit',
              border: 'none', cursor: draftUrl.trim() && !adding ? 'pointer' : 'default',
              display: 'inline-flex', alignItems: 'center', gap: 4,
            }}>
            <Plus size={12} /> {adding ? '...' : 'Add'}
          </button>
        </div>
      )}

      {/* Filter pills */}
      <div style={{ display: 'flex', gap: 4, padding: '0 12px 8px', flexShrink: 0 }}>
        {([
          { key: 'open', label: `Open (${counts.open})` },
          { key: 'promoted', label: `Promoted (${counts.promoted})` },
          { key: 'archived', label: `Archived (${counts.archived})` },
          { key: 'all', label: 'All' },
        ] as const).map(f => {
          const active = filter === f.key
          return (
            <button key={f.key} onClick={() => setFilter(f.key)}
              style={{
                flexShrink: 0, borderRadius: 99, padding: '3px 10px',
                fontSize: 10, fontWeight: 600, fontFamily: FONT,
                border: active ? '1px solid var(--accent)' : '1px solid var(--border-faint)',
                background: active ? 'var(--accent)' : 'transparent',
                color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                cursor: 'pointer', whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.03em',
              }}>
              {f.label}
            </button>
          )
        })}
      </div>

      {/* Cards */}
      <div className="chat-scroll" style={{ flex: 1, overflowY: 'auto', padding: 12 }}>
        {filtered.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 20px', textAlign: 'center', height: '100%' }}>
            <Bookmark size={36} color="var(--text-faint)" strokeWidth={1.3} style={{ marginBottom: 12 }} />
            <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
              {filter === 'open' ? 'No links yet' : 'Nothing here'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>
              {filter === 'open' ? 'Paste a URL above to start your shortlist' : 'Try a different filter'}
            </div>
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: window.innerWidth < 768 ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
            {filtered.map(item => (
              <div key={item.id} data-stash-id={item.id}
                style={{
                  borderRadius: 12,
                  outline: highlightId === item.id ? '2px solid var(--accent)' : 'none',
                  outlineOffset: 2,
                  transition: 'outline-color 0.2s',
                }}>
                <StashCard item={item} currentUserId={currentUser.id} canEdit={canEdit}
                  isInItinerary={item.promoted_id != null && placesInItinerary.has(item.promoted_id)}
                  placeName={item.promoted_id != null ? placesById.get(item.promoted_id) ?? null : null}
                  days={days}
                  t={t}
                  onReact={emoji => handleReact(item.id, emoji)}
                  onArchive={() => handleArchive(item.id, true)}
                  onUnarchive={() => handleArchive(item.id, false)}
                  onDelete={() => handleDelete(item.id)}
                  onPromote={(kind, dayId) => handlePromote(item.id, kind, dayId)} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
