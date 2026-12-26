import { useCallback, useState } from "react";

/** 记在本机的界面选择（排序、视图等）；存储不可用时只在本次有效。 */
export function useLocalChoice<T extends string>(
  key: string,
  options: readonly T[],
  fallback: T,
): readonly [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = window.localStorage.getItem(key);
      return options.find((o) => o === saved) ?? fallback;
    } catch {
      return fallback;
    }
  });
  const choose = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, next);
      } catch {
        // 本次仍然生效
      }
    },
    [key],
  );
  return [value, choose];
}
