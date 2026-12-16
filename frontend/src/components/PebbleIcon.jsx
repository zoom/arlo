import React from 'react';

/**
 * Arlo pebble icon with fixed colors for consistent branding.
 * Pebble is always dark (#09090b), swoosh is always white.
 * Identical appearance in light and dark modes.
 */
export default function PebbleIcon({ size = 24, className = '' }) {
  const pebbleColor = '#09090b';
  const swooshColor = '#fafafa';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      {/* Pebble shape */}
      <path
        d="M13 24C17 11 31 6 43 11c12 5 16 18 11 30-5 13-19 19-32 14C9 50 7 37 13 24Z"
        fill={pebbleColor}
      />
      {/* Swoosh */}
      <path
        d="M20 38c7-9 15-13 26-13"
        fill="none"
        strokeWidth="7"
        strokeLinecap="round"
        stroke={swooshColor}
      />
    </svg>
  );
}
