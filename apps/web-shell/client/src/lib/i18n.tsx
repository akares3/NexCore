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
