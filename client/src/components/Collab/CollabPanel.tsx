import { useState, useEffect, useMemo } from 'react'
import { useAuthStore } from '../../store/authStore'
import { useTranslation } from '../../i18n'
import { MessageCircle, StickyNote, BarChart3, Sparkles, Bookmark } from 'lucide-react'
import CollabChat from './CollabChat'
import CollabNotes from './CollabNotes'
import CollabPolls from './CollabPolls'
import CollabStash from './CollabStash'
import WhatsNextWidget from './WhatsNextWidget'
import { useCollabPresence } from '../../hooks/useCollabPresence'
import { useCollabUnread } from '../../hooks/useCollabUnread'

function useIsDesktop(breakpoint = 1024) {
  const [isDesktop, setIsDesktop] = useState(window.innerWidth >= breakpoint)
  useEffect(() => {
    const check = () => setIsDesktop(window.innerWidth >= breakpoint)
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [breakpoint])
  return isDesktop
}

const card = {
  display: 'flex', flexDirection: 'column',
  background: 'var(--bg-card)', borderRadius: 16, border: '1px solid var(--border-faint)',
  overflow: 'hidden', minHeight: 0,
}

interface TripMember {
  id: number
  username: string
  avatar_url?: string | null
}

interface CollabFeatures {
  chat: boolean
  notes: boolean
  polls: boolean
  whatsnext: boolean
  stash?: boolean
}

interface CollabPanelProps {
  tripId: number
  tripMembers?: TripMember[]
  collabFeatures?: CollabFeatures
}

const ALL_TABS = [
  { id: 'chat', featureKey: 'chat' as const, labelKey: 'collab.tabs.chat', fallback: 'Chat', icon: MessageCircle },
  { id: 'notes', featureKey: 'notes' as const, labelKey: 'collab.tabs.notes', fallback: 'Notes', icon: StickyNote },
  { id: 'polls', featureKey: 'polls' as const, labelKey: 'collab.tabs.polls', fallback: 'Polls', icon: BarChart3 },
  { id: 'stash', featureKey: 'stash' as const, labelKey: 'collab.tabs.stash', fallback: 'Stash', icon: Bookmark },
  { id: 'next', featureKey: 'whatsnext' as const, labelKey: 'collab.whatsNext.title', fallback: "What's Next", icon: Sparkles },
]

export default function CollabPanel({ tripId, tripMembers = [], collabFeatures }: CollabPanelProps) {
  const { user } = useAuthStore()
  const { t } = useTranslation()
  const isDesktop = useIsDesktop()

  const features = collabFeatures || { chat: true, notes: true, polls: true, whatsnext: true, stash: true }

  const presence = useCollabPresence(tripId)
  const { counts, markChannelSeen } = useCollabUnread(tripId)

  const tabs = useMemo(() =>
    ALL_TABS.filter(tab => features[tab.featureKey]).map(tab => ({
      ...tab,
      label: t(tab.labelKey) || tab.fallback,
    })),
  [features, t])

  const [mobileTab, setMobileTab] = useState(() => tabs[0]?.id || 'chat')

  // If active tab gets disabled, switch to first available
  useEffect(() => {
    if (tabs.length > 0 && !tabs.some(t => t.id === mobileTab)) {
      setMobileTab(tabs[0].id)
    }
  }, [tabs, mobileTab])

  // Switch to Stash tab when a stash pill is clicked elsewhere (e.g. chat).
  useEffect(() => {
    const onFocus = () => {
      if (features.stash) setMobileTab('stash')
    }
    window.addEventListener('trek:stash-focus', onFocus)
    return () => window.removeEventListener('trek:stash-focus', onFocus)
  }, [features.stash])

  // Mark the active mobile tab as seen on mount and whenever it changes.
  useEffect(() => {
    if ((['chat', 'notes', 'polls', 'stash'] as const).includes(mobileTab as never)) {
      markChannelSeen(mobileTab as 'chat' | 'notes' | 'polls' | 'stash')
    }
  }, [mobileTab, markChannelSeen])

  const memberRoster = tripMembers.length > 0 ? (
    <div style={{ display: 'flex', gap: 4, padding: '4px 8px' }}>
      {tripMembers.map(m => (
        <div key={m.id} style={{ position: 'relative', width: 28, height: 28 }}>
          <div
            aria-label={m.username}
            style={{
              width: 28, height: 28, borderRadius: '50%',
              background: 'var(--bg-elevated, #2a2a2a)',
              color: 'var(--text-primary)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 12, fontWeight: 600,
            }}
          >{m.username[0]?.toUpperCase()}</div>
          {presence.has(m.id) && (
            <span
              data-testid={`member-online-dot-${m.id}`}
              style={{
                position: 'absolute', bottom: -1, right: -1, width: 9, height: 9,
                borderRadius: '50%', background: '#22c55e',
                border: '2px solid var(--bg-card)',
              }}
            />
          )}
        </div>
      ))}
    </div>
  ) : null

  const chatOn = features.chat
  const rightPanels = [
    features.notes && 'notes',
    features.polls && 'polls',
    features.stash && 'stash',
    features.whatsnext && 'whatsnext',
  ].filter(Boolean) as string[]

  const renderPanel = (p: string) => {
    if (p === 'notes') return <CollabNotes tripId={tripId} currentUser={user} />
    if (p === 'polls') return <CollabPolls tripId={tripId} currentUser={user} />
    if (p === 'stash') return <CollabStash tripId={tripId} currentUser={user} />
    if (p === 'whatsnext') return <WhatsNextWidget tripMembers={tripMembers} />
    return null
  }

  if (tabs.length === 0) return null

  if (isDesktop) {
    // Chat always 380px fixed when on. Right panels share remaining space.
    // If chat off, all panels share full width equally.
    if (chatOn && rightPanels.length === 0) {
      // Only chat
      return (
        <div style={{ height: '100%', display: 'flex', gap: 12, padding: 12, overflow: 'hidden', minHeight: 0 }}>
          <div style={{ ...card, flex: 1 }}>
            <CollabChat tripId={tripId} currentUser={user} />
          </div>
        </div>
      )
    }

    if (chatOn) {
      // Chat left (380px) + right panels (1–4 supported, 4 = 2x2 grid)
      return (
        <div style={{ height: '100%', display: 'flex', gap: 12, padding: 12, overflow: 'hidden', minHeight: 0 }}>
          <div style={{ ...card, flex: '0 0 380px' }}>
            <CollabChat tripId={tripId} currentUser={user} />
          </div>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 12, overflow: 'hidden', minHeight: 0 }}>
            {rightPanels.length === 1 && (
              <div style={{ ...card, flex: 1 }}>{renderPanel(rightPanels[0])}</div>
            )}
            {rightPanels.length === 2 && rightPanels.map(p => (
              <div key={p} style={{ ...card, flex: 1 }}>{renderPanel(p)}</div>
            ))}
            {rightPanels.length === 3 && (
              <>
                <div style={{ ...card, flex: 1 }}>{renderPanel(rightPanels[0])}</div>
                <div style={{ flex: 1, display: 'flex', gap: 12, overflow: 'hidden', minHeight: 0 }}>
                  <div style={{ ...card, flex: 1 }}>{renderPanel(rightPanels[1])}</div>
                  <div style={{ ...card, flex: 1 }}>{renderPanel(rightPanels[2])}</div>
                </div>
              </>
            )}
            {rightPanels.length >= 4 && (
              <>
                <div style={{ flex: 1, display: 'flex', gap: 12, overflow: 'hidden', minHeight: 0 }}>
                  <div style={{ ...card, flex: 1 }}>{renderPanel(rightPanels[0])}</div>
                  <div style={{ ...card, flex: 1 }}>{renderPanel(rightPanels[1])}</div>
                </div>
                <div style={{ flex: 1, display: 'flex', gap: 12, overflow: 'hidden', minHeight: 0 }}>
                  <div style={{ ...card, flex: 1 }}>{renderPanel(rightPanels[2])}</div>
                  <div style={{ ...card, flex: 1 }}>{renderPanel(rightPanels[3])}</div>
                </div>
              </>
            )}
          </div>
        </div>
      )
    }

    // Chat off — remaining panels share full width
    const panels = rightPanels
    if (panels.length === 1) {
      return (
        <div style={{ height: '100%', display: 'flex', gap: 12, padding: 12, overflow: 'hidden', minHeight: 0 }}>
          <div style={{ ...card, flex: 1 }}>{renderPanel(panels[0])}</div>
        </div>
      )
    }

    return (
      <div style={{ height: '100%', display: 'flex', gap: 12, padding: 12, overflow: 'hidden', minHeight: 0 }}>
        {panels.map(p => (
          <div key={p} style={{ ...card, flex: 1 }}>{renderPanel(p)}</div>
        ))}
      </div>
    )
  }

  // Mobile: tab bar + single panel (only enabled tabs)
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'absolute', inset: 0 }}>
      {memberRoster}
      <div style={{
        display: 'flex', gap: 2, padding: '8px 12px', borderBottom: '1px solid var(--border-faint)',
        background: 'var(--bg-card)', flexShrink: 0,
      }}>
        {tabs.map(tab => {
          const active = mobileTab === tab.id
          const isCollabChannel = (['chat', 'notes', 'polls', 'stash'] as const).includes(tab.id as never)
          const channelKey = tab.id as 'chat' | 'notes' | 'polls' | 'stash'
          const badgeCount = isCollabChannel ? counts[channelKey] : 0
          return (
            <button
              key={tab.id}
              onClick={() => {
                setMobileTab(tab.id)
                if (isCollabChannel) markChannelSeen(channelKey)
              }}
              style={{
                flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                padding: '8px 0', borderRadius: 10, border: 'none', cursor: 'pointer',
                background: active ? 'var(--accent)' : 'transparent',
                color: active ? 'var(--accent-text)' : 'var(--text-muted)',
                fontSize: 11, fontWeight: 600, fontFamily: 'inherit',
                transition: 'all 0.15s',
              }}
            >
              {tab.label}
              {isCollabChannel && badgeCount > 0 && (
                <span
                  data-testid={`collab-tab-badge-${tab.id}`}
                  style={{
                    marginLeft: 6, minWidth: 18, height: 18, padding: '0 6px',
                    borderRadius: 10, background: 'var(--accent, #ef4444)',
                    color: 'white', fontSize: 11, fontWeight: 600,
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  }}
                >{badgeCount}</span>
              )}
            </button>
          )
        })}
      </div>

      <div style={{ flex: 1, overflow: 'hidden', minHeight: 0 }}>
        {mobileTab === 'chat' && features.chat && <CollabChat tripId={tripId} currentUser={user} />}
        {mobileTab === 'notes' && features.notes && <CollabNotes tripId={tripId} currentUser={user} />}
        {mobileTab === 'polls' && features.polls && <CollabPolls tripId={tripId} currentUser={user} />}
        {mobileTab === 'stash' && features.stash && <CollabStash tripId={tripId} currentUser={user} />}
        {mobileTab === 'next' && features.whatsnext && <WhatsNextWidget tripMembers={tripMembers} />}
      </div>
    </div>
  )
}
