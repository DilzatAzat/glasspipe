import { useEffect, useRef, useState } from 'react'
import { Bot, ChevronDown, FilePenLine, Files, GitBranch, GitCommitHorizontal, ScrollText, X } from 'lucide-react'
import type { LiveActivity, NodeLiveActivity } from './pipeline'
import { latestLive } from './hierarchy'
import { LiveStream, Ticker } from './LiveStream'
import { agentStyle } from './Status'

function Time({ value }: { value: string }) {
  return <time dateTime={value} title={value}>{new Date(value).toLocaleString('zh-CN', { hour12: false })}</time>
}

export function Commits({ items }: { items: NodeLiveActivity['recent_commits'] }) {
  return (
    <ul className="commits">
      {items.map(commit => (
        <li key={commit.hash}>
          <code>{commit.hash}</code> {commit.subject}
          <Time value={commit.timestamp} />
        </li>
      ))}
    </ul>
  )
}

export function FileList({ files }: { files: string[] }) {
  return <ul className="file-list">{files.map(file => <li key={file}><code>{file}</code></li>)}</ul>
}

export function ActivityRadar({ activity }: { activity: LiveActivity }) {
  const { active_agents: agents, dirty_files: dirty, recent_commits: commits, recent_reports: reports, worktrees } = activity
  const latest = latestLive(activity.live_events)
  const names = [...new Set(agents.map(agent => agent.agent))].join(', ')
  const [open, setOpen] = useState(false)
  const radar = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (!radar.current?.contains(event.target as Node)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      toggle.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div className="radar" ref={radar}>
      <button ref={toggle} className="radar-toggle flex items-center" data-live={!!latest} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="sr-only">本地活动雷达</span>
        {latest ? <Ticker event={latest} time /> : <>
          <span className="lamp" data-running={!!agents.length} />
          <strong>{agents.length} 个活跃 Agent</strong>
          {names && <span className="radar-names truncate" title={names}>{names}</span>}
          <span title="工作树"><GitBranch size={14} />{worktrees.length}<span className="sr-only"> 个工作树</span></span>
          <span title="实时修改文件"><FilePenLine size={14} />{dirty.length} 修改</span>
          <span title="近期提交"><GitCommitHorizontal size={16} />{commits.length} 提交</span>
        </>}
        <ChevronDown size={15} />
      </button>
      {open && (
        <section className="radar-panel" aria-label="实时本地活动">
          <div className="radar-heading flex items-center justify-between">
            <h2>实时本地活动</h2><Time value={activity.scanned_at} />
            <button className="icon-button" onClick={() => setOpen(false)} aria-label="关闭活动面板"><X size={17} /></button>
          </div>
          {!!activity.live_events?.length && (
            <>
              <h3>实时操作流</h3>
              <LiveStream events={activity.live_events} />
            </>
          )}
          <h3><Bot size={16} />运行中的 Agent · {agents.length}</h3>
          {agents.length ? agents.map(agent => (
            <div key={agent.pid} className="process" style={agentStyle(agent.agent)}>
              <strong>{agent.agent}</strong> <small>PID {agent.pid}</small>
              <span>{agent.branch || '未检测到分支'}</span>
              <code>{agent.worktree && `${agent.worktree} · `}{agent.cwd}</code>
            </div>
          )) : <p>未检测到本地 Agent 进程</p>}
          <details>
            <summary>工作树 · {worktrees.length}</summary>
            {worktrees.map(tree => <p key={tree.path}>{tree.branch || '未命名分支'} · {tree.dirty_count} 修改<code>{tree.path}</code></p>)}
          </details>
          <h3><Files size={16} />实时修改 · {dirty.length}</h3>
          {dirty.length ? <FileList files={dirty} /> : <p>工作区干净</p>}
          <h3><GitCommitHorizontal size={17} />近期提交 · {commits.length}</h3>
          {commits.length ? <Commits items={commits} /> : <p>暂无提交</p>}
          <h3><ScrollText size={16} />近期回执 · {reports.length}</h3>
          {reports.length ? reports.map(report => (
            <p key={report.name}>{report.title || report.name}{report.title && <code>{report.name}</code>}<Time value={report.updated_at} /></p>
          )) : <p>暂无回执</p>}
        </section>
      )}
    </div>
  )
}
