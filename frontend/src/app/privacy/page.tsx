import type { Metadata } from 'next';
import { getMessages } from '@/i18n/core';
import { resolveServerLocale } from '@/i18n/server';
import { LegalDocument } from '@/components/common/LegalDocument';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveServerLocale();
  const { privacy } = getMessages(locale).legal;
  return {
    title: privacy.metaTitle,
    description: privacy.metaDescription,
  };
}

export default function PrivacyPage() {
  return <LegalDocument type="privacy" />;
}
