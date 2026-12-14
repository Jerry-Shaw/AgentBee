import { useEffect, useState } from 'react';
import { MOBILE_MEDIA_QUERY } from './layout';

/**
 * 移动端布局开关。窗口拉回 >820px 时返回 false，
 * 调用方据此收起左右抽屉（否则会留一个盖住整个界面的浮层）。
 */
export function useMobileLayout(): boolean {
  const [matches, setMatches] = useState(() => (
    typeof window === 'undefined' ? false : window.matchMedia(MOBILE_MEDIA_QUERY).matches
  ));

  useEffect(() => {
    const query = window.matchMedia(MOBILE_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  return matches;
}
