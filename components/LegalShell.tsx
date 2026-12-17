import Link from 'next/link'
import type { ReactNode } from 'react'

/**
 * The frame around the two documents Apple and Reddit both ask to see before
 * they will take an app seriously. Deliberately plain: these pages are read
 * by reviewers and by people who are worried about something, and neither
 * group is served by the spin-reel treatment.
 */
export function LegalShell({
  title,
  updated,
  children,
}: {
  title: string
  updated: string
  children: ReactNode
}) {
  return (
    <main
      className="safe-top safe-bottom mx-auto w-full max-w-[34rem] px-6"
      style={{ ["--pad-bottom" as string]: "6rem" }}
    >
      <Link
        href="/"
        className="font-data text-[0.7rem] uppercase tracking-[0.18em] text-muted transition-colors hover:text-chilli"
      >
        ← Flavr
      </Link>

      <h1 className="display mt-8 text-4xl leading-[1.05] text-cream">{title}</h1>
      <p className="mt-3 font-data text-[0.7rem] uppercase tracking-[0.18em] text-muted">
        Last updated {updated}
      </p>

      <div className="legal mt-10 text-[0.95rem] leading-relaxed text-cream-dim">{children}</div>
    </main>
  )
}
