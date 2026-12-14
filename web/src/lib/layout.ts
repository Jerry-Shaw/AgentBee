/**
 * 移动端断点。**唯一来源**：布局结构（MobileHeader / 抽屉 / 贴边全屏）全部由它驱动，
 * 不在 CSS 里再写一份 `@media`，否则两份断点迟早会漂移。
 */
export const MOBILE_MEDIA_QUERY = '(max-width: 820px)';
