import { Action } from '@robota-sdk/product-design';
import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import type { MarketingPage } from '@/lib/marketing';
import { MarketingPageSeo } from './MarketingPageSeo';
import './guide.css';

type GuideProps = {
  locale: string;
  page: Exclude<MarketingPage, 'home' | 'roadmap'>;
  title: string;
  description: string;
  children: ReactNode;
};

export function GuidePage({ locale, page, title, description, children }: GuideProps) {
  return (
    <>
      <MarketingPageSeo locale={locale === 'ko' ? 'ko' : 'en'} page={page} />
      <article className="site-width guide-page">
        <header className="guide-intro">
          <h1 className="site-title">{title}</h1>
          <p className="site-lead">{description}</p>
        </header>
        {children}
      </article>
    </>
  );
}

export function GuideSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="guide-section">
      <h2>{title}</h2>
      <div className="guide-body">{children}</div>
    </section>
  );
}

export function GuideAction({ href, label, primary }: { href: string; label: string; primary?: boolean }) {
  return (
    <Action
      className="site-action"
      size="lg"
      label={label}
      endContent={<ArrowUpRight size={16} aria-hidden="true" />}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      variant={primary ? 'primary' : 'secondary'}
    />
  );
}
