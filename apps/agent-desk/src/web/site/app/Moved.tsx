import { useWords } from '../../words';

/**
 * For owners who knew the service by its former name and address, and meet a page that asks them to sign in.
 * It stands there for everybody until they had time to read it, and is then taken out.
 */
export function Moved() {
  const { t } = useWords();
  return <p className="notice">{t('site.moved')}</p>;
}
