/** Component tests isolate the shared dialog from the desktop renderer. */
import type { ButtonHTMLAttributes, ReactNode } from 'react'

/** Registry tests never render the provider's unrelated file icons. */
export function FileTypeIcon(): ReactNode { return null }

/** Native button fixture keeps client tests isolated from the desktop primitive renderer. */
export function Button({ children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} className={className} data-dsh-button="true">{children}</button>
}

export function Modal({ open, title, children }: { open: boolean; title: string; children?: ReactNode }) {
  return open ? <div role="dialog" aria-label={title}>{children}</div> : null
}
