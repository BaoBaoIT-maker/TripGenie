'use client';

import Link from 'next/link';
import { useI18n } from '@/i18n';

interface LegalDocumentProps {
  type: 'privacy' | 'terms';
}

export function LegalDocument({ type }: LegalDocumentProps) {
  const { messages } = useI18n();
  const { backHome, privacy, terms } = messages.legal;

  if (type === 'privacy') {
    return (
      <main className="mx-auto w-full max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
        <article className="space-y-8 rounded-3xl border border-border bg-card p-6 sm:p-10 shadow-xs">
          <header className="space-y-3 border-b border-border pb-6">
            <p className="text-xs font-bold uppercase tracking-wider text-primary">
              {privacy.eyebrow}
            </p>
            <h1 className="text-3xl font-black tracking-tight text-foreground sm:text-4xl">
              {privacy.title}
            </h1>
            <p className="text-sm text-muted-foreground">{privacy.updatedAt}</p>
          </header>

          <section className="space-y-3 text-sm leading-relaxed text-foreground/90">
            <h2 className="text-lg font-bold text-foreground">{privacy.s1Title}</h2>
            <ul className="list-disc space-y-1.5 pl-5">
              {[privacy.s1Item1, privacy.s1Item2, privacy.s1Item3, privacy.s1Item4].map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>

          <section className="space-y-3 text-sm leading-relaxed text-foreground/90">
            <h2 className="text-lg font-bold text-foreground">{privacy.s2Title}</h2>
            <p>{privacy.s2Intro}</p>
            <ul className="list-disc space-y-1.5 pl-5">
              {[privacy.s2Item1, privacy.s2Item2, privacy.s2Item3, privacy.s2Item4].map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>

          <section className="space-y-3 text-sm leading-relaxed text-foreground/90">
            <h2 className="text-lg font-bold text-foreground">{privacy.s3Title}</h2>
            <p>{privacy.s3Body}</p>
          </section>

          <section className="space-y-3 text-sm leading-relaxed text-foreground/90">
            <h2 className="text-lg font-bold text-foreground">{privacy.s4Title}</h2>
            <p>{privacy.s4Body}</p>
            <p>
              <Link
                href="/profile"
                className="font-semibold text-primary hover:underline"
              >
                {privacy.profileLink}
              </Link>
            </p>
          </section>

          <footer className="border-t border-border pt-6 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-4">
            <Link href="/terms" className="font-medium text-primary hover:underline">
              {privacy.crossLink}
            </Link>
            <Link href="/" className="hover:text-foreground transition-colors">
              {backHome}
            </Link>
          </footer>
        </article>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
      <article className="space-y-8 rounded-3xl border border-border bg-card p-6 sm:p-10 shadow-xs">
        <header className="space-y-3 border-b border-border pb-6">
          <p className="text-xs font-bold uppercase tracking-wider text-primary">
            {terms.eyebrow}
          </p>
          <h1 className="text-3xl font-black tracking-tight text-foreground sm:text-4xl">
            {terms.title}
          </h1>
          <p className="text-sm text-muted-foreground">{terms.updatedAt}</p>
        </header>

        <section className="space-y-3 text-sm leading-relaxed text-foreground/90">
          <h2 className="text-lg font-bold text-foreground">{terms.s1Title}</h2>
          <p>{terms.s1Body}</p>
        </section>

        <section className="space-y-3 text-sm leading-relaxed text-foreground/90">
          <h2 className="text-lg font-bold text-foreground">{terms.s2Title}</h2>
          <p>{terms.s2Body}</p>
        </section>

        <section className="space-y-3 text-sm leading-relaxed text-foreground/90">
          <h2 className="text-lg font-bold text-foreground">{terms.s3Title}</h2>
          <p>{terms.s3Body}</p>
        </section>

        <section className="space-y-3 text-sm leading-relaxed text-foreground/90">
          <h2 className="text-lg font-bold text-foreground">{terms.s4Title}</h2>
          <p>{terms.s4Body}</p>
        </section>

        <footer className="border-t border-border pt-6 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-4">
          <Link href="/privacy" className="font-medium text-primary hover:underline">
            {terms.crossLink}
          </Link>
          <Link href="/" className="hover:text-foreground transition-colors">
            {backHome}
          </Link>
        </footer>
      </article>
    </main>
  );
}
