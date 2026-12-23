import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

function base(props: IconProps) {
  return {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    ...props,
  };
}

export function SearchIcon(props: IconProps) {
  return <svg {...base(props)}><circle cx="11" cy="11" r="6.8" /><path d="M20 20l-4.2-4.2" /></svg>;
}

export function MoreIcon(props: IconProps) {
  return <svg {...base(props)}><circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none" /></svg>;
}

export function BackIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M15 18l-6-6 6-6" /></svg>;
}

export function CloseIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M6 6l12 12M18 6L6 18" /></svg>;
}

export function CalendarIcon(props: IconProps) {
  return <svg {...base(props)}><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M8 3v4M16 3v4M3.5 10h17" /></svg>;
}

export function ClockIcon(props: IconProps) {
  return <svg {...base(props)}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 1.8" /></svg>;
}

export function CheckIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M5 12.5l4.2 4.2L19 7" /></svg>;
}

export function ArrowUpIcon(props: IconProps) {
  return <svg {...base(props)} strokeWidth={2}><path d="M12 19V5" /><path d="M6 11l6-6 6 6" /></svg>;
}

export function ChevronRightIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M9 6l6 6-6 6" /></svg>;
}

export function TrashIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M4 7h16M9 7V4.8h6V7M6.5 7l.8 12.2h9.4L17.5 7M10 11v4.5M14 11v4.5" /></svg>;
}

export function DownloadIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14" /></svg>;
}

export function PlusIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M12 5v14M5 12h14" /></svg>;
}

export function EditIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M4 20h4l10.5-10.5a2.1 2.1 0 00-3-3L5 17v3zM13.5 7.5l3 3" /></svg>;
}

export function LinkIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M10 14a4 4 0 005.7 0l2.8-2.8a4 4 0 00-5.7-5.7L11.3 7M14 10a4 4 0 00-5.7 0l-2.8 2.8a4 4 0 005.7 5.7l1.5-1.5" /></svg>;
}

export function RefreshIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 8.2A7 7 0 0118.6 12M17.9 15.8A7 7 0 015.4 12" /></svg>;
}

export function KeyIcon(props: IconProps) {
  return <svg {...base(props)}><circle cx="8" cy="15" r="4" /><path d="M11 12l8.5-8.5M16 7l2.5 2.5M18.5 4.5L21 7" /></svg>;
}

export function SettingsIcon(props: IconProps) {
  return <svg {...base(props)}><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="3" /><circle cx="8" cy="17" r="3" /></svg>;
}
