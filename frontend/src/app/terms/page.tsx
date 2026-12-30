import type { Metadata } from 'next';
import { getMessages } from '@/i18n/core';
import { resolveServerLocale } from '@/i18n/server';
import { LegalDocument } from '@/components/common/LegalDocument';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveServerLocale();
  const { terms } = getMessages(locale).legal;
  return {
    title: terms.metaTitle,
    description: terms.metaDescription,
  };
}

export default function TermsPage() {
  return <LegalDocument type="terms" />;
}
