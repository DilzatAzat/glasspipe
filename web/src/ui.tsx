import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { RunStatus, SpanStatus } from './pipeline'

type Tone = RunStatus | SpanStatus | 'review' | 'neutral' | 'stale'
export function Badge({
  tone = 'neutral',
  title,
  drift,
  children,
}: {
  tone?: Tone
  title?: string
  /** A drift badge: kept at full width while the other badges of a card truncate. */
  drift?: boolean
  children: ReactNode
}) {
  return (
    <span className="badge" data-tone={tone} title={title} data-drift-badge={drift || undefined}>
      {children}
    </span>
  )
}
export function StatusDot({ tone, label }: { tone: Tone; label?: string }) {
  return <span className="status-dot" data-tone={tone} aria-label={label} role={label ? 'img' : undefined} />
}
export function Button({
  intent = 'default',
  size = 'sm',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  intent?: 'default' | 'primary' | 'quiet'
  size?: 'sm' | 'md'
}) {
  return (
    <button type="button" className={`btn ${className}`} data-intent={intent} data-size={size} {...props} />
  )
}
