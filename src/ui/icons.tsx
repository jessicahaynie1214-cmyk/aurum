/**
 * Navigation icons (Revision 1.2): line icons drawn in the theme's accent
 * colour (currentColor), matching the existing gold-on-purple style.
 */
type P = { size?: number; className?: string };
const svg = (size: number, className: string | undefined, children: React.ReactNode) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">{children}</svg>
);

/** Treasury: a tree. */
export const TreeIcon = ({ size = 24, className }: P) => svg(size, className, <>
  <path d="M12 21v-7" />
  <path d="M12 14l-3-2.5M12 15.5l3.2-2.7" />
  <path d="M12 3.2c-2.4 0-4.2 1.7-4.4 3.8-1.8.4-3 1.9-3 3.7 0 2.1 1.7 3.8 3.9 3.8h7c2.2 0 3.9-1.7 3.9-3.8 0-1.8-1.2-3.3-3-3.7-.2-2.1-2-3.8-4.4-3.8z" />
  <path d="M8.5 21h7" />
</>);

/** Oracle: a crescent moon. */
export const MoonIcon = ({ size = 24, className }: P) => svg(size, className, <>
  <path d="M19.5 14.6A8 8 0 1 1 9.4 4.5a6.4 6.4 0 0 0 10.1 10.1z" />
  <path d="M17 4.5l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z" />
</>);

/** Quests: a sword. */
export const SwordIcon = ({ size = 24, className }: P) => svg(size, className, <>
  <path d="M20 4l-1 3.6-9.2 9.2-2.6-2.6L16.4 5z" />
  <path d="M5.6 12.6l5.8 5.8" />
  <path d="M7.7 16.3l-3.4 3.4" />
  <circle cx="3.9" cy="20.1" r=".9" />
</>);

/** Bazaar: a coin purse. */
export const PurseIcon = ({ size = 24, className }: P) => svg(size, className, <>
  <path d="M8.5 8.2c-2.6 1.6-4.3 4.4-4.3 7.2C4.2 18.6 7.6 21 12 21s7.8-2.4 7.8-5.6c0-2.8-1.7-5.6-4.3-7.2" />
  <path d="M8 8.2h8" />
  <path d="M9 8.2C8.4 6.5 8.6 4.4 10 3.5c.8.6 1.4 1.4 2 2.6.6-1.2 1.2-2 2-2.6 1.4.9 1.6 3 1 4.7" />
  <circle cx="12" cy="14.8" r="2.3" />
  <path d="M12 13.9v1.8" />
</>);
