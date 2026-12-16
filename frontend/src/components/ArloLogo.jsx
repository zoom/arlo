import React from 'react';
import {
  FileText,
  Stethoscope,
  Scale,
  TrendingUp,
  Headphones,
  UserCheck,
} from 'lucide-react';
import { useVertical } from '../contexts/VerticalContext';
import PebbleIcon from './PebbleIcon';
import './ArloLogo.css';

// Icon mapping for each vertical
const VERTICAL_ICONS = {
  notes: FileText,
  healthcare: Stethoscope,
  legal: Scale,
  sales: TrendingUp,
  support: Headphones,
};

// In demo mode the badge is the chosen experience's (a mode id, services/modes on the server)
const MODE_ICONS = {
  general: FileText,
  sales: TrendingUp,
  healthcare: Stethoscope,
  interviewing: UserCheck,
  support: Headphones,
  legal: Scale,
};

/**
 * Vertical-aware Arlo logo component.
 * Shows the pebble icon with a vertical-specific badge icon.
 *
 * @param {Object} props
 * @param {number} props.size - Size of the pebble icon (default: 20)
 * @param {boolean} props.showName - Whether to show "Arlo" text (default: true)
 * @param {boolean} props.showVerticalBadge - Whether to show the vertical badge icon (default: true)
 * @param {string} props.className - Additional CSS class
 * @param {string|null} props.mode - In demo mode, the chosen experience's id: its icon is the badge
 */
export default function ArloLogo({
  size = 20,
  showName = true,
  showVerticalBadge = true,
  className = '',
  mode = null,
}) {
  const { vertical } = useVertical();

  const ownIcon = typeof mode === 'string' && Object.prototype.hasOwnProperty.call(MODE_ICONS, mode) ? MODE_ICONS[mode] : null;
  const VerticalIcon = ownIcon || (vertical ? VERTICAL_ICONS[vertical.id] : null);

  return (
    <div className={`arlo-logo ${className}`}>
      <div className="arlo-logo-icon-container">
        <PebbleIcon size={size} />
        {showVerticalBadge && VerticalIcon && (
          <span
            className="arlo-logo-vertical-badge"
            style={{ '--badge-color': vertical?.accentColor }}
          >
            <VerticalIcon size={Math.max(10, size * 0.5)} />
          </span>
        )}
      </div>
      {showName && (
        <span className="arlo-logo-name text-serif font-medium">Arlo</span>
      )}
    </div>
  );
}
