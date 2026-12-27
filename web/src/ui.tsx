import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { RunStatus, SpanStatus } from './pipeline'

type Tone = RunStatus | SpanStatus | 'review' | 'neutral'
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="badge" data-tone={tone}>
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
