// Geometry from the supplied RB0 UI kit.
const icons = {
  library: <>
    <path d="M12 5c-3-2-6-2-10-1v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-4-1-7-1-10 1zM12 5v15M5 8c2-.4 3.3-.3 4.5.4M5 12c2-.4 3.3-.3 4.5.4M15 8.4c1.3-.7 2.5-.8 4-.4M15 12.4c1.3-.7 2.5-.8 4-.4"/>
  </>,
  favorites: <>
    <path d="M20.8 4.8c-2.4-2.4-6-1.6-8.8 1.4-2.8-3-6.4-3.8-8.8-1.4-2.6 2.6-1.8 6.5.7 9l8.1 7 8.1-7c2.5-2.5 3.3-6.4.7-9z"/>
  </>,
  favoriteFilled: <path fill="currentColor" stroke="none"
    d="M20.8 4.8c-2.4-2.4-6-1.6-8.8 1.4-2.8-3-6.4-3.8-8.8-1.4-2.6 2.6-1.8 6.5.7 9l8.1 7 8.1-7c2.5-2.5 3.3-6.4.7-9z" />,
  continueWatching: <>
    <rect x="2.5" y="3" width="19" height="14" rx="2"/>
    <path d="M12 17v4M8 21h8M10 7l5 3-5 3z" fill="none"/>
  </>,
  links: <>
    <path d="m10 7 3-3a5 5 0 0 1 7 7l-3 3M14 17l-3 3a5 5 0 0 1-7-7l3-3M8 16l8-8"/>
  </>,
  statistics: <>
    <path d="M3 21h18M5 17v-4M10 17V9M15 17V5M20 17V2"/>
  </>,
  settings: <>
    <path d="m10 2-.7 3-2.3 1.3-3-.8-2 3.5 2.3 2.1v2L2 15.2l2 3.5 3-.8 2.3 1.3.7 2.8h4l.7-2.8 2.3-1.3 3 .8 2-3.5-2.3-2.1v-2L22 9l-2-3.5-3 .8L14.7 5 14 2z"/>
    <circle cx="12" cy="12" r="3"/>
  </>,
  panel: <>
    <rect x="3" y="4" width="18" height="16" rx="2"/>
    <path d="M9 4v16"/>
  </>,
  search: <>
    <circle cx="10.5" cy="10.5" r="6.5"/>
    <path d="m15.5 15.5 5 5"/>
  </>,
  filters: <>
    <path d="M3 5h18M3 12h18M3 19h18"/>
    <circle cx="8" cy="5" r="2" fill="currentColor"/>
    <circle cx="16" cy="12" r="2" fill="currentColor"/>
    <circle cx="10" cy="19" r="2" fill="currentColor"/>
  </>,
  more: <>
    <circle cx="5" cy="12" r="1" fill="currentColor"/>
    <circle cx="12" cy="12" r="1" fill="currentColor"/>
    <circle cx="19" cy="12" r="1" fill="currentColor"/>
  </>,
  star: <>
    <path fill="currentColor" stroke="none" d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"/>
  </>,
  close: <>
    <path d="m6 6 12 12M18 6 6 18"/>
  </>,
  arrow: <>
    <path d="M3 12h17m-6-6 6 6-6 6"/>
  </>,
  previous: <>
    <path d="m15 5-7 7 7 7"/>
  </>,
  next: <>
    <path d="m9 5 7 7-7 7"/>
  </>,
  pause: <>
    <path d="M9 5v14M15 5v14"/>
  </>,
  plus: <>
    <path d="M12 5v14M5 12h14"/>
  </>,
  edit: <>
    <path d="m4 16-1 5 5-1L21 7l-4-4zM14 6l4 4"/>
  </>,
  delete: <>
    <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>
  </>,
  reset: <>
    <path d="M3 11a9 9 0 1 1 2 6M3 4v7h7"/>
  </>,
};

export function InterfaceIcon({ name }: { name: keyof typeof icons }) {
  return <svg className="interface-icon" data-icon={name} viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    {icons[name]}
  </svg>;
}
