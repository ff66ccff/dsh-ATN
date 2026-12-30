import { useState } from 'react'
import type { MeshMissionControlSnapshot as Snapshot } from '../../mesh/mission-control-protocol.ts'
import type { Controls } from './MissionSession.tsx'

type Post = Snapshot['board'][number]

function Compose({ controls }: { controls: Controls }) {
  return <form className="mc-card" onSubmit={async event => {
    event.preventDefault()
    const form = event.currentTarget
    const data = new window.FormData(form)
    const field = (key: string) => String(data.get(key) ?? '').trim()
    const list = (key: string) => field(key).split(/[,，\s]+/).filter(Boolean)
    const posted = await controls.send({
      type: 'postBoard', channel: field('channel'), body: field('body'),
      mentions: list('mentions').map(name => name.replace(/^@/, '')), evidenceIds: list('evidence'),
    })
    if (posted) form.reset()
  }}>
    <label>频道<input name="channel" aria-label="频道" required placeholder="dev" /></label>
    <label>正文<textarea name="body" aria-label="正文" rows={3} required placeholder="发布进展或请求协助…" /></label>
    <div className="mc-pair">
      <label>提及<input name="mentions" aria-label="提及" placeholder="@成员, @成员" /></label>
      <label>凭证 ID<input name="evidence" aria-label="凭证 ID" placeholder="用空格分隔" /></label>
    </div>
    <button disabled={!!controls.pending} className="mc-primary">发布</button>
  </form>
}

function Filter({ label, options, value, set, prefix }: {
  label: string; options: string[]; value: string; set(value: string): void; prefix: string
}) {
  return <select aria-label={'筛选' + label} value={value} onChange={event => set(event.target.value)}>
    <option value="">全部{label}</option>
    {[...new Set(options)].map(item => <option key={item} value={item}>{prefix}{item}</option>)}
  </select>
}

function Entry({ post }: { post: Post }) {
  const [selected, select] = useState<string>()
  const receipt = post.evidenceRefs.find(ref => ref.receiptId === selected)
  return <article className="mc-card">
    <div className="mc-row"><strong>{post.authorId}</strong><span className="mc-badge">#{post.channel}</span></div>
    <p className="mc-meta"><time>{post.createdAt}</time>{post.threadId && ' · ' + post.threadId}</p>
    <p className="mc-body">{post.body}</p>
    <div className="mc-line">{post.mentions.map(id => <span key={id}>@{id}</span>)}
      {post.evidenceRefs.map(ref => <button key={ref.receiptId} aria-label={'查看凭证 ' + ref.receiptId}
        aria-expanded={ref === receipt} onClick={() => select(ref === receipt ? undefined : ref.receiptId)}>
        {ref.verified ? '✓' : '?'} {ref.receiptId}
      </button>)}
    </div>
    {receipt && <aside className="mc-review" aria-label="凭证来源">
      <div className="mc-row"><strong>凭证来源</strong><button onClick={() => select(undefined)}>关闭</button></div>
      <div className="mc-line"><code>{receipt.receiptId}</code>
        <span className="mc-badge" data-level={receipt.verified ? 'ok' : 'warn'}>{receipt.verified ? '已验证' : '未验证'}</span>
      </div>
      <p>{receipt.summary ?? '暂无摘要'}</p>
      <span className="mc-meta">引用者 {post.authorId} · #{post.channel} · {post.id}</span>
    </aside>}
  </article>
}

export function Board({ posts, controls }: { posts: Post[]; controls?: Controls }) {
  const [channel, setChannel] = useState('')
  const [mention, setMention] = useState('')
  // Do not derive filter options, provenance, or even list keys from withheld metadata.
  const publicPosts = posts.filter(post => !post.redacted)
  const channels = publicPosts.map(post => post.channel)
  const mentions = publicPosts.flatMap(post => post.mentions)
  const visible = publicPosts.filter(post => (!channel || channel === post.channel) && (!mention || post.mentions.includes(mention)))
  const redacted = !channel && !mention && posts.length > publicPosts.length
  return <>
    <h3>共享看板</h3>
    <div className="mc-pair">
      <Filter label="频道" options={channels} value={channel} set={setChannel} prefix="#" />
      <Filter label="提及" options={mentions} value={mention} set={setMention} prefix="@" />
    </div>
    {controls && <Compose controls={controls} />}
    <div aria-live="polite" aria-relevant="additions text">
      {redacted && <p className="mc-meta">部分消息已脱敏</p>}
      {!visible.length && <p>暂无可见消息</p>}
      {visible.map(post => <Entry key={post.id} post={post} />)}
    </div>
  </>
}
