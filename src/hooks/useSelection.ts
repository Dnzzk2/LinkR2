import { useCallback, useMemo, useState } from "react";

/**
 * Row selection for the current listing. Keys are full S3 keys; the set is
 * replaced on navigation instead of being mutated in place.
 */
export function useSelection() {
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const toggleSelected = useCallback((key: string, isSelected: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (isSelected) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const toggleAllSelected = useCallback((isSelected: boolean, keys: string[]) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (isSelected) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  const removeSelected = useCallback((key: string) => {
    setSelected((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }, []);

  return useMemo(
    () => ({
      selected,
      setSelected,
      toggleSelected,
      toggleAllSelected,
      clearSelection,
      removeSelected,
    }),
    [selected, toggleSelected, toggleAllSelected, clearSelection, removeSelected],
  );
}
