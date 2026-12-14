/**
 * 等待中的小蜜蜂：上下起伏 + 扇翅膀。
 *
 * 纯 SVG 描边、`currentColor`，所以跟着主题和字号走；动画只动 transform，
 * 不会引起重排，`prefers-reduced-motion` 由全局 CSS 关掉。
 */
export function BeeLoader({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className ? `bee-loader ${className}` : 'bee-loader'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <g className="bee-loader-body">
        <ellipse className="bee-wing bee-wing-left" cx="5.1" cy="10.6" rx="4.1" ry="2.3" />
        <ellipse className="bee-wing bee-wing-right" cx="18.9" cy="10.6" rx="4.1" ry="2.3" />

        <path d="M10.4 5.3C9.6 3.8 8.6 3.2 7.4 3.2" />
        <path d="M13.6 5.3C14.4 3.8 15.4 3.2 16.6 3.2" />

        <circle cx="12" cy="7.4" r="2.7" />
        <ellipse cx="12" cy="15" rx="5.2" ry="6.2" />

        <path d="M7.7 12.9H16.3" />
        <path d="M8.5 16.1H15.5" />
        <path d="M12 21.2V22.6" />
      </g>
    </svg>
  );
}
