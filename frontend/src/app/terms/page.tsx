import type { Metadata } from 'next';
import Link from 'next/link';
import { getMessages } from '@/i18n/core';
import { resolveServerLocale } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveServerLocale();
  const { terms } = getMessages(locale).legal;
  return {
    title: terms.metaTitle,
    description: terms.metaDescription,
  };
}

export default async function TermsPage() {
  const locale = await resolveServerLocale();
  const { backHome, terms } = getMessages(locale).legal;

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
