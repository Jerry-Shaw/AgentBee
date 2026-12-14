import { useStore } from 'zustand';
import { localeStore, messages, type Messages } from '../core/i18n';

/** 当前语言的文案表。切换语言时组件会跟着重渲染（localeStore 是唯一来源）。 */
export function useLabels(): Messages {
  const locale = useStore(localeStore, (state) => state.locale);
  return messages[locale] as Messages;
}
