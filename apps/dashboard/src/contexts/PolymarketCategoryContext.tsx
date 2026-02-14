'use client';

import { createContext, useContext, useState, useCallback, useEffect, ReactNode } from 'react';

export interface PolymarketTag {
  id: string;
  label: string;
  slug: string;
}

interface PolymarketCategoryContextValue {
  categorySlug: string | null;
  categoryTagId: string | null;
  categoryLabel: string | null;
  searchQuery: string;
  setCategory: (tag: PolymarketTag | null) => void;
  setSearchQuery: (q: string) => void;
}

const PolymarketCategoryContext = createContext<PolymarketCategoryContextValue | undefined>(undefined);

const STORAGE_KEY = 'polymarket_selected_category';

export function PolymarketCategoryProvider({ children }: { children: ReactNode }) {
  const [categorySlug, setCategorySlugState] = useState<string | null>(null);
  const [categoryTagId, setCategoryTagIdState] = useState<string | null>(null);
  const [categoryLabel, setCategoryLabelState] = useState<string | null>(null);
  const [searchQuery, setSearchQueryState] = useState<string>('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          setCategorySlugState(parsed.slug || null);
          setCategoryTagIdState(parsed.id || null);
          setCategoryLabelState(parsed.label || null);
        }
      } else {
        // Default to Trending on first visit
        setCategorySlugState('__trending__');
        setCategoryTagIdState('__trending__');
        setCategoryLabelState('Trending');
      }
    } catch {
      // legacy format: raw slug string
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        setCategorySlugState(raw);
        setCategoryTagIdState(null);
        setCategoryLabelState(null);
      }
    }
  }, []);

  const setCategory = useCallback((tag: PolymarketTag | null) => {
    setCategorySlugState(tag?.slug ?? null);
    setCategoryTagIdState(tag?.id ?? null);
    setCategoryLabelState(tag?.label ?? null);
    setSearchQueryState(''); // clear search when picking a category
    if (typeof window !== 'undefined') {
      if (tag) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ slug: tag.slug, id: tag.id, label: tag.label }));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    }
  }, []);

  const setSearchQuery = useCallback((q: string) => {
    setSearchQueryState(q);
    if (q.trim()) {
      // clear category when searching
      setCategorySlugState(null);
      setCategoryTagIdState(null);
      setCategoryLabelState(null);
      if (typeof window !== 'undefined') localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  return (
    <PolymarketCategoryContext.Provider value={{ categorySlug, categoryTagId, categoryLabel, searchQuery, setCategory, setSearchQuery }}>
      {children}
    </PolymarketCategoryContext.Provider>
  );
}

export function usePolymarketCategory() {
  const ctx = useContext(PolymarketCategoryContext);
  if (!ctx) {
    return { categorySlug: null, categoryTagId: null, categoryLabel: null, searchQuery: '', setCategory: () => {}, setSearchQuery: () => {} };
  }
  return ctx;
}
