import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  applyLanguageDocumentAttribute,
  readLanguagePreference,
  saveLanguagePreference,
  t as translateKey,
  type LanguageCode,
  type TranslationKey,
} from '@nexcore/ui';

export interface I18nContextValue {
  lang: LanguageCode;
  setLang: (next: LanguageCode) => void;
  toggleLang: () => void;
  t: (key: TranslationKey) => string;
  tx: (ar: string, en: string) => string;
}

const DEFAULT_I18N: I18nContextValue = {
  lang: 'ar',
  setLang: () => {},
  toggleLang: () => {},
  t: (key) => translateKey(key, 'ar'),
  tx: (ar) => ar,
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_I18N);

export function I18nProvider(props: { children: ReactNode }): JSX.Element {
  const [lang, setLangState] = useState<LanguageCode>(() => readLanguagePreference());

  useEffect(() => {
    applyLanguageDocumentAttribute(lang);
  }, [lang]);

  const setLang = useCallback((next: LanguageCode): void => {
    setLangState(next);
    saveLanguagePreference(next);
    applyLanguageDocumentAttribute(next);
  }, []);

  const toggleLang = useCallback((): void => {
    setLangState((prev) => {
      const next: LanguageCode = prev === 'ar' ? 'en' : 'ar';
      saveLanguagePreference(next);
      applyLanguageDocumentAttribute(next);
      return next;
    });
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang,
      toggleLang,
      t: (key) => translateKey(key, lang),
      tx: (ar, en) => (lang === 'en' ? en : ar),
    }),
    [lang, setLang, toggleLang],
  );

  return <I18nContext.Provider value={value}>{props.children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export interface BilingualLabel {
  ar: string;
  en: string;
}

export const DOCSTATUS_LABELS: Record<0 | 1 | 2, BilingualLabel> = {
  0: { ar: 'مسودة', en: 'Draft' },
  1: { ar: 'معتمد', en: 'Submitted' },
  2: { ar: 'ملغى', en: 'Cancelled' },
};

export interface Phase13CapabilityMeta {
  code:
    | 'erp.document.cancel'
    | 'erp.document.amend'
    | 'erp.credit.sale'
    | 'erp.payment.entry'
    | 'erp.coa.manage'
    | 'erp.fiscal.manage'
    | 'erp.period.reopen'
    | 'nexpilot.proposal.approve'
    | 'erp.opening.balance'
    | 'erp.owner.financing';
  ar: string;
  en: string;
}

export const PHASE13_CAPABILITY_ITEMS: readonly Phase13CapabilityMeta[] = [
  { code: 'erp.document.cancel', ar: 'إلغاء المستندات', en: 'Cancel Documents' },
  { code: 'erp.document.amend', ar: 'تعديل المستندات', en: 'Amend Documents' },
  { code: 'erp.credit.sale', ar: 'البيع الآجل', en: 'Credit Sales' },
  { code: 'erp.payment.entry', ar: 'سندات الدفع', en: 'Payment Entries' },
  { code: 'erp.coa.manage', ar: 'الشجرة والتكلفة', en: 'COA & Cost Centers' },
  { code: 'erp.fiscal.manage', ar: 'السنوات والإقفال', en: 'Fiscal & Closing' },
  { code: 'erp.period.reopen', ar: 'إعادة فتح فترة', en: 'Reopen Period' },
  { code: 'nexpilot.proposal.approve', ar: 'اعتماد مقترحات NexPilot', en: 'Approve NexPilot Proposals' },
  { code: 'erp.opening.balance', ar: 'الأرصدة الافتتاحية', en: 'Opening Balances' },
  { code: 'erp.owner.financing', ar: 'تمويل المالك (2050)', en: 'Owner Financing (2050)' },
] as const;
